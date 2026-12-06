use super::client::{validate_wav_container, AsrTranscription};
use super::{AiError, DeepSeekClient};
use crate::media::downloader::find_binary;
use crate::media::DownloadCancelToken;
use crate::process_tree::{self, Command};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

pub const ASR_SAMPLE_RATE: u32 = 16_000;
pub const ASR_SEGMENT_SECS: u32 = 110;
pub const MAX_CHUNK_SAMPLES: usize = 120 * 16_000;
pub const MAX_TOTAL_SAMPLES: usize = 30 * 60 * 16_000;
pub const FFMPEG_ASR_TIMEOUT: Duration = Duration::from_secs(150);
const MAX_CLAUSE_SPLIT_CHARS: usize = 60;

pub fn format_asr_clock(secs: f64) -> String {
    let total = if secs.is_finite() && secs >= 0.0 {
        secs.floor() as u64
    } else {
        0
    };
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn split_long_sentence_clauses(sentence: &str) -> Vec<String> {
    let trimmed = sentence.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= MAX_CLAUSE_SPLIT_CHARS {
        return vec![trimmed.to_string()];
    }

    let mut result = Vec::new();
    let mut start_idx = 0usize;
    let total = chars.len();
    while start_idx < total {
        if total - start_idx <= MAX_CLAUSE_SPLIT_CHARS {
            let tail: String = chars[start_idx..].iter().collect();
            let clean = tail.trim();
            if !clean.is_empty() {
                result.push(clean.to_string());
            }
            break;
        }

        let target_end = (start_idx + MAX_CLAUSE_SPLIT_CHARS).min(total);
        let search_min = start_idx + 18;
        let mut split_at = None;
        for i in (search_min..target_end).rev() {
            if matches!(chars[i], '，' | '；' | ',' | ';') {
                split_at = Some(i + 1);
                break;
            }
        }
        if split_at.is_none() {
            for i in (search_min..target_end).rev() {
                if chars[i].is_whitespace() {
                    split_at = Some(i + 1);
                    break;
                }
            }
        }
        let end_idx = split_at.unwrap_or(target_end);
        let slice_str: String = chars[start_idx..end_idx].iter().collect();
        let clean = slice_str.trim();
        if !clean.is_empty() {
            result.push(clean.to_string());
        }
        start_idx = end_idx;
        while start_idx < total && chars[start_idx].is_whitespace() {
            start_idx += 1;
        }
    }
    result
}

pub fn split_transcript_sentences(text: &str) -> Vec<String> {
    let mut raw_sentences = Vec::new();
    for line in text.lines() {
        let trimmed_line = line.trim();
        if trimmed_line.is_empty() {
            continue;
        }
        let chars: Vec<char> = trimmed_line.chars().collect();
        let mut buf = String::new();
        for (i, &ch) in chars.iter().enumerate() {
            buf.push(ch);
            let is_cjk_end = matches!(ch, '。' | '！' | '？' | '!' | '?');
            let is_ascii_period_end = ch == '.'
                && !(i > 0
                    && i + 1 < chars.len()
                    && chars[i - 1].is_ascii_digit()
                    && chars[i + 1].is_ascii_digit())
                && chars
                    .get(i + 1)
                    .is_none_or(|next| next.is_whitespace() || matches!(next, '"' | '\'' | '”' | '」' | ')'));
            if is_cjk_end || is_ascii_period_end {
                let piece = buf.trim().to_string();
                if !piece.is_empty() {
                    raw_sentences.push(piece);
                }
                buf.clear();
            }
        }
        let rem = buf.trim().to_string();
        if !rem.is_empty() {
            raw_sentences.push(rem);
        }
    }

    let mut out: Vec<String> = Vec::new();
    for sentence in raw_sentences {
        let is_punct_only = sentence.chars().all(|c| {
            matches!(
                c,
                '。' | '！' | '？' | '!' | '?' | '.' | '，' | ',' | '；' | ';' | '"' | '”' | '」'
            ) || c.is_whitespace()
        });
        if is_punct_only {
            if let Some(last) = out.last_mut() {
                last.push_str(&sentence);
            }
            continue;
        }
        out.extend(split_long_sentence_clauses(&sentence));
    }
    out
}

pub fn format_chunk_with_timestamps(
    transcription: &AsrTranscription,
    chunk_start_secs: f64,
    chunk_duration_secs: f64,
) -> Vec<String> {
    if !transcription.segments.is_empty() {
        let mut lines = Vec::new();
        for seg in &transcription.segments {
            let abs_start = (chunk_start_secs + seg.start).max(0.0);
            let pieces = split_transcript_sentences(&seg.text);
            if pieces.len() <= 1 {
                let clean = seg.text.trim();
                if !clean.is_empty() {
                    lines.push(format!("[{}] {clean}", format_asr_clock(abs_start)));
                }
                continue;
            }
            let seg_span = seg
                .end
                .map(|e| (e - seg.start).max(0.0))
                .unwrap_or(0.0);
            let total_chars: usize = pieces
                .iter()
                .map(|s| s.chars().filter(|c| !c.is_whitespace()).count().max(1))
                .sum();
            let mut acc_chars = 0usize;
            for piece in pieces {
                let offset = if seg_span > 0.0 && total_chars > 0 {
                    seg_span * (acc_chars as f64 / total_chars as f64)
                } else {
                    0.0
                };
                lines.push(format!("[{}] {piece}", format_asr_clock(abs_start + offset)));
                acc_chars += piece.chars().filter(|c| !c.is_whitespace()).count().max(1);
            }
        }
        if !lines.is_empty() {
            return lines;
        }
    }

    let sentences = split_transcript_sentences(&transcription.text);
    if sentences.is_empty() {
        return Vec::new();
    }
    let dur = chunk_duration_secs.max(0.0);
    let total_chars: usize = sentences
        .iter()
        .map(|s| s.chars().filter(|c| !c.is_whitespace()).count().max(1))
        .sum();
    let mut acc_chars = 0usize;
    let mut lines = Vec::with_capacity(sentences.len());
    for sentence in sentences {
        let offset = if dur > 0.0 && total_chars > 0 {
            dur * (acc_chars as f64 / total_chars as f64)
        } else {
            0.0
        };
        lines.push(format!(
            "[{}] {sentence}",
            format_asr_clock(chunk_start_secs + offset)
        ));
        acc_chars += sentence.chars().filter(|c| !c.is_whitespace()).count().max(1);
    }
    lines
}

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn create_0700() -> Result<Self, AiError> {
        let dir = std::env::temp_dir().join(format!("inchwise-speech-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir)
            .map_err(|err| AiError::Io(format!("无法创建临时语音目录：{err}")))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
                .map_err(|err| AiError::Io(format!("无法设置临时语音目录权限：{err}")))?;
        }
        Ok(Self { path: dir })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

pub fn resolve_ffmpeg_binary() -> Option<PathBuf> {
    if let Some(found) = find_binary("ffmpeg") {
        return Some(found);
    }
    #[cfg(windows)]
    {
        if let Ok(program_files) = std::env::var("ProgramFiles") {
            let candidate = PathBuf::from(program_files)
                .join("ffmpeg")
                .join("bin")
                .join("ffmpeg.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn build_ffmpeg_asr_args(source_path: &Path, output_dir: &Path) -> Vec<String> {
    build_ffmpeg_asr_args_with_splits(source_path, output_dir, None)
}

pub fn build_ffmpeg_asr_args_with_splits(
    source_path: &Path,
    output_dir: &Path,
    split_points: Option<&[f64]>,
) -> Vec<String> {
    let output_pattern = output_dir.join("speech-%04d.wav");
    let mut args = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostdin".into(),
        "-protocol_whitelist".into(),
        "file".into(),
        "-format_whitelist".into(),
        "wav,mp3,aac,mov,matroska,webm,flac,ogg,aiff,caf,mpegts,avi,mpeg,asf".into(),
        "-i".into(),
        source_path.to_string_lossy().into_owned(),
        "-map".into(),
        "0:a:0".into(),
        "-vn".into(),
        "-sn".into(),
        "-dn".into(),
        "-ac".into(),
        "1".into(),
        "-ar".into(),
        ASR_SAMPLE_RATE.to_string(),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-t".into(),
        "1801".into(),
        "-f".into(),
        "segment".into(),
    ];
    if let Some(points) = split_points.filter(|p| !p.is_empty()) {
        let joined = points
            .iter()
            .map(|t| format!("{t:.3}"))
            .collect::<Vec<_>>()
            .join(",");
        args.push("-segment_times".into());
        args.push(joined);
    } else {
        args.push("-segment_time".into());
        args.push(ASR_SEGMENT_SECS.to_string());
    }
    args.extend([
        "-reset_timestamps".into(),
        "1".into(),
        "-segment_format".into(),
        "wav".into(),
        output_pattern.to_string_lossy().into_owned(),
    ]);
    args
}

pub fn parse_ffmpeg_duration_stderr(stderr: &str) -> Option<f64> {
    for line in stderr.lines() {
        let Some(pos) = line.find("Duration:") else {
            continue;
        };
        let rest = line[pos + "Duration:".len()..].trim_start();
        let token = rest.split(',').next()?.trim();
        let parts: Vec<&str> = token.split(':').collect();
        if parts.len() == 3 {
            let h: f64 = parts[0].trim().parse().ok()?;
            let m: f64 = parts[1].trim().parse().ok()?;
            let s: f64 = parts[2].trim().parse().ok()?;
            let total = h * 3600.0 + m * 60.0 + s;
            if total.is_finite() && total > 0.0 {
                return Some(total);
            }
        }
    }
    None
}

pub fn parse_silencedetect_stderr(stderr: &str) -> Vec<(f64, f64)> {
    let mut intervals = Vec::new();
    let mut current_start: Option<f64> = None;
    for line in stderr.lines() {
        if let Some(pos) = line.find("silence_start:") {
            let val = line[pos + "silence_start:".len()..]
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<f64>().ok());
            if let Some(s) = val.filter(|v| v.is_finite() && *v >= 0.0) {
                current_start = Some(s);
            }
        } else if let Some(pos) = line.find("silence_end:") {
            let val = line[pos + "silence_end:".len()..]
                .split(|c: char| c.is_whitespace() || c == '|')
                .find(|s| !s.is_empty())
                .and_then(|s| s.parse::<f64>().ok());
            if let (Some(start), Some(end)) = (current_start.take(), val) {
                if end.is_finite() && end >= start {
                    intervals.push((start, end));
                }
            }
        }
    }
    intervals
}

pub fn choose_elastic_split_points(total_duration_secs: f64, silences: &[(f64, f64)]) -> Vec<f64> {
    if !total_duration_secs.is_finite() || total_duration_secs <= 120.0 {
        return Vec::new();
    }
    let capped_total = total_duration_secs.min(1800.0);
    let mut points = Vec::new();
    let mut cursor = 0.0;
    while cursor + 120.0 < capped_total {
        let win_min = cursor + 90.0;
        let win_max = (cursor + 115.0).min(capped_total - 0.5);
        if win_max <= cursor + 1.0 {
            break;
        }
        let target_ideal = cursor + 105.0;
        let mut best: Option<(f64, f64, f64)> = None; // (mid, span, dist)
        for &(s, e) in silences {
            let clipped_s = s.max(win_min);
            let clipped_e = e.min(win_max);
            if clipped_e >= clipped_s {
                let mid = (clipped_s + clipped_e) * 0.5;
                let span = clipped_e - clipped_s;
                let dist = (mid - target_ideal).abs();
                let replace = match best {
                    None => true,
                    Some((_, best_span, best_dist)) => {
                        span > best_span + 0.05 || ((span - best_span).abs() <= 0.05 && dist < best_dist)
                    }
                };
                if replace {
                    best = Some((mid, span, dist));
                }
            }
        }
        let split_pt = best
            .map(|(mid, _, _)| mid)
            .unwrap_or_else(|| (cursor + ASR_SEGMENT_SECS as f64).min(win_max));
        points.push((split_pt * 1000.0).round() / 1000.0);
        cursor = split_pt;
    }
    points
}

pub fn default_asr_cache_dir() -> PathBuf {
    std::env::temp_dir().join("inchwise-asr-cache")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

#[allow(clippy::needless_bool)] // The early `return false` keeps the symlink guard next to the chmod it protects.
fn ensure_safe_asr_cache_dir(cache_dir: &Path) -> bool {
    if cache_dir.as_os_str().is_empty() {
        return false;
    }
    if std::fs::create_dir_all(cache_dir).is_err() {
        return false;
    }
    let Ok(meta) = std::fs::symlink_metadata(cache_dir) else {
        return false;
    };
    // Checked before the chmod below: `set_permissions` follows symlinks, so tightening a
    // linked path would change the target instead of this cache directory.
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(cache_dir, std::fs::Permissions::from_mode(0o700));
    }
    true
}

fn read_cached_chunk_transcription(cache_dir: &Path, wav_hash: &str) -> Option<AsrTranscription> {
    let dir_meta = std::fs::symlink_metadata(cache_dir).ok()?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return None;
    }
    let path = cache_dir.join(format!("{wav_hash}.json"));
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    serde_json::from_slice::<AsrTranscription>(&bytes).ok()
}

fn write_cached_chunk_transcription(
    cache_dir: &Path,
    wav_hash: &str,
    transcription: &AsrTranscription,
) {
    if !ensure_safe_asr_cache_dir(cache_dir) {
        return;
    }
    let Ok(bytes) = serde_json::to_vec(transcription) else {
        return;
    };
    let tmp = cache_dir.join(format!(".{wav_hash}.{}.tmp", Uuid::new_v4().simple()));
    let dst = cache_dir.join(format!("{wav_hash}.json"));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut file) = opts.open(&tmp) {
        use std::io::Write;
        if file.write_all(&bytes).is_ok() && file.sync_all().is_ok() {
            drop(file);
            if std::fs::rename(&tmp, &dst).is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
            return;
        }
    }
    let _ = std::fs::remove_file(&tmp);
}

async fn detect_silence_split_points(
    executable: &Path,
    source_path: &Path,
    cancel: &DownloadCancelToken,
) -> Option<Vec<f64>> {
    if cancel.is_cancelled() {
        return None;
    }
    let null_sink = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let args = vec![
        "-hide_banner".to_string(),
        "-nostdin".into(),
        "-protocol_whitelist".into(),
        "file".into(),
        "-i".into(),
        source_path.to_string_lossy().into_owned(),
        "-vn".into(),
        "-af".into(),
        "silencedetect=noise=-35dB:d=0.35".into(),
        "-t".into(),
        "1801".into(),
        "-f".into(),
        "null".into(),
        null_sink.into(),
    ];

    let mut cmd = Command::new(executable);
    cmd.args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());

    // [FORK-FIX]: the silencedetect probe stops as one process tree too.
    let (mut child, mut tree) = process_tree::spawn(&mut cmd).ok()?;

    let stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        if let Some(err_io) = stderr {
            let _ = err_io.take(512 * 1024).read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let wait_res = tokio::select! {
        _ = cancel.cancelled() => {
            tree.kill(&mut child, false).await;
            let _ = stderr_task.await;
            return None;
        }
        _ = tokio::time::sleep(Duration::from_secs(30)) => {
            tree.kill(&mut child, false).await;
            let _ = stderr_task.await;
            return None;
        }
        st = child.wait() => st.ok()?,
    };
    tree.finish();
    let stderr_text = stderr_task.await.unwrap_or_default();
    if !wait_res.success() {
        return None;
    }
    let duration = parse_ffmpeg_duration_stderr(&stderr_text)?;
    let silences = parse_silencedetect_stderr(&stderr_text);
    let splits = choose_elastic_split_points(duration, &silences);
    if splits.is_empty() {
        None
    } else {
        Some(splits)
    }
}

pub async fn transcribe_video_file<F>(
    source_path: &Path,
    client: &DeepSeekClient,
    cancel: &DownloadCancelToken,
    on_progress: F,
) -> Result<String, AiError>
where
    F: Fn(usize, usize) + Send + Sync,
{
    let ffmpeg = resolve_ffmpeg_binary().ok_or_else(|| {
        AiError::ExternalTool("没有找到 FFmpeg。请安装 FFmpeg 后再转写音频或视频。".into())
    })?;
    let cache_dir = default_asr_cache_dir();
    transcribe_video_file_with_ffmpeg_options(
        source_path,
        &ffmpeg,
        client,
        cancel,
        true,
        Some(&cache_dir),
        on_progress,
    )
    .await
}

pub async fn transcribe_video_file_with_ffmpeg<F>(
    source_path: &Path,
    ffmpeg_executable: &Path,
    client: &DeepSeekClient,
    cancel: &DownloadCancelToken,
    on_progress: F,
) -> Result<String, AiError>
where
    F: Fn(usize, usize) + Send + Sync,
{
    transcribe_video_file_with_ffmpeg_options(
        source_path,
        ffmpeg_executable,
        client,
        cancel,
        false,
        None,
        on_progress,
    )
    .await
}

pub async fn transcribe_video_file_with_ffmpeg_options<F>(
    source_path: &Path,
    ffmpeg_executable: &Path,
    client: &DeepSeekClient,
    cancel: &DownloadCancelToken,
    use_silence_detect: bool,
    cache_dir: Option<&Path>,
    on_progress: F,
) -> Result<String, AiError>
where
    F: Fn(usize, usize) + Send + Sync,
{
    if cancel.is_cancelled() {
        return Err(AiError::Cancelled);
    }
    let meta = std::fs::symlink_metadata(source_path).map_err(|_| {
        AiError::InvalidInput("请选择本地音频或视频文件。".into())
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(AiError::InvalidInput("请选择有效的本地常规音视频文件（不支持符号链接）。".into()));
    }
    let split_points = if use_silence_detect {
        detect_silence_split_points(ffmpeg_executable, source_path, cancel).await
    } else {
        None
    };
    if cancel.is_cancelled() {
        return Err(AiError::Cancelled);
    }
    let temp_dir = TempDirGuard::create_0700()?;
    let args = build_ffmpeg_asr_args_with_splits(source_path, temp_dir.path(), split_points.as_deref());

    run_ffmpeg_segment(ffmpeg_executable, &args, cancel).await?;

    if cancel.is_cancelled() {
        return Err(AiError::Cancelled);
    }

    let mut chunk_paths: Vec<PathBuf> = std::fs::read_dir(temp_dir.path())
        .map_err(|err| AiError::Io(format!("读取切片目录失败：{err}")))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("speech-") && n.ends_with(".wav"))
        })
        .collect();
    chunk_paths.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    if chunk_paths.is_empty() {
        return Err(AiError::InvalidInput("音频提取后未生成有效语音切片。".into()));
    }

    let mut validated_chunks: Vec<(Vec<u8>, f64, f64)> = Vec::with_capacity(chunk_paths.len());
    let mut total_samples: usize = 0;

    for chunk_path in &chunk_paths {
        let bytes = std::fs::read(chunk_path)
            .map_err(|err| AiError::Io(format!("读取语音切片失败：{err}")))?;
        let (sample_rate, samples) = validate_wav_container(&bytes)?;
        if sample_rate != ASR_SAMPLE_RATE {
            return Err(AiError::InvalidInput(format!(
                "语音切片采样率异常（期望 16000 Hz，实际 {sample_rate} Hz）。"
            )));
        }
        if samples == 0 || samples > MAX_CHUNK_SAMPLES {
            return Err(AiError::InvalidInput(
                "单个语音切片超过 120 秒上限或为空。".into(),
            ));
        }
        let chunk_start_secs = total_samples as f64 / ASR_SAMPLE_RATE as f64;
        let chunk_duration_secs = samples as f64 / ASR_SAMPLE_RATE as f64;
        total_samples = total_samples
            .checked_add(samples)
            .ok_or_else(|| AiError::InvalidInput("音频总长度超出上限。".into()))?;
        if total_samples > MAX_TOTAL_SAMPLES {
            return Err(AiError::InvalidInput(
                "音频超过 30 分钟上限，暂不支持整条转写。".into(),
            ));
        }
        validated_chunks.push((bytes, chunk_start_secs, chunk_duration_secs));
    }

    let total = validated_chunks.len();
    let mut timed_lines: Vec<String> = Vec::new();

    for (idx, (wav_bytes, chunk_start_secs, chunk_duration_secs)) in
        validated_chunks.into_iter().enumerate()
    {
        if cancel.is_cancelled() {
            return Err(AiError::Cancelled);
        }
        on_progress(idx + 1, total);

        let wav_hash = cache_dir.map(|_| sha256_hex(&wav_bytes));
        let cached = match (cache_dir, wav_hash.as_deref()) {
            (Some(dir), Some(hash)) => read_cached_chunk_transcription(dir, hash),
            _ => None,
        };

        let transcription = if let Some(hit) = cached {
            hit
        } else {
            let result = tokio::select! {
                _ = cancel.cancelled() => return Err(AiError::Cancelled),
                res = client.transcribe_wav_timed(&wav_bytes) => res,
            };
            let fresh = match result {
                Ok(t) => t,
                Err(AiError::Cancelled) => return Err(AiError::Cancelled),
                Err(err) => {
                    return Err(AiError::ExternalTool(format!(
                        "第 {}/{} 段未完成；这次没有生成完整转写。{}",
                        idx + 1,
                        total,
                        err
                    )));
                }
            };
            if let (Some(dir), Some(hash)) = (cache_dir, wav_hash.as_deref()) {
                write_cached_chunk_transcription(dir, hash, &fresh);
            }
            fresh
        };
        timed_lines.extend(format_chunk_with_timestamps(
            &transcription,
            chunk_start_secs,
            chunk_duration_secs,
        ));
    }

    if timed_lines.is_empty() {
        return Err(AiError::MalformedResponse("音轨中未识别到语音。".into()));
    }

    Ok(timed_lines.join("\n"))
}

async fn run_ffmpeg_segment(
    executable: &Path,
    args: &[String],
    cancel: &DownloadCancelToken,
) -> Result<(), AiError> {
    let mut cmd = Command::new(executable);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());

    // [FORK-FIX]: FFmpeg and its helpers share a process tree.
    let (mut child, mut tree) = process_tree::spawn(&mut cmd)
        .map_err(|err| AiError::ExternalTool(format!("无法启动 FFmpeg：{err}")))?;

    let stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        if let Some(err_io) = stderr {
            let _ = err_io.take(4096).read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).trim().to_string()
    });

    let sleep_timeout = tokio::time::sleep(FFMPEG_ASR_TIMEOUT);
    tokio::pin!(sleep_timeout);

    let status = tokio::select! {
        _ = cancel.cancelled() => {
            tree.kill(&mut child, false).await;
            let _ = stderr_task.await;
            return Err(AiError::Cancelled);
        }
        _ = &mut sleep_timeout => {
            tree.kill(&mut child, false).await;
            let _ = stderr_task.await;
            return Err(AiError::Timeout("FFmpeg 音频切分超时。".into()));
        }
        wait_res = child.wait() => {
            wait_res.map_err(|err| AiError::ExternalTool(format!("等待 FFmpeg 退出失败：{err}")))?
        }
    };

    tree.finish();
    let stderr_msg = stderr_task.await.unwrap_or_default();
    if !status.success() {
        let code = status.code().unwrap_or(-1);
        let detail = if stderr_msg.is_empty() {
            format!("FFmpeg 退出码 {code}")
        } else {
            stderr_msg
        };
        return Err(AiError::ExternalTool(format!("音频提取失败：{detail}")));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asr_cache_dir_enforces_0700_0600_and_rejects_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let cache_dir = root.path().join("asr-chunks");
        assert!(ensure_safe_asr_cache_dir(&cache_dir));

        let sample = AsrTranscription {
            text: "测试语音转写".into(),
            segments: Vec::new(),
        };
        write_cached_chunk_transcription(&cache_dir, "chunkhash_1", &sample);
        let cached = read_cached_chunk_transcription(&cache_dir, "chunkhash_1").unwrap();
        assert_eq!(cached.text, "测试语音转写");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = std::fs::metadata(&cache_dir).unwrap().permissions().mode() & 0o777;
            let file_mode = std::fs::metadata(cache_dir.join("chunkhash_1.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(file_mode, 0o600);

            let symlink_dir = root.path().join("sym-asr");
            std::os::unix::fs::symlink(&cache_dir, &symlink_dir).unwrap();
            assert!(!ensure_safe_asr_cache_dir(&symlink_dir));
            assert!(read_cached_chunk_transcription(&symlink_dir, "chunkhash_1").is_none());
        }
    }
}

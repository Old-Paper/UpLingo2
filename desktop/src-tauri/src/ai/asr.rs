use super::client::validate_wav_container;
use super::{AiError, DeepSeekClient};
use crate::media::downloader::find_binary;
use crate::media::DownloadCancelToken;
use crate::process_tree::{self, Command};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

pub const ASR_SAMPLE_RATE: u32 = 16_000;
pub const ASR_SEGMENT_SECS: u32 = 110;
pub const MAX_CHUNK_SAMPLES: usize = 120 * 16_000;
pub const MAX_TOTAL_SAMPLES: usize = 30 * 60 * 16_000;
pub const FFMPEG_ASR_TIMEOUT: Duration = Duration::from_secs(150);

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
    let output_pattern = output_dir.join("speech-%04d.wav");
    vec![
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
        "-segment_time".into(),
        ASR_SEGMENT_SECS.to_string(),
        "-reset_timestamps".into(),
        "1".into(),
        "-segment_format".into(),
        "wav".into(),
        output_pattern.to_string_lossy().into_owned(),
    ]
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
    transcribe_video_file_with_ffmpeg(source_path, &ffmpeg, client, cancel, on_progress).await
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
    if cancel.is_cancelled() {
        return Err(AiError::Cancelled);
    }
    let meta = std::fs::symlink_metadata(source_path).map_err(|_| {
        AiError::InvalidInput("请选择本地音频或视频文件。".into())
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(AiError::InvalidInput("请选择有效的本地常规音视频文件（不支持符号链接）。".into()));
    }
    let temp_dir = TempDirGuard::create_0700()?;
    let args = build_ffmpeg_asr_args(source_path, temp_dir.path());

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

    let mut validated_chunks: Vec<Vec<u8>> = Vec::with_capacity(chunk_paths.len());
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
        total_samples = total_samples
            .checked_add(samples)
            .ok_or_else(|| AiError::InvalidInput("音频总长度超出上限。".into()))?;
        if total_samples > MAX_TOTAL_SAMPLES {
            return Err(AiError::InvalidInput(
                "音频超过 30 分钟上限，暂不支持整条转写。".into(),
            ));
        }
        validated_chunks.push(bytes);
    }

    let total = validated_chunks.len();
    let mut segments: Vec<String> = Vec::with_capacity(total);

    for (idx, wav_bytes) in validated_chunks.into_iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(AiError::Cancelled);
        }
        on_progress(idx + 1, total);

        let text = tokio::select! {
            _ = cancel.cancelled() => return Err(AiError::Cancelled),
            res = client.transcribe_wav(&wav_bytes) => res,
        };
        let segment = match text {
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
        let trimmed = segment.trim();
        if !trimmed.is_empty() {
            segments.push(trimmed.to_string());
        }
    }

    if segments.is_empty() {
        return Err(AiError::MalformedResponse("音轨中未识别到语音。".into()));
    }

    Ok(segments.join("\n\n"))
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

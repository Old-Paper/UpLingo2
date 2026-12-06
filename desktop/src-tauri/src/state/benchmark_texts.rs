use super::persistence::{atomic_write_bytes, ensure_dir_0700};
use super::StateError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MAX_BENCHMARK_TEXT_FILE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTextPayload {
    #[serde(default)]
    pub transcript: String,
    #[serde(default)]
    pub ai_breakdown: String,
}

impl BenchmarkTextPayload {
    pub fn is_empty(&self) -> bool {
        self.transcript.trim().is_empty() && self.ai_breakdown.trim().is_empty()
    }
}

pub fn safe_video_text_stem(raw_id: &str) -> Option<String> {
    let trimmed = raw_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 120
        || trimmed.contains("..")
        || trimmed.chars().all(|c| c == '.')
    {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return None;
    }
    Some(trimmed.to_string())
}

pub fn benchmark_text_filename(video_id: &str) -> Option<String> {
    safe_video_text_stem(video_id).map(|stem| format!("{stem}.json"))
}

pub fn benchmark_texts_dir(root_dir: &Path) -> PathBuf {
    root_dir.join("benchmarks").join("texts")
}

pub fn validate_existing_benchmark_texts_dir_safe(
    root_dir: &Path,
) -> Result<Option<PathBuf>, StateError> {
    let benchmarks_dir = root_dir.join("benchmarks");
    match std::fs::symlink_metadata(&benchmarks_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(StateError::Io(
                    "benchmarks 目录为符号链接或非常规目录，已拒绝访问。".into(),
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(StateError::Io(format!("无法检查 benchmarks 目录：{err}")));
        }
    }

    let texts_dir = benchmark_texts_dir(root_dir);
    match std::fs::symlink_metadata(&texts_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(StateError::Io(
                    "benchmarks/texts 目录为符号链接或非常规目录，已拒绝访问。".into(),
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(StateError::Io(format!(
                "无法检查 benchmarks/texts 目录：{err}"
            )));
        }
    }

    let canon = std::fs::canonicalize(&texts_dir)
        .map_err(|err| StateError::Io(format!("无法解析 benchmarks/texts 真实路径：{err}")))?;
    Ok(Some(canon))
}

fn ensure_benchmark_texts_dir_safe(root_dir: &Path) -> Result<PathBuf, StateError> {
    let benchmarks_dir = root_dir.join("benchmarks");
    ensure_dir_0700(&benchmarks_dir)?;
    let bm_meta = std::fs::symlink_metadata(&benchmarks_dir)
        .map_err(|err| StateError::Io(format!("无法读取 benchmarks 目录：{err}")))?;
    if bm_meta.file_type().is_symlink() || !bm_meta.is_dir() {
        return Err(StateError::Io(
            "benchmarks 目录为符号链接或非常规目录，已拒绝写入。".into(),
        ));
    }

    let texts_dir = benchmark_texts_dir(root_dir);
    ensure_dir_0700(&texts_dir)?;
    let tx_meta = std::fs::symlink_metadata(&texts_dir)
        .map_err(|err| StateError::Io(format!("无法读取 benchmarks/texts 目录：{err}")))?;
    if tx_meta.file_type().is_symlink() || !tx_meta.is_dir() {
        return Err(StateError::Io(
            "benchmarks/texts 目录为符号链接或非常规目录，已拒绝写入。".into(),
        ));
    }
    std::fs::canonicalize(&texts_dir)
        .map_err(|err| StateError::Io(format!("无法解析 benchmarks/texts 真实路径：{err}")))
}

pub fn read_benchmark_texts(
    root_dir: &Path,
    video_id: &str,
) -> Result<Option<BenchmarkTextPayload>, StateError> {
    let Some(fname) = benchmark_text_filename(video_id) else {
        return Ok(None);
    };
    let Some(canon_dir) = validate_existing_benchmark_texts_dir_safe(root_dir)? else {
        return Ok(None);
    };
    let path = canon_dir.join(fname);
    let meta = match std::fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(StateError::Io(format!("读取对标冷文本失败：{err}")));
        }
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(StateError::Io(
            "对标文本文件为符号链接或非常规文件，已拒绝读取。".into(),
        ));
    }
    if meta.len() as usize > MAX_BENCHMARK_TEXT_FILE_BYTES {
        return Err(StateError::Io("对标文本文件超出 16 MiB 上限。".into()));
    }
    let bytes = std::fs::read(&path)
        .map_err(|err| StateError::Io(format!("读取对标冷文本内容失败：{err}")))?;
    let payload: BenchmarkTextPayload = serde_json::from_slice(&bytes)
        .map_err(|err| StateError::Io(format!("解析对标冷文本 JSON 失败：{err}")))?;
    Ok(Some(payload))
}

pub fn write_benchmark_texts(
    root_dir: &Path,
    video_id: &str,
    transcript: &str,
    ai_breakdown: &str,
) -> Result<(), StateError> {
    let Some(fname) = benchmark_text_filename(video_id) else {
        return Err(StateError::Io("对标视频 ID 非法，无法写入文本文件。".into()));
    };
    let payload = BenchmarkTextPayload {
        transcript: transcript.to_string(),
        ai_breakdown: ai_breakdown.to_string(),
    };
    if payload.is_empty() {
        delete_benchmark_texts(root_dir, video_id);
        return Ok(());
    }
    let canon_dir = ensure_benchmark_texts_dir_safe(root_dir)?;
    let dst = canon_dir.join(fname);
    if let Ok(meta) = std::fs::symlink_metadata(&dst) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(StateError::Io(
                "对标文本目标路径为符号链接或非常规文件，已拒绝写入。".into(),
            ));
        }
    }
    let mut bytes = serde_json::to_vec(&payload)
        .map_err(|err| StateError::Io(format!("序列化对标文本失败：{err}")))?;
    bytes.push(b'\n');
    if bytes.len() > MAX_BENCHMARK_TEXT_FILE_BYTES {
        return Err(StateError::Io("对标文本超过 16 MiB 限制，未写入。".into()));
    }
    atomic_write_bytes(&dst, ".texts-", &bytes)
}

pub fn delete_benchmark_texts(root_dir: &Path, video_id: &str) {
    let Some(fname) = benchmark_text_filename(video_id) else {
        return;
    };
    let Ok(Some(canon_dir)) = validate_existing_benchmark_texts_dir_safe(root_dir) else {
        return;
    };
    let dst = canon_dir.join(fname);
    if let Ok(meta) = std::fs::symlink_metadata(&dst) {
        if !meta.file_type().is_symlink() && meta.is_file() {
            let _ = std::fs::remove_file(dst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn benchmark_texts_atomic_write_permissions_symlink_guard_and_cap() {
        let dir = tempfile::tempdir().unwrap();
        write_benchmark_texts(dir.path(), "bv_1", "[00:05] 钩子切入", "AI 拆解内容").unwrap();

        let payload = read_benchmark_texts(dir.path(), "bv_1").unwrap().unwrap();
        assert_eq!(payload.transcript, "[00:05] 钩子切入");
        assert_eq!(payload.ai_breakdown, "AI 拆解内容");

        let texts_dir = dir.path().join("benchmarks").join("texts");
        let file_path = texts_dir.join("bv_1.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = std::fs::metadata(&texts_dir).unwrap().permissions().mode() & 0o777;
            let file_mode = std::fs::metadata(&file_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(file_mode, 0o600);

            let victim = dir.path().join("victim.json");
            std::fs::write(&victim, b"{}").unwrap();
            let sym_path = texts_dir.join("bv_sym.json");
            std::os::unix::fs::symlink(&victim, &sym_path).unwrap();
            assert!(read_benchmark_texts(dir.path(), "bv_sym").is_err());
            assert!(write_benchmark_texts(dir.path(), "bv_sym", "a", "").is_err());
        }

        // Empty write removes cold file
        write_benchmark_texts(dir.path(), "bv_1", "", "").unwrap();
        assert!(!file_path.exists());

        // Over 16 MiB cap rejects without writing
        let huge = "a".repeat(MAX_BENCHMARK_TEXT_FILE_BYTES + 1024);
        assert!(write_benchmark_texts(dir.path(), "bv_huge", &huge, "").is_err());
        assert!(!texts_dir.join("bv_huge.json").exists());
    }
}

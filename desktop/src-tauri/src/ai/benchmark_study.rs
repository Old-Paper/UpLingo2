use super::asr::resolve_ffmpeg_binary;
use super::{AiError, DeepSeekClient};
use crate::state::BenchmarkVideo;
use base64::Engine as _;
use std::path::{Path, PathBuf};

pub const MAX_BENCHMARK_TRANSCRIPT_CHARS: usize = 12_000;
const MAX_KEYFRAME_STRIP_BYTES: usize = 120 * 1024;

pub fn build_benchmark_study_prompts(video: &BenchmarkVideo) -> Result<(String, String), AiError> {
    build_benchmark_study_prompts_with_context(video, None, false)
}

pub fn build_benchmark_study_prompts_with_context(
    video: &BenchmarkVideo,
    brand_context: Option<&str>,
    has_keyframes: bool,
) -> Result<(String, String), AiError> {
    if video.transcript.trim().is_empty()
        && video.summary_text.trim().is_empty()
        && video.title.trim().is_empty()
    {
        return Err(AiError::InvalidInput(
            "请先补充标题、简介或逐字稿，再开始结构拆解。".into(),
        ));
    }

    let transcript = if video.transcript.chars().count() > MAX_BENCHMARK_TRANSCRIPT_CHARS {
        let prefix: String = video
            .transcript
            .chars()
            .take(MAX_BENCHMARK_TRANSCRIPT_CHARS)
            .collect();
        format!("{prefix}\n[逐字稿已截断，以上为前 12000 字]")
    } else {
        video.transcript.clone()
    };

    let mut system = "你是短视频内容分析师。请基于给定素材做事实清楚、可执行的中文拉片拆解，不虚构素材中没有的信息。请严格按五个模块输出，并为每个模块写出观察依据。若逐字稿包含时间码，请在模块 1 至 4 的标题或首行标注对应的时间区间（例如 [00:00-00:05]），模块 5 仅列动作清单无需标注时间区间。".to_string();
    if brand_context.is_some() || has_keyframes {
        system.push_str(" 若当前接口支持 JSON 输出，优先返回如下紧凑 JSON（字段不可虚构）：{\"hookArchetype\":\"反常识前置|视觉对比|痛点提问|数字拆解\",\"visualHookNotes\":\"前3秒画面观察\",\"modules\":[{\"moduleNumber\":1,\"heading\":\"前 3 秒钩子与留人机制\",\"timeRange\":\"00:00-00:05\",\"body\":\"...\"},...,{\"moduleNumber\":5,\"heading\":\"可迁移借鉴清单\",\"timeRange\":null,\"body\":\"...\"}]}；若无法输出严格 JSON，也可保持 1.–5. 编号文本格式。");
    }

    let brand_section = brand_context
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("\n\n创作者自身近期高分作品特征参考：\n{s}"))
        .unwrap_or_default();
    let visual_note = if has_keyframes {
        "\n\n另已附带该对标视频前 3 秒抽帧拼图（左至右约 0.5s / 1.5s / 2.5s），请结合开场画面构图、人物状态与字幕条辅助拆解模块 1 与可迁移建议。"
    } else {
        ""
    };

    let user = format!(
        "请拆解这条对标视频。\n\
标题：{}\n\
作者：{}\n\
简介：{}\n\
逐字稿：\n\
{}{}{}\n\n\
请按以下五个模块输出（若素材含时间码，模块 1–4 请附可选 [mm:ss-mm:ss] 锚点）：\n\
1. 前 3 秒钩子与留人机制\n\
2. 内容结构与节奏脉络\n\
3. 情绪转折与表达亮点\n\
4. 互动引导与转化设计\n\
5. 可迁移借鉴清单（3 条具体可执行动作）",
        video.title, video.author, video.summary_text, transcript, brand_section, visual_note
    );

    Ok((system, user))
}

struct KeyframeTempDirGuard(PathBuf);

impl Drop for KeyframeTempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn extract_opening_keyframe_strip(video_path: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(video_path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let ffmpeg = resolve_ffmpeg_binary()?;
    let tmp_dir =
        std::env::temp_dir().join(format!("inchwise-kf-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&tmp_dir).ok()?;
    let _guard = KeyframeTempDirGuard(tmp_dir.clone());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_dir, std::fs::Permissions::from_mode(0o700));
    }
    let out_jpg = tmp_dir.join("opening.jpg");

    let mut cmd = std::process::Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-protocol_whitelist",
        "file",
        "-i",
    ])
    .arg(video_path)
    .args([
        "-t",
        "3.2",
        "-vf",
        "fps=1,scale=240:-2,tile=3x1",
        "-frames:v",
        "1",
        "-q:v",
        "6",
    ])
    .arg(&out_jpg)
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let ok = cmd.status().ok().is_some_and(|s| s.success());
    if !ok {
        return None;
    }
    let out_meta = std::fs::symlink_metadata(&out_jpg).ok()?;
    if out_meta.file_type().is_symlink() || !out_meta.is_file() {
        return None;
    }
    std::fs::read(&out_jpg)
        .ok()
        .filter(|b| !b.is_empty() && b.len() <= MAX_KEYFRAME_STRIP_BYTES)
        .map(|b| {
            let encoded = base64::engine::general_purpose::STANDARD.encode(b);
            format!("data:image/jpeg;base64,{encoded}")
        })
}

pub async fn analyze_benchmark_structure(
    client: &DeepSeekClient,
    video: &BenchmarkVideo,
) -> Result<String, AiError> {
    let (system, user) = build_benchmark_study_prompts(video)?;
    client.generate_script(&system, &user).await
}

pub async fn analyze_benchmark_structure_with_context(
    client: &DeepSeekClient,
    video: &BenchmarkVideo,
    brand_context: Option<&str>,
    keyframe_data_urls: &[String],
) -> Result<String, AiError> {
    let (system, user) =
        build_benchmark_study_prompts_with_context(video, brand_context, !keyframe_data_urls.is_empty())?;
    client
        .generate_script_with_images(&system, &user, keyframe_data_urls)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyframe_temp_dir_guard_removes_dir_on_drop() {
        let root = std::env::temp_dir().join(format!("inchwise-kf-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let nested = root.join("opening.jpg");
        std::fs::write(&nested, b"jpg").unwrap();
        {
            let _guard = KeyframeTempDirGuard(root.clone());
            assert!(root.exists());
        }
        assert!(!root.exists(), "KeyframeTempDirGuard Drop must remove temp dir");
    }
}

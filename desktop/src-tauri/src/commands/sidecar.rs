use super::emit_state_updated;
use crate::sidecar::{
    build_install_url_with_base, ensure_brand_profile, ensure_sidecar_config, locate_node,
    mask_token, parse_collect_report, parse_comments_report, redact_token,
    resolve_inchwise_bin_for_sidecar, resolve_sidecar_dir, resolve_widget_base_url,
    run_hub_command, ManagedSidecarState, NodeLocateOutcome, SidecarPaths,
};
use crate::gateway::parser::redact_sensitive;
use crate::{AppConfig, ManagedCredentialStore, ManagedWorkspaceStore};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;
use tauri::Manager;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarBrandInput {
    pub brand: String,
    pub target_brand: Option<String>,
    pub only: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarCollectInput {
    pub brand: Option<String>,
    pub target_brand: Option<String>,
    pub only: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarCommentsInput {
    pub brand: String,
    pub target_brand: Option<String>,
    pub work: Option<String>,
    pub only: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarWidgetControlInput {
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarPlatformHealthDto {
    pub platform: String,
    pub slug: String,
    pub logged_in: bool,
    /// The platform could not be checked (no rules, no browser). Neither signed in nor signed out: recording it as
    /// signed out would show an "expired login" dot for a platform nothing was learnt about.
    pub skipped: bool,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarDoctorResultDto {
    pub ok: bool,
    pub brand: String,
    pub summary: String,
    pub lines: Vec<String>,
    pub platform_states: Vec<SidecarPlatformHealthDto>,
    pub exit_code: i32,
    pub raw_output: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarLoginResultDto {
    pub ok: bool,
    pub brand: String,
    pub message: String,
    pub exit_code: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarCollectResultDto {
    pub ok: bool,
    pub summary: String,
    pub updated_days: usize,
    pub pending_days: usize,
    pub kept_days: usize,
    pub problems: Vec<String>,
    pub inbox_imported: usize,
    pub revision: u64,
    pub raw_output: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarCommentsResultDto {
    pub ok: bool,
    pub summary: String,
    pub files: usize,
    pub comments: usize,
    pub truncated: usize,
    pub errors: Vec<String>,
    pub raw_output: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarWidgetStatusDto {
    pub running: bool,
    pub port: u16,
    pub base_url: String,
    pub masked_token: String,
    pub token_configured: bool,
    pub sidecar_ready: bool,
    pub node_ready: bool,
    pub node_version: Option<String>,
    pub browser_ready: bool,
    pub browser_name: Option<String>,
    pub config_path: Option<String>,
    pub last_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarWidgetControlResultDto {
    pub running: bool,
    pub message: String,
    pub install_url: Option<String>,
    pub status: SidecarWidgetStatusDto,
}

struct PreparedSidecar {
    node_bin: std::path::PathBuf,
    sidecar_dir: std::path::PathBuf,
    paths: SidecarPaths,
    inchwise_bin: std::path::PathBuf,
    config: crate::sidecar::EnsureConfigOutcome,
}

fn prepare_sidecar(
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
) -> Result<PreparedSidecar, String> {
    let node_bin = match locate_node(None) {
        NodeLocateOutcome::Found { path, .. } => path,
        other => {
            return Err(other
                .problem_message()
                .unwrap_or_else(|| "Node.js >= 22.5 不可用".to_string()))
        }
    };
    let sidecar_dir = resolve_sidecar_dir(resource_dir)?;
    let paths = SidecarPaths::resolve(&app_config.paths, &sidecar_dir);
    let inchwise_bin = resolve_inchwise_bin_for_sidecar();
    let config = ensure_sidecar_config(&paths, &sidecar_dir, &inchwise_bin)?;
    Ok(PreparedSidecar {
        node_bin,
        sidecar_dir,
        paths,
        inchwise_bin,
        config,
    })
}

fn canonical_sidecar_platform(raw: &str) -> Option<(&'static str, &'static str)> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "b站" | "bilibili" => Some(("B站", "bilibili")),
        "小红书" | "xiaohongshu" | "xhs" => Some(("小红书", "xhs")),
        "抖音" | "douyin" => Some(("抖音", "douyin")),
        "视频号" | "channels" | "shipinhao" | "wechatchannels" | "wechat_channels" => {
            Some(("视频号", "channels"))
        }
        "youtube" | "yt" => Some(("YouTube", "youtube")),
        "x" | "twitter" => Some(("X", "x")),
        "instagram" | "ig" => Some(("Instagram", "instagram")),
        "tiktok" => Some(("TikTok", "tiktok")),
        _ => None,
    }
}

pub fn parse_doctor_platform_states(output: &str) -> Vec<SidecarPlatformHealthDto> {
    let mut states = Vec::new();
    for raw_line in output.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('[') {
            continue;
        }
        let split = trimmed
            .split_once('：')
            .or_else(|| trimmed.split_once(':'));
        let Some((lhs, rhs)) = split else {
            continue;
        };
        let Some((platform, slug)) = canonical_sidecar_platform(lhs) else {
            continue;
        };
        let rhs_trim = rhs.trim();
        let (logged_in, skipped, detail) = if let Some(rest) = rhs_trim.strip_prefix('✅') {
            let d = rest.trim();
            (true, false, if d.is_empty() { "已登录".to_string() } else { d.to_string() })
        } else if let Some(rest) = rhs_trim.strip_prefix('❌') {
            let d = rest.trim();
            (false, false, if d.is_empty() { "未登录".to_string() } else { d.to_string() })
        } else if let Some(rest) = rhs_trim.strip_prefix('⚠') {
            // "\u{26a0}\u{fe0f}" and a bare "\u{26a0}" both mean the same thing: not checked, not a failure. The emoji
            // presentation selector has to go too, or it ends up inside the detail text.
            let d = rest.trim_start_matches('\u{fe0f}').trim();
            (false, true, if d.is_empty() { "暂不支持体检".to_string() } else { d.to_string() })
        } else if rhs_trim.contains('✅') {
            (true, false, rhs_trim.replace('✅', "").trim().to_string())
        } else if rhs_trim.contains('❌') {
            (false, false, rhs_trim.replace('❌', "").trim().to_string())
        } else if rhs_trim.contains('⚠') {
            let d = rhs_trim.replace(['⚠', '\u{fe0f}'], "").trim().to_string();
            (false, true, d)
        } else if rhs_trim.starts_with("已登录") {
            (true, false, rhs_trim.to_string())
        } else if rhs_trim.starts_with("未登录") || rhs_trim.starts_with("登录检查失败") {
            (false, false, rhs_trim.to_string())
        } else {
            continue;
        };
        states.push(SidecarPlatformHealthDto {
            platform: platform.to_string(),
            slug: slug.to_string(),
            logged_in,
            skipped,
            detail,
        });
    }
    states
}

fn format_doctor_lines(output: &str) -> (bool, Vec<String>, String) {
    let lines: Vec<String> = output
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| {
            l.replace("：✅ ", "：")
                .replace("：❌ ", "：登录检查失败 · ")
        })
        .collect();
    let has_fail = output.lines().any(|l| l.contains("❌"));
    let summary = if lines.is_empty() {
        "体检完成".to_string()
    } else {
        lines.join("\n")
    };
    (!has_fail, lines, summary)
}

fn prepare_brand_hub_command(
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    subcommand: &str,
    brand: &str,
    target_brand: Option<&str>,
    work: Option<&str>,
    only: Option<Vec<String>>,
) -> Result<(String, PreparedSidecar, Vec<String>), String> {
    let clean_brand = brand.trim().to_string();
    if clean_brand.is_empty() {
        return Err("请先选择或填写品牌名称。".to_string());
    }
    let prep = prepare_sidecar(app_config, resource_dir)?;
    let target = target_brand.map(str::trim).filter(|s| !s.is_empty());
    let profile_brand = ensure_brand_profile(
        &prep.paths,
        &prep.sidecar_dir,
        &prep.inchwise_bin,
        target.unwrap_or(&clean_brand),
    )?;

    let mut args = vec![
        subcommand.to_string(),
        "--brand".to_string(),
        profile_brand,
    ];
    if let Some(tb) = target {
        args.push("--target-brand".to_string());
        args.push(tb.to_string());
    }
    if let Some(w) = work {
        args.push("--work".to_string());
        args.push(w.to_string());
    }
    // [FORK-FIX]: An explicitly empty login selection must not expand to all platforms.
    if let Some(only) = only.filter(|v| subcommand == "login" || !v.is_empty()) {
        args.push("--only".to_string());
        args.push(only.join(","));
    }
    Ok((clean_brand, prep, args))
}

pub async fn run_doctor_impl(
    sidecar_state: &ManagedSidecarState,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    input: SidecarBrandInput,
) -> Result<SidecarDoctorResultDto, String> {
    let (clean_brand, prep, args) = prepare_brand_hub_command(
        app_config,
        resource_dir,
        "doctor",
        &input.brand,
        input.target_brand.as_deref(),
        None,
        input.only,
    )?;

    let exec = run_hub_command(
        &prep.node_bin,
        &prep.sidecar_dir,
        &prep.paths,
        &prep.inchwise_bin,
        &args,
        Duration::from_secs(180),
        &prep.config.widget_token,
    )
    .await?;

    let (no_bad_lines, lines, summary) = format_doctor_lines(&exec.stdout);
    let platform_states = parse_doctor_platform_states(&exec.stdout);
    let final_summary = if exec.ok {
        summary
    } else if !exec.stderr.is_empty() {
        format!("体检失败：{}", exec.stderr)
    } else if !exec.stdout.is_empty() {
        exec.stdout.clone()
    } else {
        format!("体检失败（退出码 {}）", exec.exit_code)
    };

    sidecar_state.set_last_message(&final_summary);
    Ok(SidecarDoctorResultDto {
        ok: exec.ok && no_bad_lines,
        brand: clean_brand,
        summary: final_summary,
        lines,
        platform_states,
        exit_code: exec.exit_code,
        raw_output: exec.stdout,
    })
}

pub async fn run_login_impl(
    sidecar_state: &ManagedSidecarState,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    input: SidecarBrandInput,
) -> Result<SidecarLoginResultDto, String> {
    let (clean_brand, prep, args) = prepare_brand_hub_command(
        app_config,
        resource_dir,
        "login",
        &input.brand,
        input.target_brand.as_deref(),
        None,
        input.only,
    )?;

    let exec = run_hub_command(
        &prep.node_bin,
        &prep.sidecar_dir,
        &prep.paths,
        &prep.inchwise_bin,
        &args,
        // [FORK-FIX]: Include the brand lease wait, browser startup and navigation deadlines.
        Duration::from_secs(90),
        &prep.config.widget_token,
    )
    .await?;

    let message = if exec.ok {
        if exec.stdout.is_empty() {
            format!("已打开「{clean_brand}」专用浏览器登录页")
        } else {
            exec.stdout.clone()
        }
    } else if !exec.stderr.is_empty() {
        format!("打开失败：{}", exec.stderr)
    } else if !exec.stdout.is_empty() {
        format!("打开失败：{}", exec.stdout)
    } else {
        format!("打开失败（退出码 {}）", exec.exit_code)
    };

    sidecar_state.set_last_message(&message);
    Ok(SidecarLoginResultDto {
        ok: exec.ok,
        brand: clean_brand,
        message,
        exit_code: exec.exit_code,
    })
}

pub async fn run_collect_impl(
    sidecar_state: &ManagedSidecarState,
    managed_store: &ManagedWorkspaceStore,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    input: SidecarCollectInput,
) -> Result<SidecarCollectResultDto, String> {
    let restore_epoch = {
        let _workspace_guard = super::gateway::workspace_refresh_barrier()
            .read_owned()
            .await;
        super::gateway::workspace_restore_epoch()
    };
    let prep = prepare_sidecar(app_config, resource_dir)?;
    let mut args = vec!["collect".to_string()];

    let clean_brand = input
        .brand
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let target = input
        .target_brand
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    if let Some(ref b) = clean_brand {
        let profile_brand = ensure_brand_profile(
            &prep.paths,
            &prep.sidecar_dir,
            &prep.inchwise_bin,
            target.as_deref().unwrap_or(b.as_str()),
        )?;
        args.push("--brand".to_string());
        args.push(profile_brand);
        if let Some(ref tb) = target {
            args.push("--target-brand".to_string());
            args.push(tb.clone());
        }
    }

    // [FORK-FIX]: An account row refresh must only open that platform's page.
    if let Some(only) = input.only {
        args.push("--only".to_string());
        args.push(only.join(","));
    }

    let brand_count = if clean_brand.is_some() {
        1usize
    } else {
        prep.config.profiles.len().max(1)
    };
    let timeout = Duration::from_secs(180 * brand_count as u64);

    let exec = run_hub_command(
        &prep.node_bin,
        &prep.sidecar_dir,
        &prep.paths,
        &prep.inchwise_bin,
        &args,
        timeout,
        &prep.config.widget_token,
    )
    .await?;

    // IMPORTANT: Reload workspace store & scan agent inbox strictly synchronously AFTER `.await`
    let _workspace_guard = super::gateway::workspace_refresh_barrier()
        .read_owned()
        .await;
    if super::gateway::workspace_restore_epoch() != restore_epoch {
        return Err("工作区已恢复备份，已中止导入旧采集结果。".into());
    }
    let (inbox_imported, revision) = managed_store.with_store_mut(|store| {
        store.reload().map_err(|e| e.to_string())?;
        let report = store
            .scan_agent_inbox(Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((report.imported_count, store.snapshot().revision))
    })?;

    let parsed = parse_collect_report(&exec.stdout);
    // [FORK-FIX]: A hub process can exit cleanly while no account produced usable data.
    let ok = exec.ok && parsed.as_ref().is_none_or(|report| {
        report.updated_days + report.pending_days + report.kept_days > 0 || report.problems.is_empty()
    });
    let summary = if exec.ok {
        parsed
            .as_ref()
            .map(|r| r.summary.clone())
            .unwrap_or_else(|| "采集完成。".to_string())
    } else {
        let detail = if !exec.stderr.is_empty() {
            exec.stderr.as_str()
        } else {
            exec.stdout.as_str()
        };
        format!("采集异常：{detail}")
    };

    sidecar_state.set_last_message(&summary);
    Ok(SidecarCollectResultDto {
        ok,
        summary,
        updated_days: parsed.as_ref().map_or(0, |r| r.updated_days),
        pending_days: parsed.as_ref().map_or(0, |r| r.pending_days),
        kept_days: parsed.as_ref().map_or(0, |r| r.kept_days),
        problems: parsed.map_or_else(Vec::new, |r| r.problems),
        inbox_imported,
        revision,
        raw_output: exec.stdout,
    })
}

pub async fn run_fetch_comments_impl(
    sidecar_state: &ManagedSidecarState,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    input: SidecarCommentsInput,
) -> Result<SidecarCommentsResultDto, String> {
    let work = input
        .work
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (clean_brand, prep, args) = prepare_brand_hub_command(
        app_config,
        resource_dir,
        "comments",
        &input.brand,
        input.target_brand.as_deref(),
        work,
        input.only,
    )?;

    let timeout = Duration::from_secs(if work.is_some() { 300 } else { 1800 });
    let exec = run_hub_command(
        &prep.node_bin,
        &prep.sidecar_dir,
        &prep.paths,
        &prep.inchwise_bin,
        &args,
        timeout,
        &prep.config.widget_token,
    )
    .await?;

    let parsed = parse_comments_report(&exec.stdout);
    let summary = if exec.ok {
        match parsed.as_ref() {
            Some(r) => {
                if r.summary.starts_with("拉到") {
                    format!("「{clean_brand}」{}到「复盘」里点开作品就能看。", r.summary)
                } else {
                    format!("「{clean_brand}」{}", r.summary)
                }
            }
            None => format!("「{clean_brand}」评论拉取完成"),
        }
    } else {
        let err_detail = if !exec.stderr.is_empty() {
            exec.stderr.as_str()
        } else {
            parsed
                .as_ref()
                .map(|r| r.summary.as_str())
                .unwrap_or(exec.stdout.as_str())
        };
        format!("「{clean_brand}」拉评论失败：{err_detail}")
    };

    sidecar_state.set_last_message(&summary);
    Ok(SidecarCommentsResultDto {
        ok: exec.ok,
        summary,
        files: parsed.as_ref().map_or(0, |r| r.files),
        comments: parsed.as_ref().map_or(0, |r| r.comments),
        truncated: parsed.as_ref().map_or(0, |r| r.truncated),
        errors: parsed.map_or_else(Vec::new, |r| r.errors),
        raw_output: exec.stdout,
    })
}

pub async fn build_widget_status_impl(
    sidecar_state: &ManagedSidecarState,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
) -> SidecarWidgetStatusDto {
    let runtime = sidecar_state.widget_runtime_info().await;
    let node_outcome = locate_node(None);
    let (node_ready, node_version) = match &node_outcome {
        NodeLocateOutcome::Found { version, .. } => (true, Some(version.clone())),
        NodeLocateOutcome::TooOld { version, .. } => (false, Some(version.clone())),
        NodeLocateOutcome::Missing => (false, None),
    };
    #[cfg(not(windows))]
    let (browser_ready, browser_name) = crate::sidecar::probe_browser_ready();
    #[cfg(windows)]
    let (browser_ready, browser_name) = {
        let (config, dir) = crate::sidecar::windows_browser_probe_paths(&app_config.paths, resource_dir);
        let browser = crate::commands::environment::discover_windows_browser(&config, &dir);
        (browser.is_some(), browser.map(|(name, _, _)| name))
    };

    let sidecar_dir_res = resolve_sidecar_dir(resource_dir);
    let sidecar_ready = sidecar_dir_res.is_ok();

    let mut port = 8787u16;
    let mut base_url = resolve_widget_base_url(port, None, None);
    let mut masked_token = String::new();
    let mut token_configured = false;
    let mut config_path_str = None;

    if let Ok(ref sdir) = sidecar_dir_res {
        let paths = SidecarPaths::resolve(&app_config.paths, sdir);
        let inchwise_bin = resolve_inchwise_bin_for_sidecar();
        if let Ok(cfg) = ensure_sidecar_config(&paths, sdir, &inchwise_bin) {
            port = cfg.port;
            base_url = resolve_widget_base_url(port, Some(&paths), None);
            masked_token = mask_token(&cfg.widget_token);
            token_configured = !cfg.widget_token.is_empty();
            config_path_str = Some(cfg.config_path.to_string_lossy().into_owned());
        }
    }

    let running = if let Some((rt_port, rt_url, _)) = runtime {
        port = rt_port;
        base_url = rt_url;
        true
    } else {
        false
    };

    SidecarWidgetStatusDto {
        running,
        port,
        base_url,
        masked_token,
        token_configured,
        sidecar_ready,
        node_ready,
        node_version,
        browser_ready,
        browser_name,
        config_path: config_path_str,
        last_message: sidecar_state.last_message(),
    }
}

pub async fn run_widget_control_impl(
    sidecar_state: &ManagedSidecarState,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    input: SidecarWidgetControlInput,
) -> Result<SidecarWidgetControlResultDto, String> {
    match input.action.as_str() {
        "start" => {
            let prep = prepare_sidecar(app_config, resource_dir).map_err(|err| {
                let clean = redact_token(&err, "");
                sidecar_state.set_last_message(&clean);
                clean
            })?;
            let (port, base_url) = sidecar_state
                .start_widget_server(
                    &prep.node_bin,
                    &prep.sidecar_dir,
                    &prep.paths,
                    &prep.config,
                    &prep.inchwise_bin,
                )
                .await?;
            let status = build_widget_status_impl(sidecar_state, app_config, resource_dir).await;
            Ok(SidecarWidgetControlResultDto {
                running: true,
                message: format!("iPhone 只读小组件网关运行中：{base_url}（端口 {port}）"),
                install_url: None,
                status,
            })
        }
        "stop" => {
            let _stopped = sidecar_state.stop_widget_server().await;
            let status = build_widget_status_impl(sidecar_state, app_config, resource_dir).await;
            Ok(SidecarWidgetControlResultDto {
                running: false,
                message: "已停止 iPhone 小组件只读网关".to_string(),
                install_url: None,
                status,
            })
        }
        "copyInstallUrl" => {
            let sidecar_dir = resolve_sidecar_dir(resource_dir)?;
            let paths = SidecarPaths::resolve(&app_config.paths, &sidecar_dir);
            let inchwise_bin = resolve_inchwise_bin_for_sidecar();
            let cfg = ensure_sidecar_config(&paths, &sidecar_dir, &inchwise_bin)?;
            let base_url = resolve_widget_base_url(cfg.port, Some(&paths), None);
            let install_url = build_install_url_with_base(&base_url, &cfg.widget_token);
            let msg = format!(
                "已生成 iPhone Scriptable 小组件安装地址（端口 {}，只读口令 {}）",
                cfg.port,
                mask_token(&cfg.widget_token)
            );
            sidecar_state.set_last_message(&msg);
            let status = build_widget_status_impl(sidecar_state, app_config, resource_dir).await;
            Ok(SidecarWidgetControlResultDto {
                running: status.running,
                message: msg,
                install_url: Some(install_url),
                status,
            })
        }
        other => Err(format!(
            "未知小组件操作：{other}（支持 start / stop / copyInstallUrl）"
        )),
    }
}

#[tauri::command]
pub async fn sidecar_doctor<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sidecar_state: tauri::State<'_, ManagedSidecarState>,
    app_config: tauri::State<'_, AppConfig>,
    input: SidecarBrandInput,
) -> Result<SidecarDoctorResultDto, String> {
    let resource_dir = app.path().resource_dir().ok();
    run_doctor_impl(
        &sidecar_state,
        &app_config,
        resource_dir.as_deref(),
        input,
    )
    .await
}

#[tauri::command]
pub async fn sidecar_login<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sidecar_state: tauri::State<'_, ManagedSidecarState>,
    app_config: tauri::State<'_, AppConfig>,
    input: SidecarBrandInput,
) -> Result<SidecarLoginResultDto, String> {
    let resource_dir = app.path().resource_dir().ok();
    run_login_impl(
        &sidecar_state,
        &app_config,
        resource_dir.as_deref(),
        input,
    )
    .await
}

#[tauri::command]
pub async fn sidecar_collect<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sidecar_state: tauri::State<'_, ManagedSidecarState>,
    managed_store: tauri::State<'_, ManagedWorkspaceStore>,
    app_config: tauri::State<'_, AppConfig>,
    input: SidecarCollectInput,
) -> Result<SidecarCollectResultDto, String> {
    let resource_dir = app.path().resource_dir().ok();
    let res = run_collect_impl(
        &sidecar_state,
        &managed_store,
        &app_config,
        resource_dir.as_deref(),
        input,
    )
    .await?;
    emit_state_updated(&app, "sidecar_collect", res.revision);
    Ok(res)
}

#[tauri::command]
pub async fn sidecar_fetch_comments<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sidecar_state: tauri::State<'_, ManagedSidecarState>,
    managed_store: tauri::State<'_, ManagedWorkspaceStore>,
    app_config: tauri::State<'_, AppConfig>,
    input: SidecarCommentsInput,
) -> Result<SidecarCommentsResultDto, String> {
    let resource_dir = app.path().resource_dir().ok();
    let res = run_fetch_comments_impl(
        &sidecar_state,
        &app_config,
        resource_dir.as_deref(),
        input,
    )
    .await?;
    if res.files > 0 {
        if let Ok(rev) = managed_store.with_store(|s| Ok(s.snapshot().revision)) {
            emit_state_updated(&app, "sidecar_comments", rev);
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn sidecar_widget_status<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sidecar_state: tauri::State<'_, ManagedSidecarState>,
    app_config: tauri::State<'_, AppConfig>,
) -> Result<SidecarWidgetStatusDto, String> {
    let resource_dir = app.path().resource_dir().ok();
    Ok(build_widget_status_impl(&sidecar_state, &app_config, resource_dir.as_deref()).await)
}

#[tauri::command]
pub async fn sidecar_widget_control<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sidecar_state: tauri::State<'_, ManagedSidecarState>,
    app_config: tauri::State<'_, AppConfig>,
    input: SidecarWidgetControlInput,
) -> Result<SidecarWidgetControlResultDto, String> {
    let resource_dir = app.path().resource_dir().ok();
    run_widget_control_impl(
        &sidecar_state,
        &app_config,
        resource_dir.as_deref(),
        input,
    )
    .await
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendFeishuNotificationInput {
    #[serde(default)]
    pub kind: Option<String>,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub brand: Option<String>,
    #[serde(default)]
    pub web_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendFeishuNotificationResult {
    pub sent: bool,
    pub message: String,
}

fn feishu_header_template(kind: Option<&str>, title: &str) -> &'static str {
    match kind.unwrap_or("").trim() {
        "milestone" | "winner" | "success" => "green",
        "warning" | "alert" => "orange",
        "weekly" => "turquoise",
        "test" => "blue",
        _ => {
            if title.contains("突破") || title.contains("完成") || title.contains("战报") {
                "green"
            } else {
                "blue"
            }
        }
    }
}

pub fn build_feishu_interactive_card(input: &SendFeishuNotificationInput) -> Value {
    let clean_title = if input.title.trim().is_empty() {
        "积微创作者战报".to_string()
    } else {
        input.title.trim().chars().take(80).collect()
    };
    let head_title = match input.brand.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(brand) if !clean_title.contains(brand) => format!("{clean_title} · [{brand}]"),
        _ => clean_title,
    };
    let mut elements = vec![
        json!({
            "tag": "markdown",
            "content": input.body.trim(),
        }),
        json!({ "tag": "hr" }),
        json!({
            "tag": "note",
            "elements": [{
                "tag": "plain_text",
                "content": format!("积微 Inchwise · {}", Utc::now().format("%Y-%m-%d %H:%M UTC"))
            }]
        }),
    ];
    if let Some(url) = input.web_url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        elements.push(json!({
            "tag": "action",
            "actions": [{
                "tag": "button",
                "text": { "tag": "plain_text", "content": "打开积微看板" },
                "type": "primary",
                "url": url,
            }]
        }));
    }
    json!({
        "config": { "wide_screen_mode": true },
        "header": {
            "template": feishu_header_template(input.kind.as_deref(), &head_title),
            "title": { "tag": "plain_text", "content": head_title }
        },
        "elements": elements
    })
}

pub async fn send_feishu_notification_with_url(
    webhook_url: &str,
    input: &SendFeishuNotificationInput,
) -> Result<SendFeishuNotificationResult, String> {
    if input.body.trim().is_empty() && input.title.trim().is_empty() {
        return Err("通知标题和正文不能同时为空。".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败：{}", redact_sensitive(&e.to_string(), &[webhook_url])))?;

    let card = build_feishu_interactive_card(input);
    let payload = json!({
        "msg_type": "interactive",
        "card": card,
    });
    let resp = client
        .post(webhook_url)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("发送飞书通知失败：{}", redact_sensitive(&e.to_string(), &[webhook_url])))?;

    let status = resp.status();
    if status.is_redirection() {
        return Err("飞书机器人地址发生了非预期重定向，已中止发送。".into());
    }
    let body_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取飞书返回失败：{}", redact_sensitive(&e.to_string(), &[webhook_url])))?;
    if !status.is_success() {
        return Err(format!("飞书服务返回 HTTP {}", status.as_u16()));
    }
    if let Ok(parsed) = serde_json::from_slice::<Value>(&body_bytes) {
        if parsed.get("code").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
            // Fallback to plain text message when card schema is rejected by custom bot
            let text_payload = json!({
                "msg_type": "text",
                "content": { "text": format!("{}\n{}", input.title.trim(), input.body.trim()) },
            });
            let fb_resp = client
                .post(webhook_url)
                .json(&text_payload)
                .send()
                .await
                .map_err(|e| format!("飞书文本回退发送失败：{}", redact_sensitive(&e.to_string(), &[webhook_url])))?;
            if !fb_resp.status().is_success() {
                return Err(format!("飞书服务返回 HTTP {}", fb_resp.status().as_u16()));
            }
            return Ok(SendFeishuNotificationResult {
                sent: true,
                message: "已通过文本模式发送至飞书群机器人".into(),
            });
        }
    }
    Ok(SendFeishuNotificationResult {
        sent: true,
        message: "已发送飞书交互战报卡片".into(),
    })
}

#[tauri::command]
pub async fn send_feishu_notification(
    cred_store: tauri::State<'_, ManagedCredentialStore>,
    input: SendFeishuNotificationInput,
) -> Result<SendFeishuNotificationResult, String> {
    let secret = cred_store
        .inner()
        .inner()
        .resolve_feishu_webhook()
        .map_err(|err| match err {
            crate::credentials::CredentialError::MissingKey(_) => {
                "请先在「设置 → 团队飞书机器人通知」填写并保存 Webhook 地址。".to_string()
            }
            other => other.to_string(),
        })?;
    send_feishu_notification_with_url(secret.expose_secret(), &input).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_doctor_platform_states_extracts_structured_health() {
        let sample = "\
[墨点实验室:9335]
B站：✅ 已登录
小红书：❌ Cookie 已过期，请重新扫码
视频号：✅ 已登录
YouTube: ❌ 未登录
X：⚠️ 该平台还没有配置登录检测规则
Instagram：⚠️ 暂不支持体检
未知行：忽略
";
        let states = parse_doctor_platform_states(sample);
        assert_eq!(
            states,
            vec![
                SidecarPlatformHealthDto {
                    platform: "B站".to_string(),
                    slug: "bilibili".to_string(),
                    logged_in: true,
                    skipped: false,
                    detail: "已登录".to_string(),
                },
                SidecarPlatformHealthDto {
                    platform: "小红书".to_string(),
                    slug: "xhs".to_string(),
                    logged_in: false,
                    skipped: false,
                    detail: "Cookie 已过期，请重新扫码".to_string(),
                },
                SidecarPlatformHealthDto {
                    platform: "视频号".to_string(),
                    slug: "channels".to_string(),
                    logged_in: true,
                    skipped: false,
                    detail: "已登录".to_string(),
                },
                SidecarPlatformHealthDto {
                    platform: "YouTube".to_string(),
                    slug: "youtube".to_string(),
                    logged_in: false,
                    skipped: false,
                    detail: "未登录".to_string(),
                },
                SidecarPlatformHealthDto {
                    platform: "X".to_string(),
                    slug: "x".to_string(),
                    logged_in: false,
                    skipped: true,
                    detail: "该平台还没有配置登录检测规则".to_string(),
                },
                SidecarPlatformHealthDto {
                    platform: "Instagram".to_string(),
                    slug: "instagram".to_string(),
                    logged_in: false,
                    skipped: true,
                    detail: "暂不支持体检".to_string(),
                },
            ]
        );
    }

    #[tokio::test]
    async fn send_feishu_notification_posts_interactive_card_to_mock_server() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let captured_clone = std::sync::Arc::clone(&captured);

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = stream.read(&mut buf).await.unwrap();
            *captured_clone.lock().unwrap() = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = br#"{"code":0,"msg":"ok"}"#;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(header.as_bytes()).await.unwrap();
            stream.write_all(body).await.unwrap();
        });

        let url = format!("http://127.0.0.1:{}/hook/test-123", addr.port());
        let out = send_feishu_notification_with_url(
            &url,
            &SendFeishuNotificationInput {
                kind: Some("milestone".into()),
                title: "突破 10 万粉里程碑".into(),
                body: "全网总粉丝达到 100,240".into(),
                brand: None,
                web_url: None,
            },
        )
        .await
        .unwrap();

        server.await.unwrap();
        assert!(out.sent);
        let raw_req = captured.lock().unwrap().clone();
        assert!(raw_req.starts_with("POST /hook/test-123 HTTP/1.1"));
        assert!(raw_req.contains(r#""msg_type":"interactive""#));
        assert!(raw_req.contains("突破 10 万粉里程碑"));
    }
}

use super::emit_state_updated;
use crate::sidecar::{
    build_install_url, ensure_brand_profile, ensure_sidecar_config, locate_node, mask_token,
    parse_collect_report, parse_comments_report, redact_token,
    resolve_inchwise_bin_for_sidecar, resolve_sidecar_dir, run_hub_command, ManagedSidecarState,
    NodeLocateOutcome, SidecarPaths,
};
use crate::{AppConfig, ManagedWorkspaceStore};
use chrono::Utc;
use serde::{Deserialize, Serialize};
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
pub struct SidecarDoctorResultDto {
    pub ok: bool,
    pub brand: String,
    pub summary: String,
    pub lines: Vec<String>,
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

pub async fn run_doctor_impl(
    sidecar_state: &ManagedSidecarState,
    app_config: &AppConfig,
    resource_dir: Option<&Path>,
    input: SidecarBrandInput,
) -> Result<SidecarDoctorResultDto, String> {
    let clean_brand = input.brand.trim().to_string();
    if clean_brand.is_empty() {
        return Err("请先选择或填写品牌名称。".to_string());
    }
    let prep = prepare_sidecar(app_config, resource_dir)?;
    let target = input
        .target_brand
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let profile_brand = ensure_brand_profile(
        &prep.paths,
        &prep.sidecar_dir,
        &prep.inchwise_bin,
        target.unwrap_or(&clean_brand),
    )?;

    let mut args = vec!["doctor".to_string(), "--brand".to_string(), profile_brand];
    if let Some(tb) = target {
        args.push("--target-brand".to_string());
        args.push(tb.to_string());
    }
    if let Some(only) = input.only.filter(|v| !v.is_empty()) {
        args.push("--only".to_string());
        args.push(only.join(","));
    }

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
    let clean_brand = input.brand.trim().to_string();
    if clean_brand.is_empty() {
        return Err("请先选择或填写品牌名称。".to_string());
    }
    let prep = prepare_sidecar(app_config, resource_dir)?;
    let target = input
        .target_brand
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let profile_brand = ensure_brand_profile(
        &prep.paths,
        &prep.sidecar_dir,
        &prep.inchwise_bin,
        target.unwrap_or(&clean_brand),
    )?;

    let mut args = vec!["login".to_string(), "--brand".to_string(), profile_brand];
    if let Some(tb) = target {
        args.push("--target-brand".to_string());
        args.push(tb.to_string());
    }
    if let Some(only) = input.only.filter(|v| !v.is_empty()) {
        args.push("--only".to_string());
        args.push(only.join(","));
    }

    let exec = run_hub_command(
        &prep.node_bin,
        &prep.sidecar_dir,
        &prep.paths,
        &prep.inchwise_bin,
        &args,
        Duration::from_secs(45),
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
    let (inbox_imported, revision) = managed_store.with_store_mut(|store| {
        store.reload().map_err(|e| e.to_string())?;
        let report = store
            .scan_agent_inbox(Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((report.imported_count, store.snapshot().revision))
    })?;

    let parsed = parse_collect_report(&exec.stdout);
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
        ok: exec.ok,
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
    let clean_brand = input.brand.trim().to_string();
    if clean_brand.is_empty() {
        return Err("请先选择或填写品牌名称。".to_string());
    }
    let prep = prepare_sidecar(app_config, resource_dir)?;
    let target = input
        .target_brand
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let profile_brand = ensure_brand_profile(
        &prep.paths,
        &prep.sidecar_dir,
        &prep.inchwise_bin,
        target.unwrap_or(&clean_brand),
    )?;

    let mut args = vec!["comments".to_string(), "--brand".to_string(), profile_brand];
    if let Some(tb) = target {
        args.push("--target-brand".to_string());
        args.push(tb.to_string());
    }
    let work = input
        .work
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    if let Some(ref w) = work {
        args.push("--work".to_string());
        args.push(w.clone());
    }
    if let Some(only) = input.only.filter(|v| !v.is_empty()) {
        args.push("--only".to_string());
        args.push(only.join(","));
    }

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
    let mut base_url = "http://127.0.0.1:8787".to_string();
    let mut masked_token = String::new();
    let mut token_configured = false;
    let mut config_path_str = None;

    if let Ok(ref sdir) = sidecar_dir_res {
        let paths = SidecarPaths::resolve(&app_config.paths, sdir);
        let inchwise_bin = resolve_inchwise_bin_for_sidecar();
        if let Ok(cfg) = ensure_sidecar_config(&paths, sdir, &inchwise_bin) {
            port = cfg.port;
            base_url = format!("http://127.0.0.1:{port}");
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
            let install_url = build_install_url(cfg.port, &cfg.widget_token);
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

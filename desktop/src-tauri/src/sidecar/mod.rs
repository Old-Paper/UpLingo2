pub mod cli;

use crate::commands::environment::{
    discover_node_candidates, is_node_version_supported,
    parse_semver_tuple, run_cli_with_timeout,
};
use crate::AppPaths;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::fs::OpenOptions;
use std::net::{TcpListener, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use crate::process_tree::{self, Child, Command, ProcessTree};
use tokio::sync::{oneshot, Mutex as AsyncMutex, Notify};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NodeLocateOutcome {
    Found { path: PathBuf, version: String },
    TooOld { path: PathBuf, version: String },
    Missing,
}

impl NodeLocateOutcome {
    pub fn problem_message(&self) -> Option<String> {
        match self {
            Self::Found { .. } => None,
            Self::TooOld { path, version } => Some(format!(
                "找到了 Node.js {version}（{}），但浏览器助手需要 22.5 或更新的版本。请升级 Node.js 后再到「设置」检查依赖。",
                path.display()
            )),
            Self::Missing => Some(
                "没找到 Node.js。浏览器助手需要 Node.js >= 22.5 才能运行，请先安装后再试（可前往「设置 → 数据源与密钥」查看安装命令）。"
                    .to_string(),
            ),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SidecarPaths {
    pub is_isolated_root: bool,
    pub config_path: PathBuf,
    pub db_path: PathBuf,
    pub support_root: PathBuf,
    pub profiles_dir: PathBuf,
    pub inchwise_root: PathBuf,
}

impl SidecarPaths {
    pub fn resolve(app_paths: &AppPaths, sidecar_dir: &Path) -> Self {
        if app_paths.is_isolated_root {
            let sidecar_root = app_paths.root_dir.join("sidecar");
            return Self {
                is_isolated_root: true,
                config_path: sidecar_root.join("config.json"),
                db_path: sidecar_root.join("data").join("hub.db"),
                support_root: app_paths.root_dir.join(".sidecar-support"),
                profiles_dir: sidecar_root.join("profiles"),
                inchwise_root: app_paths.root_dir.clone(),
            };
        }

        let dev_config = sidecar_dir.join("config.json");
        let use_dev_dir = dev_config.is_file() && is_dir_writable(sidecar_dir);
        let (config_path, db_path) = if use_dev_dir {
            (dev_config, sidecar_dir.join("data").join("hub.db"))
        } else {
            let app_sidecar = app_paths.root_dir.join("sidecar");
            (
                app_sidecar.join("config.json"),
                app_sidecar.join("data").join("hub.db"),
            )
        };
        let support_root = app_paths
            .root_dir
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| app_paths.root_dir.clone());
        Self {
            is_isolated_root: false,
            config_path,
            db_path,
            support_root,
            profiles_dir: app_paths.root_dir.join("sidecar").join("profiles"),
            inchwise_root: app_paths.root_dir.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct EnsureConfigOutcome {
    pub config_path: PathBuf,
    pub port: u16,
    pub widget_token: String,
    pub profiles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SidecarExecOutput {
    pub ok: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CollectReportSummary {
    pub updated_days: usize,
    pub pending_days: usize,
    pub kept_days: usize,
    pub problems: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommentsReportSummary {
    pub files: usize,
    pub comments: usize,
    pub truncated: usize,
    pub errors: Vec<String>,
    pub summary: String,
}

struct WidgetProcessHandle {
    child: Child,
    port: u16,
    base_url: String,
    config_path: PathBuf,
    tree: ProcessTree,
    drain_task: tokio::task::JoinHandle<()>,
}

impl Drop for WidgetProcessHandle {
    fn drop(&mut self) {
        self.drain_task.abort();
    }
}

pub struct ManagedSidecarState {
    widget: Arc<AsyncMutex<Option<WidgetProcessHandle>>>,
    last_message: Mutex<Option<String>>,
    widget_stop: Notify,
    widget_generation: AtomicU64,
    exiting: AtomicBool,
}

impl Default for ManagedSidecarState {
    fn default() -> Self {
        Self::new()
    }
}

impl ManagedSidecarState {
    pub fn new() -> Self {
        Self {
            widget: Arc::new(AsyncMutex::new(None)),
            last_message: Mutex::new(None),
            widget_stop: Notify::new(),
            widget_generation: AtomicU64::new(0),
            exiting: AtomicBool::new(false),
        }
    }

    pub fn set_last_message(&self, msg: impl Into<String>) {
        if let Ok(mut g) = self.last_message.lock() {
            *g = Some(msg.into());
        }
    }

    pub fn last_message(&self) -> Option<String> {
        self.last_message.lock().ok().and_then(|g| g.clone())
    }

    pub async fn widget_runtime_info(&self) -> Option<(u16, String, PathBuf)> {
        let mut guard = self.widget.lock().await;
        let handle = guard.as_mut()?;
        match handle.child.try_wait() {
            Ok(Some(_status)) => {
                *guard = None;
                None
            }
            Ok(None) => Some((
                handle.port,
                handle.base_url.clone(),
                handle.config_path.clone(),
            )),
            Err(_) => {
                *guard = None;
                None
            }
        }
    }

    pub async fn start_widget_server(
        &self,
        node_bin: &Path,
        sidecar_dir: &Path,
        paths: &SidecarPaths,
        cfg: &EnsureConfigOutcome,
        inchwise_bin: &Path,
    ) -> Result<(u16, String), String> {
        // [FORK-FIX]: serialize startup and cancel it before stopping or exiting.
        let stop = self.widget_stop.notified();
        let generation = self.widget_generation.load(Ordering::Acquire);
        let is_stopping = || self.exiting.load(Ordering::Acquire)
            || self.widget_generation.load(Ordering::Acquire) != generation;
        let mut guard = self.widget.lock().await;
        if is_stopping() {
            return Err("Widget startup canceled".into());
        }
        if let Some(handle) = guard.as_mut() {
            if matches!(handle.child.try_wait(), Ok(None)) {
                return Ok((handle.port, handle.base_url.clone()));
            }
        }
        *guard = None;

        let script = sidecar_dir.join("src").join("widget-server.mjs");
        if !script.is_file() {
            return Err(format!("缺少小组件网关脚本：{}", script.display()));
        }

        let env_pairs = build_child_env(node_bin, paths, inchwise_bin);
        let mut cmd = Command::new(node_bin);
        cmd.current_dir(sidecar_dir)
            .arg(&script)
            .env_clear()
            .envs(env_pairs)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        // [FORK-FIX]: the widget and its helpers stop as one process tree.
        let (mut child, mut tree) = process_tree::spawn(&mut cmd)
            .map_err(|e| format!("启动小组件网关失败：{e}"))?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
        let ready_tx = Arc::new(Mutex::new(Some(ready_tx)));
        let recent_lines = Arc::new(Mutex::new(Vec::<String>::new()));

        let token_for_drain = cfg.widget_token.clone();
        let tx_out = Arc::clone(&ready_tx);
        let lines_out = Arc::clone(&recent_lines);
        let stdout_task = async move {
            if let Some(out) = stdout {
                let mut reader = BufReader::new(out).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let clean = redact_token(&line, &token_for_drain);
                    let is_ready = clean.contains("小组件网关已启动");
                    if let Ok(mut buf) = lines_out.lock() {
                        if buf.len() >= 32 {
                            buf.remove(0);
                        }
                        buf.push(clean);
                    }
                    if is_ready {
                        if let Some(sender) = tx_out.lock().ok().and_then(|mut g| g.take()) {
                            let _ = sender.send(Ok(()));
                        }
                    }
                }
            }
        };

        let token_for_err = cfg.widget_token.clone();
        let lines_err = Arc::clone(&recent_lines);
        let stderr_task = async move {
            if let Some(err) = stderr {
                let mut reader = BufReader::new(err).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if is_noisy_node_warning(&line) {
                        continue;
                    }
                    let clean = redact_token(&line, &token_for_err);
                    if let Ok(mut buf) = lines_err.lock() {
                        if buf.len() >= 32 {
                            buf.remove(0);
                        }
                        buf.push(clean);
                    }
                }
            }
        };

        let drain_task = tokio::spawn(async move {
            tokio::join!(stdout_task, stderr_task);
        });

        let deadline = tokio::time::sleep(Duration::from_secs(8));
        tokio::pin!(deadline);
        tokio::pin!(ready_rx, stop);

        let mut wait_err: Option<String> = None;
        loop {
            tokio::select! {
                _ = &mut stop => {
                    wait_err = Some("Widget startup canceled".into());
                    break;
                }
                res = &mut ready_rx => {
                    match res {
                        Ok(Ok(())) => break,
                        Ok(Err(e)) => { wait_err = Some(e); break; }
                        Err(_) => { break; }
                    }
                }
                _ = &mut deadline => {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            let tail = recent_lines.lock().ok().and_then(|v| v.last().cloned()).unwrap_or_default();
                            wait_err = Some(if tail.is_empty() {
                                format!("小组件网关提前退出（{status}）")
                            } else {
                                format!("小组件网关没有启动：{tail}")
                            });
                        }
                        Ok(None) => {
                            wait_err = Some("等待小组件网关就绪超时（8s）".to_string());
                        }
                        Err(e) => {
                            wait_err = Some(format!("检查小组件网关状态失败：{e}"));
                        }
                    }
                    break;
                }
                _ = tokio::time::sleep(Duration::from_millis(80)) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        let tail = recent_lines.lock().ok().and_then(|v| v.last().cloned()).unwrap_or_default();
                        wait_err = Some(if tail.is_empty() {
                            format!("小组件网关没有启动（退出码 {status}）")
                        } else {
                            format!("小组件网关没有启动：{tail}")
                        });
                        break;
                    }
                }
            }
        }

        if is_stopping() {
            wait_err = Some("Widget startup canceled".into());
        }
        if wait_err.is_none() && !matches!(child.try_wait(), Ok(None)) {
            wait_err = Some("Widget stopped before startup completed".into());
        }
        if let Some(err) = wait_err {
            tree.kill(&mut child, true).await;
            drain_task.abort();
            let clean_err = redact_token(&err, &cfg.widget_token);
            self.set_last_message(&clean_err);
            return Err(clean_err);
        }

        let base_url = resolve_widget_base_url(cfg.port, Some(paths), None);
        let msg = format!("iPhone 只读小组件网关运行中：{base_url}");
        self.set_last_message(&msg);

        *guard = Some(WidgetProcessHandle {
            child,
            port: cfg.port,
            base_url: base_url.clone(),
            config_path: cfg.config_path.clone(),
            tree,
            drain_task,
        });
        Ok((cfg.port, base_url))
    }

    async fn stop_widget_handle(widget: &AsyncMutex<Option<WidgetProcessHandle>>) -> bool {
        let mut guard = widget.lock().await;
        let Some(mut h) = guard.take() else {
            return false;
        };
        h.tree.kill(&mut h.child, true).await;
        h.drain_task.abort();
        drop(h);
        true
    }

    fn cancel_widget_start(&self) {
        self.widget_generation.fetch_add(1, Ordering::AcqRel);
        self.widget_stop.notify_waiters();
    }

    pub async fn stop_widget_server(&self) -> bool {
        self.cancel_widget_start();
        let stopped = Self::stop_widget_handle(&self.widget).await;
        if stopped {
            self.set_last_message("已停止 iPhone 小组件只读网关");
        }
        stopped
    }

    pub fn stop_widget_server_blocking(&self) {
        self.exiting.store(true, Ordering::Release);
        self.cancel_widget_start();
        if tokio::runtime::Handle::try_current().is_ok() {
            let widget = Arc::clone(&self.widget);
            let stopped = std::thread::spawn(move || {
                if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    rt.block_on(Self::stop_widget_handle(&widget))
                } else {
                    false
                }
            })
            .join()
            .unwrap_or(false);
            if stopped {
                self.set_last_message("已停止 iPhone 小组件只读网关");
            }
            return;
        }

        // Tauri's RunEvent::Exit runs on the main UI thread where tokio::runtime::Handle::try_current()
        // is Err; execute cleanup via Tauri's async runtime (which spawns/uses a multi-thread Tokio runtime).
        let _ = tauri::async_runtime::block_on(self.stop_widget_server());
    }
}

fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".write-probe-{}.tmp", Uuid::new_v4().simple()));
    match OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn contains_sidecar_hub(dir: &Path) -> bool {
    let hub = dir.join("src").join("hub.mjs");
    std::fs::symlink_metadata(&hub)
        .map(|m| !m.file_type().is_symlink() && m.is_file())
        .unwrap_or(false)
}

pub fn strip_windows_verbatim(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

pub fn resolve_sidecar_dir(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for env_key in ["INCHWISE_SIDECAR_DIR", "CUTLOOM_SIDECAR_DIR"] {
        if let Ok(raw) = std::env::var(env_key) {
            let clean = raw.trim();
            if !clean.is_empty() {
                candidates.push(PathBuf::from(clean));
            }
        }
    }

    if let Some(res) = resource_dir {
        candidates.push(res.join("sidecar"));
        candidates.push(res.join("_up_").join("sidecar"));
    }

    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        for _ in 0..6 {
            if let Some(dir) = cur {
                candidates.push(dir.join("sidecar"));
                candidates.push(dir.join("Resources").join("sidecar"));
                cur = dir.parent();
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        let mut cur = Some(cwd.as_path());
        for _ in 0..5 {
            if let Some(dir) = cur {
                candidates.push(dir.join("sidecar"));
                cur = dir.parent();
            }
        }
    }

    for cand in candidates {
        if contains_sidecar_hub(&cand) {
            let resolved = std::fs::canonicalize(&cand).unwrap_or(cand);
            return Ok(strip_windows_verbatim(&resolved));
        }
    }

    Err(
        "未找到 sidecar/src/hub.mjs 目录（可通过环境变量 INCHWISE_SIDECAR_DIR 指定）。"
            .to_string(),
    )
}

pub fn locate_node(override_path: Option<&Path>) -> NodeLocateOutcome {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(env_node) = std::env::var("INCHWISE_NODE_BIN") {
        let trimmed = env_node.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Some(over) = override_path {
        candidates.push(over.to_path_buf());
    }
    candidates.extend(discover_node_candidates());

    let mut seen = HashSet::new();
    let mut best_outdated: Option<(PathBuf, String, (u64, u64, u64))> = None;

    for cand in candidates {
        if !cand.is_file() {
            continue;
        }
        let canon = std::fs::canonicalize(&cand).unwrap_or_else(|_| cand.clone());
        if !seen.insert(canon) {
            continue;
        }
        if let Some(out) = evaluate_node_candidate(&cand) {
            match out {
                NodeLocateOutcome::Found { .. } => return out,
                NodeLocateOutcome::TooOld { path, version } => {
                    if let Some(ver) = parse_semver_tuple(&version) {
                        if best_outdated
                            .as_ref()
                            .is_none_or(|(_, _, prev)| ver > *prev)
                        {
                            best_outdated = Some((path, version, ver));
                        }
                    }
                }
                NodeLocateOutcome::Missing => {}
            }
        }
    }

    #[cfg(unix)]
    if best_outdated.is_none() && std::env::var_os("INCHWISE_NODE_BIN").is_none() {
        if let Some(shell_node) = probe_unix_login_shell_node() {
            if shell_node.is_file() {
                if let Some(out) = evaluate_node_candidate(&shell_node) {
                    match out {
                        NodeLocateOutcome::Found { .. } => return out,
                        NodeLocateOutcome::TooOld { path, version } => {
                            if let Some(ver) = parse_semver_tuple(&version) {
                                best_outdated = Some((path, version, ver));
                            }
                        }
                        NodeLocateOutcome::Missing => {}
                    }
                }
            }
        }
    }

    if let Some((path, version, _)) = best_outdated {
        NodeLocateOutcome::TooOld { path, version }
    } else {
        NodeLocateOutcome::Missing
    }
}

fn evaluate_node_candidate(cand: &Path) -> Option<NodeLocateOutcome> {
    let raw = run_cli_with_timeout(cand, &["--version"], Duration::from_secs(3))?;
    let first = raw
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();
    let ver = parse_semver_tuple(&first)?;
    if is_node_version_supported(ver.0, ver.1) {
        Some(NodeLocateOutcome::Found {
            path: cand.to_path_buf(),
            version: first,
        })
    } else {
        Some(NodeLocateOutcome::TooOld {
            path: cand.to_path_buf(),
            version: first,
        })
    }
}

#[cfg(unix)]
fn probe_unix_login_shell_node() -> Option<PathBuf> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "/bin/zsh".to_string());
    let out = run_cli_with_timeout(Path::new(&shell), &["-ilc", "command -v node"], Duration::from_secs(4))?;
    let line = out
        .lines()
        .map(str::trim)
        .rfind(|l| l.starts_with('/') && l.ends_with("node"))?;
    Some(PathBuf::from(line))
}

#[cfg(not(windows))]
pub fn probe_browser_ready() -> (bool, Option<String>) {
    match crate::commands::environment::discover_browser_install() {
        Some((name, _path, _ver)) => (true, Some(name)),
        None => (false, None),
    }
}

#[cfg(windows)]
pub(crate) fn windows_browser_probe_paths(app_paths: &AppPaths, resource_dir: Option<&Path>) -> (PathBuf, PathBuf) {
    let dir = resolve_sidecar_dir(resource_dir).unwrap_or_else(|_| app_paths.root_dir.join("sidecar"));
    let config = SidecarPaths::resolve(app_paths, &dir).config_path;
    (config, dir)
}

fn generate_widget_token() -> String {
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    let mut out = String::with_capacity(64);
    for byte in a.as_bytes().iter().chain(b.as_bytes().iter()) {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub fn is_weak_widget_token(token: &str) -> bool {
    token.len() < 24 || token == "REPLACE_WITH_LONG_RANDOM_READONLY_TOKEN"
}

pub fn mask_token(token: &str) -> String {
    if token.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len());
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}...{tail}")
}

pub fn redact_token(text: &str, token: &str) -> String {
    if token.is_empty() || !text.contains(token) {
        return text.to_string();
    }
    text.replace(token, &mask_token(token))
}

pub fn resolve_inchwise_bin_for_sidecar() -> PathBuf {
    if let Ok(env_bin) = std::env::var("INCHWISE_BIN") {
        let trimmed = env_bin.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("inchwise-desktop"))
}

pub fn ensure_sidecar_config(
    paths: &SidecarPaths,
    sidecar_dir: &Path,
    inchwise_bin: &Path,
) -> Result<EnsureConfigOutcome, String> {
    let source = if paths.config_path.is_file() {
        Some(paths.config_path.clone())
    } else {
        let example = sidecar_dir.join("config.example.json");
        example.is_file().then_some(example)
    };

    let mut obj: Map<String, Value> = match source {
        Some(path) => {
            let raw = std::fs::read_to_string(&path)
                .map_err(|e| format!("读取 Sidecar 配置失败（{}）：{e}", path.display()))?;
            let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
            serde_json::from_str::<Value>(clean)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default()
        }
        None => Map::new(),
    };

    let mut modified = !paths.config_path.is_file();

    // Ensure web object & strong token
    let mut web = obj
        .get("web")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let cur_token = web
        .get("widgetToken")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let widget_token = if is_weak_widget_token(&cur_token) {
        let tok = generate_widget_token();
        web.insert("widgetToken".into(), Value::String(tok.clone()));
        modified = true;
        tok
    } else {
        cur_token
    };
    let port = web
        .get("port")
        .and_then(|v| v.as_u64())
        .and_then(|p| u16::try_from(p).ok())
        .filter(|&p| p > 0)
        .unwrap_or(8787);
    if !web.contains_key("port") {
        web.insert("port".into(), json!(port));
        modified = true;
    }
    if !web.contains_key("host") {
        web.insert("host".into(), Value::String("0.0.0.0".into()));
        modified = true;
    }
    obj.insert("web".into(), Value::Object(web));

    // Sync inchwiseBin
    let exe_str = inchwise_bin.to_string_lossy().into_owned();
    if obj.get("inchwiseBin").and_then(|v| v.as_str()) != Some(exe_str.as_str())
        || obj.contains_key("cutloomBin")
    {
        obj.insert("inchwiseBin".into(), Value::String(exe_str));
        obj.remove("cutloomBin");
        modified = true;
    }
    if let Some(old_root) = obj.remove("cutloomRoot") {
        if obj
            .get("inchwiseRoot")
            .and_then(|v| v.as_str())
            .is_none_or(str::is_empty)
        {
            obj.insert("inchwiseRoot".into(), old_root);
        }
        modified = true;
    }

    // Strict isolation: under --root, rewrite inchwiseRoot & profile userDataDirs inside root_dir
    if paths.is_isolated_root {
        let root_str = paths.inchwise_root.to_string_lossy().into_owned();
        if obj.get("inchwiseRoot").and_then(|v| v.as_str()) != Some(root_str.as_str()) {
            obj.insert("inchwiseRoot".into(), Value::String(root_str));
            modified = true;
        }
        let mut profiles_map = obj
            .get("profiles")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let used_keys: HashSet<String> = profiles_map
            .values()
            .filter_map(|v| v.get("key").and_then(|k| k.as_str()).map(ToString::to_string))
            .collect();
        let mut assigned = used_keys;
        for (brand, entry_val) in profiles_map.iter_mut() {
            let mut entry = entry_val.as_object().cloned().unwrap_or_default();
            let key = entry
                .get("key")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    let k = brand_profile_key(brand, &assigned);
                    assigned.insert(k.clone());
                    k
                });
            if entry.get("key").and_then(|v| v.as_str()) != Some(key.as_str()) {
                entry.insert("key".into(), Value::String(key.clone()));
                modified = true;
            }
            let desired = paths.profiles_dir.join(&key);
            let cur_dir = entry
                .get("userDataDir")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let needs_rewrite = cur_dir.is_empty()
                || cur_dir.starts_with('~')
                || !Path::new(cur_dir).starts_with(&paths.inchwise_root);
            if needs_rewrite {
                entry.insert(
                    "userDataDir".into(),
                    Value::String(desired.to_string_lossy().into_owned()),
                );
                modified = true;
            }
            *entry_val = Value::Object(entry);
        }
        obj.insert("profiles".into(), Value::Object(profiles_map));
    }

    if modified {
        write_config_atomic_0600(&paths.config_path, &Value::Object(obj.clone()))?;
    } else {
        let _ = crate::state::persistence::set_file_0600(&paths.config_path);
    }

    let profiles = obj
        .get("profiles")
        .and_then(|v| v.as_object())
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();

    Ok(EnsureConfigOutcome {
        config_path: paths.config_path.clone(),
        port,
        widget_token,
        profiles,
    })
}

pub fn brand_profile_key(brand: &str, used_keys: &HashSet<String>) -> String {
    let trimmed = brand.trim();
    if trimmed == "墨点实验室" && !used_keys.contains("modian") {
        return "modian".to_string();
    }
    if (trimmed == "莫扬" || trimmed == "莫扬Moyang") && !used_keys.contains("moyang") {
        return "moyang".to_string();
    }

    let mut slug = String::new();
    let mut last_hyphen = false;
    for ch in trimmed.to_lowercase().chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            slug.push(ch);
            last_hyphen = false;
        } else if !last_hyphen && !slug.is_empty() {
            slug.push('-');
            last_hyphen = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }

    let digest = Sha256::digest(if trimmed.is_empty() { "brand" } else { trimmed }.as_bytes());
    let mut hash8 = String::with_capacity(8);
    for b in &digest[..4] {
        use std::fmt::Write as _;
        let _ = write!(hash8, "{b:02x}");
    }

    let pure_ascii = !trimmed.is_empty()
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-'));

    let base = if pure_ascii && !slug.is_empty() && slug.len() <= 40 {
        slug
    } else if !slug.is_empty() {
        let mut prefix: String = slug.chars().take(31).collect();
        while prefix.ends_with('-') {
            prefix.pop();
        }
        format!("{prefix}-{hash8}")
    } else {
        format!("brand-{hash8}")
    };

    if !used_keys.contains(&base) {
        return base;
    }
    for idx in 2..1000 {
        let suffix = format!("-{idx}");
        let max_prefix = 40usize.saturating_sub(suffix.len());
        let mut prefix: String = base.chars().take(max_prefix).collect();
        while prefix.ends_with('-') {
            prefix.pop();
        }
        let candidate = format!("{prefix}{suffix}");
        if !used_keys.contains(&candidate) {
            return candidate;
        }
    }
    format!("brand-{hash8}")
}

fn is_tcp_port_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub fn allocate_free_chrome_port(used_ports: &HashSet<u16>, start_at: u16) -> u16 {
    let mut port = start_at.max(9335);
    while port < u16::MAX {
        if port != 9333 && port != 9334 && !used_ports.contains(&port) && is_tcp_port_free(port) {
            return port;
        }
        port += 1;
    }
    start_at.max(9335)
}

pub fn ensure_brand_profile(
    paths: &SidecarPaths,
    sidecar_dir: &Path,
    inchwise_bin: &Path,
    brand: &str,
) -> Result<String, String> {
    let clean_brand = brand.trim();
    if clean_brand.is_empty() {
        return Err("品牌名不能为空".to_string());
    }
    ensure_sidecar_config(paths, sidecar_dir, inchwise_bin)?;
    let raw = std::fs::read_to_string(&paths.config_path)
        .map_err(|e| format!("读取 Sidecar 配置失败：{e}"))?;
    let mut obj = serde_json::from_str::<Map<String, Value>>(&raw).unwrap_or_default();
    let mut profiles = obj
        .get("profiles")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    if let Some(existing) = exact_profile_name(clean_brand, &profiles) {
        return Ok(existing);
    }

    let used_keys: HashSet<String> = profiles
        .values()
        .filter_map(|v| v.get("key").and_then(|k| k.as_str()).map(ToString::to_string))
        .collect();
    let used_ports: HashSet<u16> = profiles
        .values()
        .filter_map(|v| v.get("chromePort").and_then(|p| p.as_u64()))
        .filter_map(|p| u16::try_from(p).ok())
        .collect();

    let key = brand_profile_key(clean_brand, &used_keys);
    let port = allocate_free_chrome_port(&used_ports, 9335);
    let user_data_dir = if paths.is_isolated_root || cfg!(target_os = "windows") {
        paths.profiles_dir.join(&key).to_string_lossy().into_owned()
    } else {
        format!("~/Library/Application Support/Inchwise/sidecar/profiles/{key}")
    };

    profiles.insert(
        clean_brand.to_string(),
        json!({
            "key": key,
            "chromePort": port,
            "userDataDir": user_data_dir,
            "xHandle": "",
        }),
    );
    obj.insert("profiles".into(), Value::Object(profiles));
    write_config_atomic_0600(&paths.config_path, &Value::Object(obj))?;
    Ok(clean_brand.to_string())
}

fn exact_profile_name(brand: &str, profiles: &Map<String, Value>) -> Option<String> {
    let trimmed = brand.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut keys: Vec<String> = profiles.keys().cloned().collect();
    keys.sort();
    if let Some(hit) = keys.iter().find(|k| k.trim() == trimmed) {
        return Some(hit.clone());
    }
    let folded = trimmed.to_lowercase();
    if let Some(hit) = keys.iter().find(|k| k.trim().to_lowercase() == folded) {
        return Some(hit.clone());
    }
    if let Some(hit) = keys.iter().find(|k| {
        profiles
            .get(*k)
            .and_then(|v| v.get("key"))
            .and_then(|v| v.as_str())
            .is_some_and(|pk| pk.trim().to_lowercase() == folded)
    }) {
        return Some(hit.clone());
    }
    if trimmed == "莫扬" || trimmed == "莫扬Moyang" {
        if let Some(hit) = keys.iter().find(|k| {
            let kf = k.trim().to_lowercase();
            let pk = profiles
                .get(*k)
                .and_then(|v| v.get("key"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_lowercase());
            kf == "莫扬" || kf == "莫扬moyang" || pk.as_deref() == Some("moyang")
        }) {
            return Some(hit.clone());
        }
    }
    None
}

fn write_config_atomic_0600(path: &Path, val: &Value) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("无效配置路径：{}", path.display()))?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("创建 Sidecar 配置目录失败（{}）：{e}", parent.display()))?;
    let mut bytes = serde_json::to_vec_pretty(val)
        .map_err(|e| format!("序列化 Sidecar 配置失败：{e}"))?;
    bytes.push(b'\n');
    crate::state::persistence::atomic_write_bytes(path, ".config-", &bytes)
        .map_err(|e| format!("保存 Sidecar 配置失败：{e}"))
}

pub fn is_secret_env_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    upper.starts_with("TIKHUB_")
        || upper.starts_with("MONID_")
        || upper.starts_with("DEEPSEEK_")
        || upper.starts_with("OPENAI_")
        || upper.starts_with("MEDIA_WORKBENCH_LLM_")
        || upper.starts_with("CUTLOOM_")
        || upper.starts_with("FEISHU_WEBHOOK")
        || upper.ends_with("_API_KEY")
        || upper.ends_with("_SECRET")
        || upper.ends_with("_TOKEN")
}

pub fn build_child_env_from_iter<I>(
    vars: I,
    node_bin: &Path,
    paths: &SidecarPaths,
    inchwise_bin: &Path,
) -> Vec<(OsString, OsString)>
where
    I: IntoIterator<Item = (OsString, OsString)>,
{
    let mut filtered: BTreeMap<OsString, OsString> = BTreeMap::new();
    let mut existing_path: Option<OsString> = None;

    for (k, v) in vars {
        let key_str = k.to_string_lossy();
        if is_secret_env_key(&key_str) {
            continue;
        }
        if key_str.eq_ignore_ascii_case("PATH") {
            existing_path = Some(v);
            continue;
        }
        filtered.insert(k, v);
    }

    let mut path_entries: Vec<PathBuf> = Vec::new();
    if let Some(node_dir) = node_bin.parent().filter(|p| !p.as_os_str().is_empty()) {
        path_entries.push(node_dir.to_path_buf());
    }
    #[cfg(target_os = "macos")]
    {
        path_entries.push(PathBuf::from("/opt/homebrew/bin"));
        path_entries.push(PathBuf::from("/usr/local/bin"));
    }
    if let Some(ref base_path) = existing_path {
        path_entries.extend(std::env::split_paths(base_path));
    }
    if let Ok(joined) = std::env::join_paths(path_entries) {
        filtered.insert(OsString::from("PATH"), joined);
    } else if let Some(base_path) = existing_path {
        filtered.insert(OsString::from("PATH"), base_path);
    }

    filtered.insert(
        OsString::from("SIDECAR_CONFIG"),
        paths.config_path.as_os_str().to_os_string(),
    );
    filtered.insert(
        OsString::from("SIDECAR_DB"),
        paths.db_path.as_os_str().to_os_string(),
    );
    filtered.insert(
        OsString::from("INCHWISE_ROOT"),
        paths.inchwise_root.as_os_str().to_os_string(),
    );
    filtered.insert(
        OsString::from("INCHWISE_SUPPORT"),
        paths.support_root.as_os_str().to_os_string(),
    );
    filtered.insert(
        OsString::from("INCHWISE_BIN"),
        inchwise_bin.as_os_str().to_os_string(),
    );

    filtered.into_iter().collect()
}

pub fn build_child_env(
    node_bin: &Path,
    paths: &SidecarPaths,
    inchwise_bin: &Path,
) -> Vec<(OsString, OsString)> {
    build_child_env_from_iter(std::env::vars_os(), node_bin, paths, inchwise_bin)
}

fn is_noisy_node_warning(line: &str) -> bool {
    line.contains("ExperimentalWarning: SQLite") || line.contains("node --trace-warnings")
}

/// [FORK-FIX]: Only `login` needs a browser that outlives Node; every other hub command
/// must stay inside a Job that is terminated as one tree.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum WindowsJobPolicy {
    ChildOnly,
    TerminateTreeOnTimeout,
}

#[cfg(any(windows, test))]
impl WindowsJobPolicy {
    fn for_hub(command: Option<&str>) -> Self {
        if command == Some("login") {
            Self::ChildOnly
        } else {
            Self::TerminateTreeOnTimeout
        }
    }
}

#[cfg(any(windows, test))]
fn hub_command_is_interactive_login(args: &[String]) -> bool {
    WindowsJobPolicy::for_hub(args.first().map(String::as_str)) == WindowsJobPolicy::ChildOnly
}

pub async fn run_hub_command(
    node_bin: &Path,
    sidecar_dir: &Path,
    paths: &SidecarPaths,
    inchwise_bin: &Path,
    args: &[String],
    timeout: Duration,
    widget_token: &str,
) -> Result<SidecarExecOutput, String> {
    let hub_script = sidecar_dir.join("src").join("hub.mjs");
    if !hub_script.is_file() {
        return Err(format!("缺少 Sidecar 主脚本：{}", hub_script.display()));
    }

    let env_pairs = build_child_env(node_bin, paths, inchwise_bin);
    let mut cmd = Command::new(node_bin);
    cmd.current_dir(sidecar_dir)
        .arg(&hub_script)
        .args(args)
        .env_clear()
        .envs(env_pairs)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    // [FORK-FIX]: Only interactive login lets the browser leave Node's Windows Job.
    #[cfg(windows)]
    let is_login = hub_command_is_interactive_login(args);
    #[cfg(windows)]
    let spawn = if is_login {
        process_tree::spawn_interactive
    } else {
        process_tree::spawn
    };
    #[cfg(not(windows))]
    let spawn = process_tree::spawn;
    let (mut child, mut tree) = spawn(&mut cmd)
        .map_err(|e| format!("启动浏览器助手失败：{e}"))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut s) = stdout_pipe {
            let _ = s.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut s) = stderr_pipe {
            let _ = s.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let sleep_fut = tokio::time::sleep(timeout);
    tokio::pin!(sleep_fut);

    let mut timed_out = false;
    let exit_code: i32;

    tokio::select! {
        _ = &mut sleep_fut => {
            timed_out = true;
            tree.kill(&mut child, true).await;
            exit_code = 124;
        }
        wait_res = child.wait() => {
            let status = wait_res.map_err(|e| format!("等待浏览器助手退出失败：{e}"))?;
            exit_code = status.code().unwrap_or(1);
        }
    }

    tree.finish();
    // [FORK-FIX]: Bound pipe draining for login in case an external child inherits a writer.
    #[cfg(windows)]
    let mut stdout_task = stdout_task;
    #[cfg(windows)]
    let mut stderr_task = stderr_task;
    #[cfg(windows)]
    let login_output = if is_login {
        let drains = async { tokio::join!(&mut stdout_task, &mut stderr_task) };
        match tokio::time::timeout(Duration::from_secs(1), drains).await {
            Ok((out, err)) => Some((out.unwrap_or_default(), err.unwrap_or_default())),
            Err(_) => {
                stdout_task.abort();
                stderr_task.abort();
                if !timed_out {
                    return Err("浏览器助手退出后未关闭输出流".into());
                }
                Some((String::new(), String::new()))
            }
        }
    } else {
        None
    };
    #[cfg(not(windows))]
    let login_output: Option<(String, String)> = None;
    let (raw_out, raw_err) = match login_output {
        Some(output) => output,
        None => (stdout_task.await.unwrap_or_default(), stderr_task.await.unwrap_or_default()),
    };

    let clean_out = redact_token(raw_out.trim(), widget_token);
    let clean_err_lines: Vec<String> = raw_err
        .lines()
        .filter(|l| !is_noisy_node_warning(l))
        .map(|l| redact_token(l, widget_token))
        .collect();
    let mut clean_err = clean_err_lines.join("\n").trim().to_string();
    if timed_out {
        clean_err = "浏览器助手运行超时，已停止".to_string();
    }

    Ok(SidecarExecOutput {
        ok: !timed_out && exit_code == 0,
        exit_code,
        stdout: clean_out,
        stderr: clean_err,
        timed_out,
    })
}

fn platform_display_name(slug: &str) -> &str {
    match slug {
        "bilibili" => "B站",
        "xhs" => "小红书",
        "douyin" => "抖音",
        "channels" => "视频号",
        "youtube" => "YouTube",
        "x" => "X",
        "instagram" => "Instagram",
        "tiktok" => "TikTok",
        other => other,
    }
}

pub fn parse_collect_report(output: &str) -> Option<CollectReportSummary> {
    let start = output.find('{')?;
    let val: Value = serde_json::from_str(&output[start..]).ok()?;
    let by_brand = val.as_object()?;

    let mut updated = 0usize;
    let mut waiting = 0usize;
    let mut kept = 0usize;
    let mut problems: Vec<String> = Vec::new();

    let mut keys: Vec<&String> = by_brand.keys().collect();
    keys.sort();

    for key in keys {
        let Some(result) = by_brand.get(key).and_then(|v| v.as_object()) else {
            continue;
        };
        let brand = result
            .get("accountBrand")
            .or_else(|| result.get("brand"))
            .and_then(|v| v.as_str())
            .unwrap_or(key.as_str());
        if let Some(error) = result.get("error").and_then(|v| v.as_str()) {
            problems.push(format!("{brand}：{error}"));
            continue;
        }
        if result.get("noAccounts").and_then(|v| v.as_bool()) == Some(true) {
            problems.push(format!("{brand}：积微里还没有这个品牌的平台账号，没有打开浏览器"));
            continue;
        }
        if let Some(skipped) = result.get("skipped").and_then(|v| v.as_str()) {
            // The sidecar explains the skip in its own words when it can (`note`); fall back to the code.
            let note = result
                .get("note")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            match (skipped, note) {
                (_, Some(text)) => problems.push(text.to_string()),
                ("login_window", None) => problems.push(format!("{brand}：正在登录，这次没有采集")),
                _ => problems.push(format!("{brand}：{skipped}")),
            }
            continue;
        }
        let Some(followers) = result.get("followers").and_then(|v| v.as_object()) else {
            continue;
        };
        let mut slugs: Vec<&String> = followers.keys().collect();
        slugs.sort();
        for slug in slugs {
            let name = platform_display_name(slug);
            let Some(item) = followers.get(slug).and_then(|v| v.as_object()) else {
                continue;
            };
            if let Some(days) = item.get("queued").and_then(|v| v.as_array()) {
                for d in days {
                    match d.get("status").and_then(|v| v.as_str()).unwrap_or("pending") {
                        "active" => updated += 1,
                        "pending" => waiting += 1,
                        "kept" => kept += 1,
                        _ => {}
                    }
                }
                if days.is_empty() {
                    problems.push(format!("{brand} · {name}：读到了，但没有新的日期"));
                }
                if let Some(hist_err) = item.get("historyError").and_then(|v| v.as_str()) {
                    let prefix: String = hist_err.chars().take(60).collect();
                    problems.push(format!(
                        "{brand} · {name}：今天的数读到了，历史曲线没取到（{prefix}）"
                    ));
                }
            } else if let Some(reason) = item.get("skippedReason").and_then(|v| v.as_str()) {
                let text = if reason == "ambiguous_cutloom_account" {
                    "积微里同平台有多个账号，分不清是哪个，没有写入"
                } else {
                    "积微里没有对应的账号，没有写入"
                };
                problems.push(format!("{brand} · {name}：{text}"));
            } else if let Some(error) = item.get("error").and_then(|v| v.as_str()) {
                problems.push(format!("{brand} · {name}：没取到（{error}）"));
            } else {
                problems.push(format!("{brand} · {name}：没有读到粉丝数据"));
            }
        }
    }

    let mut lines = Vec::new();
    if updated > 0 {
        lines.push(format!(
            "采集完成：{updated} 天的粉丝数已更新，「今天」和曲线已同步。"
        ));
    }
    if waiting > 0 {
        lines.push(format!(
            "{waiting} 天和你手填的数不同，放进了待审，请在本页上方决定用哪个。"
        ));
    }
    if lines.is_empty() {
        lines.push(if kept > 0 {
            "采集完成，粉丝数和已有的一样，没有要改的。".to_string()
        } else {
            "采集完成，但没有读到新数据。".to_string()
        });
    }
    for p in problems.iter().take(8) {
        lines.push(p.clone());
    }
    if problems.len() > 8 {
        lines.push(format!("另有 {} 个平台没有写入", problems.len() - 8));
    }

    Some(CollectReportSummary {
        updated_days: updated,
        pending_days: waiting,
        kept_days: kept,
        problems,
        summary: lines.join("\n"),
    })
}

pub fn parse_comments_report(output: &str) -> Option<CommentsReportSummary> {
    let start = output.find('{')?;
    let val: Value = serde_json::from_str(&output[start..]).ok()?;
    let by_brand = val.as_object()?;

    let mut files = 0usize;
    let mut comments = 0usize;
    let mut truncated = 0usize;
    let mut problems: Vec<String> = Vec::new();

    let mut keys: Vec<&String> = by_brand.keys().collect();
    keys.sort();

    for key in keys {
        let Some(result) = by_brand.get(key).and_then(|v| v.as_object()) else {
            continue;
        };
        let brand = result
            .get("accountBrand")
            .and_then(|v| v.as_str())
            .unwrap_or(key.as_str());
        if result.get("noAccounts").and_then(|v| v.as_bool()) == Some(true) {
            problems.push(format!(
                "{brand}：积微里没有能拉评论的平台账号（B站、抖音、小红书、YouTube）"
            ));
            continue;
        }
        let Some(platforms) = result.get("platforms").and_then(|v| v.as_object()) else {
            continue;
        };
        let mut slugs: Vec<&String> = platforms.keys().collect();
        slugs.sort();
        for slug in slugs {
            let Some(item) = platforms.get(slug).and_then(|v| v.as_object()) else {
                continue;
            };
            files += item.get("files").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            comments += item.get("comments").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            truncated += item.get("truncated").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            let name = platform_display_name(slug);
            if let Some(errs) = item.get("errors").and_then(|v| v.as_array()) {
                for err in errs.iter().filter_map(|v| v.as_str()).take(3) {
                    problems.push(format!("{name} · {err}"));
                }
            }
        }
    }

    let mut lines = vec![if files == 0 {
        "没有拉到评论。".to_string()
    } else {
        format!("拉到 {files} 条作品的 {comments} 条评论（含楼中楼）。")
    }];
    if truncated > 0 {
        lines.push(format!("{truncated} 条作品评论太多，只拉了最新的一部分。"));
    }
    for p in problems.iter().take(6) {
        lines.push(p.clone());
    }

    Some(CommentsReportSummary {
        files,
        comments,
        truncated,
        errors: problems,
        summary: lines.join("\n"),
    })
}

pub fn local_lan_host() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip();
                if ip.is_ipv4() && !ip.is_loopback() {
                    return ip.to_string();
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mut buf = [0u8; 256];
        // SAFETY: `buf` is a stack-allocated fixed buffer with valid length passed to `gethostname`.
        let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast::<libc::c_char>(), buf.len()) };
        if rc == 0 {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            if let Ok(raw) = std::str::from_utf8(&buf[..end]) {
                let host = raw.trim();
                if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
                    return if host.ends_with(".local") {
                        host.to_string()
                    } else {
                        format!("{host}.local")
                    };
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

pub fn read_tunnel_url_from_db_dir(db_path: &Path) -> Option<String> {
    let tunnel_path = db_path.parent()?.join("tunnel.json");
    let raw = std::fs::read_to_string(tunnel_path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let url = val.get("url")?.as_str()?.trim();
    if url.starts_with("https://") || url.starts_with("http://") {
        Some(url.trim_end_matches('/').to_string())
    } else {
        None
    }
}

pub fn resolve_widget_base_url(
    port: u16,
    paths: Option<&SidecarPaths>,
    public_url: Option<&str>,
) -> String {
    if let Some(pub_url) = public_url.map(str::trim).filter(|s| !s.is_empty()) {
        return pub_url.trim_end_matches('/').to_string();
    }
    if let Some(tunnel_url) = paths.and_then(|p| read_tunnel_url_from_db_dir(&p.db_path)) {
        return tunnel_url;
    }
    format!("http://{}:{port}", local_lan_host())
}

pub fn build_install_url_with_base(base_url: &str, widget_token: &str) -> String {
    let encoded: String = widget_token
        .bytes()
        .flat_map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                vec![b as char]
            } else {
                format!("%{b:02X}").chars().collect()
            }
        })
        .collect();
    format!("{}/widget?t={encoded}", base_url.trim_end_matches('/'))
}

// [FORK-FIX]: Windows job handling lives in `crate::process_tree`, which owns each
// child before its first instruction; keep only the URL helper and the exit hook here.
pub fn build_install_url(port: u16, widget_token: &str) -> String {
    let host = local_lan_host();
    build_install_url_with_base(&format!("http://{host}:{port}"), widget_token)
}

/// Terminates any in-flight Windows tool process trees when the desktop app exits,
/// leaving user-launched `login` browsers intact (they break away from their Job).
pub fn terminate_active_hub_jobs_blocking() {
    #[cfg(windows)]
    crate::process_tree::terminate_all_jobs();
}

#[cfg(test)]
mod tests {
    use super::{parse_collect_report, strip_windows_verbatim, WindowsJobPolicy};
    use std::path::{Path, PathBuf};

    /// A collect run that stands down for a live 登录 window must reach the user in the sidecar's own words, not as
    /// a bare machine code like `login_window`.
    #[test]
    fn parse_collect_report_surfaces_the_login_window_note_verbatim() {
        let note = "「纸巾Paper」正在登录，这次没有采集，免得把登录页顶掉";
        let output = format!(
            r#"{{"纸巾Paper":{{"brand":"纸巾Paper","accountBrand":"纸巾Paper","platforms":["bilibili","youtube"],"skipped":"login_window","note":"{note}","followers":{{}}}}}}"#
        );
        let report = parse_collect_report(&output).expect("report parses");
        assert_eq!(report.problems, vec![note.to_string()]);

        // Without a note the code still reads as a sentence rather than leaking the raw token.
        let bare = r#"{"莫扬Moyang":{"brand":"莫扬Moyang","accountBrand":"莫扬Moyang","skipped":"login_window","followers":{}}}"#;
        let bare_report = parse_collect_report(bare).expect("report parses");
        assert_eq!(bare_report.problems, vec!["莫扬Moyang：正在登录，这次没有采集".to_string()]);
    }

    #[test]
    fn strip_windows_verbatim_strips_drive_and_unc_prefixes() {
        assert_eq!(
            strip_windows_verbatim(Path::new(r"\\?\D:\Project\inchwise\sidecar")),
            PathBuf::from(r"D:\Project\inchwise\sidecar")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"\\?\UNC\server\share\sidecar")),
            PathBuf::from(r"\\server\share\sidecar")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new("/opt/inchwise/sidecar")),
            PathBuf::from("/opt/inchwise/sidecar")
        );
    }

    #[test]
    fn windows_job_lifetime_matches_sidecar_command() {
        let login = WindowsJobPolicy::for_hub(Some("login"));
        assert_eq!(login, WindowsJobPolicy::ChildOnly);
        for command in ["doctor", "collect", "comments"] {
            let policy = WindowsJobPolicy::for_hub(Some(command));
            assert_eq!(policy, WindowsJobPolicy::TerminateTreeOnTimeout);
        }
    }

    #[test]
    fn prop_windows_job_policy_never_detaches_any_other_hub_command() {
        // Property (Bug 4 / v1.0.1): only `login` may detach, so every other hub.mjs
        // invocation keeps its browser and helpers inside one terminable Job.
        let mut seed: u64 = 0x51de_cafe_0004;
        let next_u64 = |s: &mut u64| {
            *s = s.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = *s;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^ (z >> 31)
        };
        let alphabet = b"abcdefghijklmnopqrstuvwxyz0123456789-_";
        assert_eq!(WindowsJobPolicy::for_hub(None), WindowsJobPolicy::TerminateTreeOnTimeout);
        assert_eq!(WindowsJobPolicy::for_hub(Some("login")), WindowsJobPolicy::ChildOnly);

        for _ in 0..500 {
            let len = (next_u64(&mut seed) % 16) as usize;
            let mut cmd = String::with_capacity(len);
            for _ in 0..len {
                cmd.push(alphabet[(next_u64(&mut seed) as usize) % alphabet.len()] as char);
            }
            let policy = WindowsJobPolicy::for_hub(Some(&cmd));
            if cmd == "login" {
                assert_eq!(policy, WindowsJobPolicy::ChildOnly);
            } else {
                assert_eq!(policy, WindowsJobPolicy::TerminateTreeOnTimeout);
            }
        }
    }
}

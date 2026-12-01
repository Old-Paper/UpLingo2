use crate::media::downloader::find_binary;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
#[cfg(not(windows))]
use std::time::Instant;
#[cfg(windows)]
use tauri::Manager;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolAvailability {
    Ready,
    Outdated,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolReportDto {
    pub id: String,
    pub name: String,
    pub status: ToolAvailability,
    pub path: Option<String>,
    pub version: Option<String>,
    pub requirement: Option<String>,
    pub hint: String,
    pub install_command: Option<String>,
    pub package_manager: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEnvironmentReportDto {
    pub platform: String,
    pub ready_count: usize,
    pub total_count: usize,
    pub tools: Vec<ToolReportDto>,
}

pub trait EnvironmentProbeHost: Send + Sync {
    fn find_binary_path(&self, name: &str) -> Option<PathBuf>;
    fn run_version_command(&self, executable: &Path, args: &[&str], timeout: Duration) -> Option<String>;
    fn find_node_candidates(&self) -> Vec<PathBuf>;
    fn find_browser(&self) -> Option<(String, PathBuf, Option<String>)>;
}

struct SystemProbeHost {
    #[cfg(windows)]
    sidecar: (PathBuf, PathBuf),
}

impl EnvironmentProbeHost for SystemProbeHost {
    fn find_binary_path(&self, name: &str) -> Option<PathBuf> {
        if let Some(p) = find_binary(name) {
            return Some(p);
        }
        #[cfg(windows)]
        {
            if name == "ffmpeg" {
                if let Ok(pf) = std::env::var("ProgramFiles") {
                    let p = PathBuf::from(pf).join("ffmpeg").join("bin").join("ffmpeg.exe");
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
            if name == "yt-dlp" {
                if let Ok(local) = std::env::var("LOCALAPPDATA") {
                    let packages = PathBuf::from(local).join("Microsoft").join("WinGet").join("Packages");
                    if let Ok(entries) = std::fs::read_dir(&packages) {
                        for entry in entries.flatten() {
                            let name_str = entry.file_name().to_string_lossy().to_ascii_lowercase();
                            if name_str.contains("yt-dlp") {
                                let candidate = entry.path().join("yt-dlp.exe");
                                if candidate.is_file() {
                                    return Some(candidate);
                                }
                            }
                        }
                    }
                }
            }
        }
        None
    }

    fn run_version_command(
        &self,
        executable: &Path,
        args: &[&str],
        timeout: Duration,
    ) -> Option<String> {
        run_cli_with_timeout(executable, args, timeout)
    }

    fn find_node_candidates(&self) -> Vec<PathBuf> {
        discover_node_candidates()
    }

    fn find_browser(&self) -> Option<(String, PathBuf, Option<String>)> {
        #[cfg(windows)]
        return discover_windows_browser(&self.sidecar.0, &self.sidecar.1);
        #[cfg(not(windows))]
        discover_browser_install()
    }
}

pub fn check_local_environment_with_host(host: &dyn EnvironmentProbeHost) -> LocalEnvironmentReportDto {
    let is_windows = cfg!(target_os = "windows");
    let pkg_mgr = if is_windows {
        Some("winget".to_string())
    } else if cfg!(target_os = "macos") {
        Some("brew".to_string())
    } else {
        None
    };

    let ytdlp = check_ytdlp(host, is_windows, pkg_mgr.as_deref());
    let ffmpeg = check_ffmpeg(host, is_windows, pkg_mgr.as_deref());
    let node = check_node(host, is_windows, pkg_mgr.as_deref());
    let browser = check_browser(host, is_windows, pkg_mgr.as_deref());

    let tools = vec![ytdlp, ffmpeg, node, browser];
    let ready_count = tools
        .iter()
        .filter(|t| t.status == ToolAvailability::Ready)
        .count();

    LocalEnvironmentReportDto {
        platform: std::env::consts::OS.to_string(),
        ready_count,
        total_count: tools.len(),
        tools,
    }
}

fn check_ytdlp(
    host: &dyn EnvironmentProbeHost,
    is_windows: bool,
    pkg_mgr: Option<&str>,
) -> ToolReportDto {
    let install_cmd = if is_windows {
        Some("winget install yt-dlp.yt-dlp".to_string())
    } else {
        Some("brew install yt-dlp".to_string())
    };
    let hint_missing = if is_windows {
        "用于无水印拉片下载，可执行 winget install yt-dlp.yt-dlp 安装".to_string()
    } else {
        "用于无水印拉片下载，可执行 brew install yt-dlp 安装".to_string()
    };

    if let Some(path) = host.find_binary_path("yt-dlp") {
        let version = host
            .run_version_command(&path, &["--version"], Duration::from_secs(2))
            .and_then(|out| {
                out.lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .map(ToString::to_string)
            });
        return ToolReportDto {
            id: "yt-dlp".into(),
            name: "yt-dlp".into(),
            status: ToolAvailability::Ready,
            path: Some(path.to_string_lossy().into_owned()),
            version,
            requirement: None,
            hint: "已就绪".into(),
            install_command: install_cmd,
            package_manager: pkg_mgr.map(ToString::to_string),
        };
    }

    ToolReportDto {
        id: "yt-dlp".into(),
        name: "yt-dlp".into(),
        status: ToolAvailability::Missing,
        path: None,
        version: None,
        requirement: None,
        hint: hint_missing,
        install_command: install_cmd,
        package_manager: pkg_mgr.map(ToString::to_string),
    }
}

fn check_ffmpeg(
    host: &dyn EnvironmentProbeHost,
    is_windows: bool,
    pkg_mgr: Option<&str>,
) -> ToolReportDto {
    let install_cmd = if is_windows {
        Some("winget install Gyan.FFmpeg".to_string())
    } else {
        Some("brew install ffmpeg".to_string())
    };
    let hint_missing = if is_windows {
        "用于口播提取与音视频合并，可执行 winget install Gyan.FFmpeg 安装".to_string()
    } else {
        "用于口播提取与音视频合并，可执行 brew install ffmpeg 安装".to_string()
    };

    if let Some(path) = host.find_binary_path("ffmpeg") {
        static FFMPEG_VER_RE: OnceLock<Regex> = OnceLock::new();
        let ver_re =
            FFMPEG_VER_RE.get_or_init(|| Regex::new(r"\d+(?:\.\d+)+").expect("valid ver regex"));
        let version = host
            .run_version_command(&path, &["-version"], Duration::from_secs(2))
            .and_then(|out| {
                let first_line = out.lines().next().unwrap_or("");
                ver_re.find(first_line).map(|m| m.as_str().to_string())
            });
        return ToolReportDto {
            id: "ffmpeg".into(),
            name: "FFmpeg".into(),
            status: ToolAvailability::Ready,
            path: Some(path.to_string_lossy().into_owned()),
            version,
            requirement: None,
            hint: "已就绪".into(),
            install_command: install_cmd,
            package_manager: pkg_mgr.map(ToString::to_string),
        };
    }

    ToolReportDto {
        id: "ffmpeg".into(),
        name: "FFmpeg".into(),
        status: ToolAvailability::Missing,
        path: None,
        version: None,
        requirement: None,
        hint: hint_missing,
        install_command: install_cmd,
        package_manager: pkg_mgr.map(ToString::to_string),
    }
}

pub fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    static VER_RE: OnceLock<Regex> = OnceLock::new();
    let re = VER_RE.get_or_init(|| Regex::new(r"(\d+)\.(\d+)(?:\.(\d+))?").expect("valid semver"));
    let cap = re.captures(raw.trim())?;
    let major = cap.get(1)?.as_str().parse::<u64>().ok()?;
    let minor = cap.get(2)?.as_str().parse::<u64>().ok()?;
    let patch = cap
        .get(3)
        .and_then(|m| m.as_str().parse::<u64>().ok())
        .unwrap_or(0);
    Some((major, minor, patch))
}

pub fn is_node_version_supported(major: u64, minor: u64) -> bool {
    major > 22 || (major == 22 && minor >= 5)
}

fn check_node(
    host: &dyn EnvironmentProbeHost,
    is_windows: bool,
    pkg_mgr: Option<&str>,
) -> ToolReportDto {
    let install_cmd = if is_windows {
        Some("winget install OpenJS.NodeJS.LTS".to_string())
    } else {
        Some("brew install node".to_string())
    };
    let upgrade_cmd = if is_windows {
        Some("winget upgrade OpenJS.NodeJS.LTS".to_string())
    } else {
        Some("brew upgrade node".to_string())
    };

    let mut seen_canon = HashSet::new();
    let mut best_outdated: Option<(PathBuf, String, (u64, u64, u64))> = None;

    for candidate in host.find_node_candidates() {
        let key = std::fs::canonicalize(&candidate).unwrap_or_else(|_| candidate.clone());
        if !seen_canon.insert(key) {
            continue;
        }
        let Some(raw_ver) =
            host.run_version_command(&candidate, &["--version"], Duration::from_secs(3))
        else {
            continue;
        };
        let first_line = raw_ver
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("")
            .to_string();
        let Some(ver) = parse_semver_tuple(&first_line) else {
            continue;
        };
        if is_node_version_supported(ver.0, ver.1) {
            return ToolReportDto {
                id: "node".into(),
                name: "Node.js".into(),
                status: ToolAvailability::Ready,
                path: Some(candidate.to_string_lossy().into_owned()),
                version: Some(first_line),
                requirement: Some(">= 22.5".into()),
                hint: "已就绪".into(),
                install_command: install_cmd,
                package_manager: pkg_mgr.map(ToString::to_string),
            };
        }
        let replace = best_outdated
            .as_ref()
            .is_none_or(|(_, _, prev)| ver > *prev);
        if replace {
            best_outdated = Some((candidate, first_line, ver));
        }
    }

    if let Some((path, version, _)) = best_outdated {
        let hint = if is_windows {
            "需要 Node.js ≥ 22.5，可执行 winget upgrade OpenJS.NodeJS.LTS 升级".to_string()
        } else {
            "需要 Node.js ≥ 22.5，可执行 brew upgrade node 升级".to_string()
        };
        return ToolReportDto {
            id: "node".into(),
            name: "Node.js".into(),
            status: ToolAvailability::Outdated,
            path: Some(path.to_string_lossy().into_owned()),
            version: Some(version),
            requirement: Some(">= 22.5".into()),
            hint,
            install_command: upgrade_cmd,
            package_manager: pkg_mgr.map(ToString::to_string),
        };
    }

    let hint_missing = if is_windows {
        "浏览器助手需要 Node.js ≥ 22.5，可执行 winget install OpenJS.NodeJS.LTS 安装".to_string()
    } else {
        "浏览器助手需要 Node.js ≥ 22.5，可执行 brew install node 安装".to_string()
    };

    ToolReportDto {
        id: "node".into(),
        name: "Node.js".into(),
        status: ToolAvailability::Missing,
        path: None,
        version: None,
        requirement: Some(">= 22.5".into()),
        hint: hint_missing,
        install_command: install_cmd,
        package_manager: pkg_mgr.map(ToString::to_string),
    }
}

fn check_browser(
    host: &dyn EnvironmentProbeHost,
    is_windows: bool,
    pkg_mgr: Option<&str>,
) -> ToolReportDto {
    let install_cmd = if is_windows {
        Some("winget install Google.Chrome".to_string())
    } else {
        Some("brew install --cask google-chrome".to_string())
    };

    if let Some((name, path, version)) = host.find_browser() {
        return ToolReportDto {
            id: "chrome".into(),
            name,
            status: ToolAvailability::Ready,
            path: Some(path.to_string_lossy().into_owned()),
            version,
            requirement: None,
            hint: "已就绪".into(),
            install_command: install_cmd,
            package_manager: pkg_mgr.map(ToString::to_string),
        };
    }

    let hint_missing = if is_windows {
        "请安装 Microsoft Edge 或 Google Chrome（可执行 winget install Google.Chrome）".to_string()
    } else {
        "请安装 Google Chrome 到 /Applications/Google Chrome.app（或 brew install --cask google-chrome）"
            .to_string()
    };

    ToolReportDto {
        id: "chrome".into(),
        name: if is_windows {
            "Chrome / Edge".into()
        } else {
            "Google Chrome".into()
        },
        status: ToolAvailability::Missing,
        path: None,
        version: None,
        requirement: None,
        hint: hint_missing,
        install_command: install_cmd,
        package_manager: pkg_mgr.map(ToString::to_string),
    }
}

pub(crate) fn run_cli_with_timeout(executable: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    let mut cmd = std::process::Command::new(executable);
    cmd.args(args).stdin(std::process::Stdio::null());

    #[cfg(windows)]
    let output = crate::process_tree::run_probe(cmd, timeout).ok()?;
    #[cfg(not(windows))]
    let output = {
        let mut child = cmd
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn().ok()?;
        let deadline = Instant::now() + timeout;
        loop {
            if child.try_wait().ok()?.is_some() {
                break child.wait_with_output().ok()?;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    };

    if !output.status.success() && output.stdout.is_empty() {
        return None;
    }
    let out = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !out.is_empty() {
        return Some(out);
    }
    let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
    (!err.is_empty()).then_some(err)
}

fn is_exec_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

pub(crate) fn discover_node_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(p) = find_binary("node") {
        candidates.push(p);
    }

    #[cfg(unix)]
    {
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            for rel in [
                "homebrew/bin/node",
                ".local/bin/node",
                ".volta/bin/node",
                ".asdf/shims/node",
                ".nodenv/shims/node",
                "n/bin/node",
                ".n/bin/node",
            ] {
                candidates.push(h.join(rel));
            }
            // Custom ~/.local/node* directories (e.g. ~/.local/node22/bin/node), newest first
            let local_dir = h.join(".local");
            if let Ok(entries) = std::fs::read_dir(&local_dir) {
                let mut dirs: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_dir()
                            && p.file_name()
                                .and_then(|n| n.to_str())
                                .is_some_and(|n| n.starts_with("node"))
                    })
                    .collect();
                dirs.sort();
                dirs.reverse();
                for d in dirs {
                    candidates.push(d.join("bin").join("node"));
                }
            }
            // mise & asdf direct installs (newest first)
            for tool_base in [
                h.join(".local/share/mise/installs/node"),
                h.join(".asdf/installs/nodejs"),
            ] {
                if let Ok(entries) = std::fs::read_dir(&tool_base) {
                    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                    dirs.sort();
                    dirs.reverse();
                    for d in dirs {
                        candidates.push(d.join("bin").join("node"));
                    }
                }
            }
            // nvm versions (newest first)
            let nvm_dir = h.join(".nvm").join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
                let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                dirs.sort();
                dirs.reverse();
                for d in dirs {
                    candidates.push(d.join("bin").join("node"));
                }
            }
            // fnm versions
            for fnm_base in [
                h.join("Library/Application Support/fnm/node-versions"),
                h.join(".fnm/node-versions"),
                h.join(".local/share/fnm/node-versions"),
            ] {
                if let Ok(entries) = std::fs::read_dir(&fnm_base) {
                    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                    dirs.sort();
                    dirs.reverse();
                    for d in dirs {
                        candidates.push(d.join("installation").join("bin").join("node"));
                    }
                }
            }
        }
        for abs in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/opt/local/bin/node",
            "/usr/bin/node",
        ] {
            candidates.push(PathBuf::from(abs));
        }
    }

    #[cfg(windows)]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Ok(dir) = std::env::var(var) {
                candidates.push(PathBuf::from(dir).join("nodejs").join("node.exe"));
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let l = PathBuf::from(&local);
            candidates.push(l.join("Programs").join("nodejs").join("node.exe"));
            let fnm_ms = l.join("fnm_multishells");
            if let Ok(entries) = std::fs::read_dir(&fnm_ms) {
                for e in entries.flatten() {
                    candidates.push(e.path().join("node.exe"));
                }
            }
        }
        if let Ok(nvm_sym) = std::env::var("NVM_SYMLINK") {
            candidates.push(PathBuf::from(nvm_sym).join("node.exe"));
        }
        if let Ok(nvm_home) = std::env::var("NVM_HOME") {
            if let Ok(entries) = std::fs::read_dir(nvm_home) {
                let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                dirs.sort();
                dirs.reverse();
                for d in dirs {
                    candidates.push(d.join("node.exe"));
                }
            }
        }
        if let Ok(up) = std::env::var("USERPROFILE") {
            candidates.push(PathBuf::from(&up).join(".volta").join("bin").join("node.exe"));
            candidates.push(
                PathBuf::from(&up)
                    .join("scoop")
                    .join("apps")
                    .join("nodejs")
                    .join("current")
                    .join("node.exe"),
            );
        }
    }

    candidates.into_iter().filter(|p| is_exec_file(p)).collect()
}

#[cfg(not(windows))]
fn read_sidecar_chrome_bin() -> Option<PathBuf> {
    let mut config_dirs = Vec::new();
    for env_key in ["INCHWISE_SIDECAR_DIR", "CUTLOOM_SIDECAR_DIR"] {
        if let Ok(dir) = std::env::var(env_key) {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                config_dirs.push(PathBuf::from(trimmed));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut cur = Some(cwd.as_path());
        for _ in 0..5 {
            if let Some(d) = cur {
                config_dirs.push(d.join("sidecar"));
                cur = d.parent();
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(home) = std::env::var("HOME") {
        config_dirs.push(
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Inchwise")
                .join("sidecar"),
        );
    }


    for dir in config_dirs {
        let cfg_path = dir.join("config.json");
        if let Ok(bytes) = std::fs::read(&cfg_path) {
            if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                if let Some(bin) = val.get("chromeBin").and_then(|v| v.as_str()) {
                    let clean = bin.trim();
                    if !clean.is_empty() {
                        let p = PathBuf::from(clean);
                        if p.is_file() {
                            return Some(p);
                        }
                    }
                }
            }
        }
    }
    None
}

pub fn extract_macos_plist_version(plist_text: &str) -> Option<String> {
    for key in ["CFBundleShortVersionString", "CFBundleVersion"] {
        let needle = format!("<key>{key}</key>");
        if let Some(pos) = plist_text.find(&needle) {
            let rest = &plist_text[pos + needle.len()..];
            if let Some(start) = rest.find("<string>") {
                let after = &rest[start + "<string>".len()..];
                if let Some(end) = after.find("</string>") {
                    let ver = after[..end].trim();
                    if !ver.is_empty() {
                        return Some(ver.to_string());
                    }
                }
            }
        }
    }
    None
}

fn parse_quad_version(name: &str) -> Option<(u64, u64, u64, u64)> {
    let mut parts = name.split('.');
    let a = parts.next()?.parse::<u64>().ok()?;
    let b = parts.next()?.parse::<u64>().ok()?;
    let c = parts.next()?.parse::<u64>().ok()?;
    let d = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((a, b, c, d))
}

pub fn extract_windows_browser_dir_version(exe_path: &Path) -> Option<String> {
    let parent = exe_path.parent()?;
    static DIR_VER_RE: OnceLock<Regex> = OnceLock::new();
    let re = DIR_VER_RE.get_or_init(|| Regex::new(r"^\d+\.\d+\.\d+\.\d+$").expect("valid dir ver"));
    let entries = std::fs::read_dir(parent).ok()?;
    entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_str().map(ToString::to_string))
        .filter(|name| re.is_match(name))
        .filter_map(|name| parse_quad_version(&name).map(|tuple| (tuple, name)))
        .max_by_key(|(tuple, _)| *tuple)
        .map(|(_, name)| name)
}

#[cfg(not(windows))]
pub(crate) fn discover_browser_install() -> Option<(String, PathBuf, Option<String>)> {
    if let Some(custom) = read_sidecar_chrome_bin() {
        let ver = if cfg!(target_os = "macos") {
            custom
                .parent()
                .and_then(|p| p.parent())
                .map(|contents| contents.join("Info.plist"))
                .and_then(|plist| std::fs::read_to_string(plist).ok())
                .and_then(|txt| extract_macos_plist_version(&txt))
        } else {
            extract_windows_browser_dir_version(&custom)
        };
        let name = if custom
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.to_ascii_lowercase().contains("edge"))
        {
            "Microsoft Edge".to_string()
        } else {
            "Google Chrome".to_string()
        };
        return Some((name, custom, ver));
    }

    #[cfg(target_os = "macos")]
    {
        let chrome = PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
        if is_exec_file(&chrome) {
            let ver = std::fs::read_to_string("/Applications/Google Chrome.app/Contents/Info.plist")
                .ok()
                .and_then(|txt| extract_macos_plist_version(&txt));
            return Some(("Google Chrome".into(), chrome, ver));
        }
        let edge = PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
        if is_exec_file(&edge) {
            let ver =
                std::fs::read_to_string("/Applications/Microsoft Edge.app/Contents/Info.plist")
                    .ok()
                    .and_then(|txt| extract_macos_plist_version(&txt));
            return Some(("Microsoft Edge".into(), edge, ver));
        }
    }

    None
}

// [FORK-FIX]: match the Sidecar's configured browser and Windows Chrome/Edge priority.
#[cfg(windows)]
pub(crate) fn discover_windows_browser(
    config: &Path,
    sidecar_dir: &Path,
) -> Option<(String, PathBuf, Option<String>)> {
    let describe = |p: PathBuf| {
        let name = if p.file_name().is_some_and(|name| {
            name.to_string_lossy().to_ascii_lowercase().contains("edge")
        }) { "Microsoft Edge" } else { "Google Chrome" };
        let version = extract_windows_browser_dir_version(&p);
        (name.to_string(), p, version)
    };
    let resolve = |raw: &str| {
        if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
            if let Some(home) = std::env::var_os("USERPROFILE") {
                return PathBuf::from(home).join(rest);
            }
        }
        sidecar_dir.join(raw)
    };
    if let Some(path) = ["INCHWISE_CHROME_BIN", "CHROME_BIN"].into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|value| !value.trim().is_empty())
    {
        let path = resolve(&path);
        return path.is_file().then(|| describe(path));
    }
    let example_config = sidecar_dir.join("config.example.json");
    let fallback_config = sidecar_dir.join("config.json");
    if let Some(cfg) = [config, &fallback_config, &example_config].into_iter().find(|p| p.is_file()) {
        let text = std::fs::read_to_string(cfg).ok()?;
        let value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
        if let Some(bin) = value.get("chromeBin").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            let path = resolve(bin);
            if path.is_file() {
                return Some(describe(path));
            }
            let normalized = bin.replace('\\', "/").to_ascii_lowercase();
            if !normalized.starts_with("/applications/") && !normalized.contains(".app/contents/macos/") {
                return None;
            }
        }
    }
    for (components, keys) in [
        (["Google", "Chrome", "Application", "chrome.exe"], ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]),
        (["Microsoft", "Edge", "Application", "msedge.exe"], ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]),
    ] {
        let relative: PathBuf = components.into_iter().collect();
        for base in keys.into_iter().filter_map(std::env::var_os).filter(|path| !path.is_empty()) {
            let path = PathBuf::from(base).join(&relative);
            if path.is_file() {
                return Some(describe(path));
            }
        }
    }
    None
}

#[tauri::command]
pub async fn check_local_environment<R: tauri::Runtime>(
    _app: tauri::AppHandle<R>,
    _app_config: tauri::State<'_, crate::AppConfig>,
) -> Result<LocalEnvironmentReportDto, String> {
    #[cfg(windows)]
    let sidecar = crate::sidecar::windows_browser_probe_paths(
        &_app_config.paths,
        _app.path().resource_dir().ok().as_deref(),
    );
    tokio::task::spawn_blocking(move || {
        let host = SystemProbeHost {
            #[cfg(windows)]
            sidecar,
        };
        check_local_environment_with_host(&host)
    })
    .await
    .map_err(|e| format!("检查本地环境失败：{e}"))
}

use super::{GatewayError, GatewaySource};
use crate::AppPaths;
use chrono::{DateTime, Local};
use std::path::{Path, PathBuf};

pub const MONTHLY_REQUEST_LIMIT: u32 = 5_000;
pub const MONTHLY_BUDGET_TEXT: &str = "50 美元";
pub const ESTIMATED_COST_PER_REQUEST_USD: f64 = 0.01;

/// All 32 TikHub business endpoints + 1 diagnostics endpoint (`get_user_info`).
pub const KNOWN_TIKHUB_PATHS: [&str; 33] = [
    // B站 (5)
    "/api/v1/bilibili/app/fetch_search_by_type",
    "/api/v1/bilibili/web/fetch_user_relation_stat",
    "/api/v1/bilibili/web/fetch_user_profile",
    "/api/v1/bilibili/web/fetch_user_post_videos",
    "/api/v1/bilibili/web/fetch_one_video_v3",
    // 小红书 (4)
    "/api/v1/xiaohongshu/app_v2/search_users",
    "/api/v1/xiaohongshu/app_v2/get_user_info",
    "/api/v1/xiaohongshu/app_v2/get_user_posted_notes",
    "/api/v1/xiaohongshu/app_v2/get_image_note_detail",
    // 抖音 (7)
    "/api/v1/douyin/search/fetch_user_search_v2",
    "/api/v1/douyin/search/fetch_user_search",
    "/api/v1/douyin/web/get_sec_user_id",
    "/api/v1/douyin/web/handler_user_profile",
    "/api/v1/douyin/web/handler_user_profile_v2",
    "/api/v1/douyin/web/fetch_user_post_videos",
    "/api/v1/douyin/app/v3/fetch_user_post_videos",
    "/api/v1/douyin/web/fetch_one_video_by_share_url",
    // 视频号 (5)
    "/api/v1/wechat_search/v2/fetch_search",
    "/api/v1/wechat_channels/v2/fetch_channel_id_to_username",
    "/api/v1/wechat_channels/v2/fetch_user_profile",
    "/api/v1/wechat_channels/v2/fetch_user_videos",
    "/api/v1/wechat_channels/v2/fetch_video_detail",
    // YouTube (6)
    "/api/v1/youtube/web_v2/search_channels",
    "/api/v1/youtube/web_v2/get_channel_id",
    "/api/v1/youtube/web_v2/get_channel_description",
    "/api/v1/youtube/web_v2/get_channel_videos",
    "/api/v1/youtube/web/get_channel_short_videos",
    "/api/v1/youtube/web_v2/get_video_info_v2",
    // TikTok (4)
    "/api/v1/tiktok/app/v3/fetch_user_search_result",
    "/api/v1/tiktok/web/fetch_user_profile",
    "/api/v1/tiktok/app/v3/fetch_user_post_videos",
    "/api/v1/tiktok/app/v3/fetch_one_video_by_share_url",
    // Diagnostics (1)
    "/api/v1/tikhub/user/get_user_info",
];

pub fn is_known_tikhub_path(path: &str) -> bool {
    KNOWN_TIKHUB_PATHS.contains(&path)
}

#[derive(Debug, Clone)]
pub struct BudgetLedger {
    budget_root: PathBuf,
}

impl BudgetLedger {
    pub fn new(budget_root: impl Into<PathBuf>) -> Self {
        Self {
            budget_root: budget_root.into(),
        }
    }

    pub fn from_app_paths(paths: &AppPaths) -> Result<Self, GatewayError> {
        let resolved = resolve_budget_root(&paths.root_dir, paths.is_isolated_root)?;
        Ok(Self::new(resolved))
    }

    pub fn budget_root(&self) -> &Path {
        &self.budget_root
    }

    /// Strictly read-only monthly quota reader. Returns `(0, MONTHLY_REQUEST_LIMIT)` when
    /// `<budget_root>` or `<budget_root>/YYYY-MM.json` does not exist yet without creating any
    /// directories or `budget.lock`. Fails closed on symlinks, conflicts, or corrupt JSON.
    pub fn monthly_usage(&self, now: DateTime<Local>) -> Result<(u32, u32), GatewayError> {
        match std::fs::symlink_metadata(&self.budget_root) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.is_dir() {
                    return Err(GatewayError::Message(
                        "预算记录目录无效（非真实文件夹或存在符号链接）。".to_string(),
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok((0, MONTHLY_REQUEST_LIMIT));
            }
            Err(err) => {
                return Err(GatewayError::Message(format!("无法读取预算目录：{err}")));
            }
        }

        let file_path = self.month_file_path(now);
        match std::fs::symlink_metadata(&file_path) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.is_file() {
                    return Err(GatewayError::Message(
                        "本月额度记录文件无效（非普通文件或存在符号链接）。".to_string(),
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok((0, MONTHLY_REQUEST_LIMIT));
            }
            Err(err) => {
                return Err(GatewayError::Message(format!(
                    "无法读取本月额度记录：{err}"
                )));
            }
        }

        let used = read_month_count(&file_path)?;
        Ok((used, MONTHLY_REQUEST_LIMIT))
    }

    pub fn reserve(&self, path: &str, now: DateTime<Local>) -> Result<u32, GatewayError> {
        if !is_known_tikhub_path(path) {
            return Err(GatewayError::Message(
                "接口费用上限未知，未发送请求。".to_string(),
            ));
        }

        ensure_budget_dir(&self.budget_root)?;
        let lock_path = self.budget_root.join("budget.lock");
        let _lock = BudgetFileLock::acquire(&lock_path)?;

        let file_path = self.month_file_path(now);
        let used = match std::fs::symlink_metadata(&file_path) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.is_file() {
                    return Err(GatewayError::Message(
                        "本月额度记录文件无效（非普通文件或存在符号链接）。".to_string(),
                    ));
                }
                read_month_count(&file_path)?
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => 0,
            Err(err) => {
                return Err(GatewayError::Message(format!(
                    "无法读取本月额度记录：{err}"
                )));
            }
        };

        if used >= MONTHLY_REQUEST_LIMIT {
            return Err(GatewayError::QuotaExhausted {
                gateway: GatewaySource::TikHub,
                detail: format!("used={used}, limit={MONTHLY_REQUEST_LIMIT}"),
            });
        }

        let next = used + 1;
        let payload = serde_json::to_vec(&next)
            .map_err(|err| GatewayError::Message(format!("无法编码本月额度记录：{err}")))?;
        atomic_write_0600(&file_path, &payload)?;
        Ok(next)
    }

    fn month_file_path(&self, now: DateTime<Local>) -> PathBuf {
        let month_key = now.format("%Y-%m").to_string();
        self.budget_root.join(format!("{month_key}.json"))
    }
}

pub fn resolve_budget_root(
    app_root: &Path,
    is_isolated_root: bool,
) -> Result<PathBuf, GatewayError> {
    let new_path = app_root.join("budget");
    if is_isolated_root {
        return Ok(new_path);
    }

    // Check for legacy sibling `CutLoomBudget` conflict when running against the standard support dir.
    let Some(parent) = app_root.parent() else {
        return Ok(new_path);
    };
    let legacy_path = parent.join("CutLoomBudget");

    if let Ok(app_meta) = std::fs::symlink_metadata(app_root) {
        if app_meta.file_type().is_symlink() || !app_meta.is_dir() {
            if let Ok(old_meta) = std::fs::symlink_metadata(&legacy_path) {
                if !old_meta.file_type().is_symlink() && old_meta.is_dir() {
                    return Ok(legacy_path);
                }
            }
            return Err(GatewayError::Message(
                "Inchwise 数据目录不是一个真正的文件夹，已暂停计费查询。".to_string(),
            ));
        }
    }

    let old_meta = std::fs::symlink_metadata(&legacy_path).ok();
    let new_meta = std::fs::symlink_metadata(&new_path).ok();

    match (old_meta, new_meta) {
        (Some(old), _) if old.file_type().is_symlink() => {
            #[cfg(unix)]
            {
                if let Ok(target) = std::fs::read_link(&legacy_path) {
                    if target == Path::new("Inchwise/budget") {
                        return Ok(new_path);
                    }
                }
            }
            Err(GatewayError::Message(format!(
                "发现两份额度记录或符号链接冲突：{} 与 {}。请保留一份后再试。",
                legacy_path.display(),
                new_path.display()
            )))
        }
        (Some(old), Some(new)) if old.is_dir() && new.is_dir() => {
            Err(GatewayError::Message(format!(
                "发现两份额度记录，为了不超支已暂停查询：{} 和 {}。保留一份后再试。",
                legacy_path.display(),
                new_path.display()
            )))
        }
        (Some(old), None) if old.is_dir() => Ok(legacy_path),
        (Some(_), _) => Err(GatewayError::Message(
            "旧额度路径类型冲突，已暂停查询。".to_string(),
        )),
        (None, _) => Ok(new_path),
    }
}

fn read_month_count(path: &Path) -> Result<u32, GatewayError> {
    let bytes = std::fs::read(path)
        .map_err(|err| GatewayError::Message(format!("预算记录不可读，未发送请求：{err}")))?;
    let parsed: i64 = serde_json::from_slice(&bytes)
        .map_err(|_| GatewayError::Message("本月额度记录格式无效。".to_string()))?;
    if parsed < 0 || parsed > i64::from(u32::MAX) {
        return Err(GatewayError::Message("本月额度记录数值无效。".to_string()));
    }
    Ok(parsed as u32)
}

fn ensure_budget_dir(dir: &Path) -> Result<(), GatewayError> {
    if let Ok(meta) = std::fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(GatewayError::Message(
                "预算目录无效（非真实文件夹或存在符号链接）。".to_string(),
            ));
        }
    }
    std::fs::create_dir_all(dir)
        .map_err(|err| GatewayError::Message(format!("无法创建预算目录：{err}")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|err| GatewayError::Message(format!("无法设置预算目录权限：{err}")))?;
    }
    Ok(())
}

fn atomic_write_0600(target: &Path, bytes: &[u8]) -> Result<(), GatewayError> {
    crate::state::persistence::atomic_write_bytes(target, ".budget.", bytes)
        .map_err(|err| GatewayError::Message(format!("更新预算记录失败：{err}")))
}

struct BudgetFileLock {
    #[cfg(unix)]
    fd: libc::c_int,
    #[cfg(windows)]
    file: std::fs::File,
}

impl BudgetFileLock {
    fn acquire(lock_path: &Path) -> Result<Self, GatewayError> {
        #[cfg(unix)]
        {
            use std::ffi::CString;
            use std::os::unix::ffi::OsStrExt;

            let c_path = CString::new(lock_path.as_os_str().as_bytes())
                .map_err(|_| GatewayError::Message("预算锁路径包含空字符。".to_string()))?;
            let fd = unsafe {
                libc::open(
                    c_path.as_ptr(),
                    libc::O_CREAT | libc::O_RDWR | libc::O_NOFOLLOW,
                    0o600,
                )
            };
            if fd < 0 {
                let err = std::io::Error::last_os_error();
                return Err(GatewayError::Message(format!(
                    "预算记录不可读，未发送请求：{err}"
                )));
            }
            if unsafe { libc::flock(fd, libc::LOCK_EX) } != 0 {
                let err = std::io::Error::last_os_error();
                unsafe {
                    libc::close(fd);
                }
                return Err(GatewayError::Message(format!(
                    "预算正在使用，未发送请求：{err}"
                )));
            }
            Ok(Self { fd })
        }

        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Foundation::HANDLE;
            use windows_sys::Win32::Storage::FileSystem::{
                LockFileEx, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
                LOCKFILE_EXCLUSIVE_LOCK,
            };
            use windows_sys::Win32::System::IO::OVERLAPPED;

            if let Ok(meta) = std::fs::symlink_metadata(lock_path) {
                if meta.file_type().is_symlink() {
                    return Err(GatewayError::Message(
                        "预算锁路径为符号链接，未发送请求。".to_string(),
                    ));
                }
            }

            let file = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                .open(lock_path)
                .map_err(|err| {
                    GatewayError::Message(format!("预算记录不可读，未发送请求：{err}"))
                })?;

            let handle = file.as_raw_handle() as HANDLE;
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            let ok =
                unsafe { LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &mut overlapped) };
            if ok == 0 {
                let err = std::io::Error::last_os_error();
                return Err(GatewayError::Message(format!(
                    "预算正在使用，未发送请求：{err}"
                )));
            }
            Ok(Self { file })
        }
    }
}

impl Drop for BudgetFileLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            libc::flock(self.fd, libc::LOCK_UN);
            libc::close(self.fd);
        }

        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Foundation::HANDLE;
            use windows_sys::Win32::Storage::FileSystem::UnlockFileEx;
            use windows_sys::Win32::System::IO::OVERLAPPED;

            let handle = self.file.as_raw_handle() as HANDLE;
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            unsafe {
                UnlockFileEx(handle, 0, 1, 0, &mut overlapped);
            }
        }
    }
}

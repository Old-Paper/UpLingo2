use super::{StateError, WorkspacePaths};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

const LOCK_POLL_INTERVAL: Duration = Duration::from_millis(25);
const LOCK_TIMEOUT: Duration = Duration::from_millis(1200);
const CORRUPT_LOCK_STALE_SECS: u64 = 60;

#[derive(Debug)]
pub struct StateLock {
    lock_file: PathBuf,
    payload: String,
    #[cfg(unix)]
    root_dir: PathBuf,
    #[cfg(windows)]
    file: Option<std::fs::File>,
}

impl StateLock {
    pub fn acquire(paths: &WorkspacePaths) -> Result<Self, StateError> {
        acquire_impl(paths)
    }

    pub fn clean_stale(paths: &WorkspacePaths) -> Result<(), StateError> {
        clean_stale_impl(paths)
    }
}

impl Drop for StateLock {
    fn drop(&mut self) {
        drop_impl(self);
    }
}

fn parse_lock_payload(contents: &str) -> (Option<u32>, Option<String>) {
    let mut pid = None;
    let mut start = None;
    for line in contents.lines() {
        let trimmed = line.trim_end_matches('\r');
        if let Some(rest) = trimmed.strip_prefix("pid=") {
            if let Ok(val) = rest.parse::<u32>() {
                if (1..=(i32::MAX as u32)).contains(&val) {
                    pid = Some(val);
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("start=") {
            if start.is_none() {
                start = Some(rest.to_string());
            }
        }
    }
    (pid, start)
}

fn lock_conflict_error(owner: Option<u32>) -> StateError {
    let desc = owner.map_or_else(|| "未知进程".to_string(), |pid| format!("PID {pid}"));
    StateError::LockConflict(format!("工作台正在被另一个进程写入（{desc}）"))
}

/// Returns `true` if a corrupt lock file's `mtime` is stale relative to `now`:
/// either older than `CORRUPT_LOCK_STALE_SECS`, or >`CORRUPT_LOCK_STALE_SECS` in the future
/// (recovering cleanly from backward wall-clock jumps while preserving <=60s skew safety).
pub fn is_corrupt_lock_mtime_stale(mtime: SystemTime, now: SystemTime) -> bool {
    match now.duration_since(mtime) {
        Ok(age) => age.as_secs() > CORRUPT_LOCK_STALE_SECS,
        Err(skew) => skew.duration().as_secs() > CORRUPT_LOCK_STALE_SECS,
    }
}

// ============================================================================
// Unix / macOS implementation: flock(appRoot, LOCK_EX|LOCK_NB) + state.lock
// ============================================================================

#[cfg(unix)]
struct FdGuard(libc::c_int);

#[cfg(unix)]
impl Drop for FdGuard {
    fn drop(&mut self) {
        if self.0 >= 0 {
            unsafe {
                libc::close(self.0);
            }
        }
    }
}

#[cfg(unix)]
fn with_lock_directory<T, F>(
    root_dir: &Path,
    blocking: bool,
    op: F,
) -> Result<Option<T>, StateError>
where
    F: FnOnce() -> Result<T, StateError>,
{
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let c_path = CString::new(root_dir.as_os_str().as_bytes())
        .map_err(|_| StateError::InvalidRoot("workspace root contains NUL byte".into()))?;
    let fd = unsafe { libc::open(c_path.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY) };
    if fd < 0 {
        let err = std::io::Error::last_os_error();
        return Err(StateError::Io(format!(
            "unable to open workspace directory '{}' for locking: {err}",
            root_dir.display()
        )));
    }
    let _guard = FdGuard(fd);

    let flags = if blocking {
        libc::LOCK_EX
    } else {
        libc::LOCK_EX | libc::LOCK_NB
    };
    let rc = unsafe { libc::flock(fd, flags) };
    if rc != 0 {
        let err = std::io::Error::last_os_error();
        let raw = err.raw_os_error();
        if !blocking && (raw == Some(libc::EWOULDBLOCK) || raw == Some(libc::EAGAIN)) {
            return Ok(None);
        }
        return Err(StateError::Io(format!(
            "flock failed on '{}': {err}",
            root_dir.display()
        )));
    }

    let result = op()?;
    Ok(Some(result))
}

#[cfg(all(unix, target_os = "macos"))]
pub(crate) fn process_start_unix(pid: u32) -> Option<String> {
    let Ok(pid_c) = libc::c_int::try_from(pid) else {
        return None;
    };
    if pid_c <= 0 {
        return None;
    }
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let ret = unsafe {
        libc::proc_pidinfo(
            pid_c,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast::<libc::c_void>(),
            size,
        )
    };
    if ret == size {
        Some(format!("{}:{}", info.pbi_start_tvsec, info.pbi_start_tvusec))
    } else {
        None
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn process_start_unix(pid: u32) -> Option<String> {
    let Ok(pid_t) = libc::pid_t::try_from(pid) else {
        return None;
    };
    if pid_t <= 0 {
        return None;
    }
    let stat_path = format!("/proc/{pid_t}/stat");
    if let Ok(text) = std::fs::read_to_string(stat_path) {
        if let Some(rparen) = text.rfind(')') {
            let fields: Vec<&str> = text[rparen + 1..].split_whitespace().collect();
            // Field 22 (starttime) is index 19 after comm
            if let Some(start) = fields.get(19) {
                return Some((*start).to_string());
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_pid_dead_unix(pid: u32) -> bool {
    let Ok(pid_t) = libc::pid_t::try_from(pid) else {
        return true;
    };
    if pid_t <= 0 {
        return true;
    }
    let rc = unsafe { libc::kill(pid_t, 0) };
    if rc == 0 {
        return false;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
}

#[cfg(unix)]
fn remove_stale_lock_unix(lock_file: &Path) -> Result<Option<u32>, StateError> {
    let meta = match std::fs::symlink_metadata(lock_file) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(StateError::Io(format!(
                "unable to inspect lock file '{}': {err}",
                lock_file.display()
            )))
        }
    };

    let contents = std::fs::read_to_string(lock_file).unwrap_or_default();
    let (owner_opt, expected_start) = parse_lock_payload(&contents);

    if let Some(owner) = owner_opt {
        let dead = is_pid_dead_unix(owner);
        // Critical: if `start=` is missing, `reused` MUST remain false so we never preempt live PIDs.
        let reused = expected_start
            .as_deref()
            .and_then(|exp| process_start_unix(owner).map(|actual| actual != exp))
            .unwrap_or(false);
        if !dead && !reused {
            return Ok(Some(owner));
        }
    } else {
        let is_stale = meta
            .modified()
            .ok()
            .is_some_and(|mtime| is_corrupt_lock_mtime_stale(mtime, SystemTime::now()));
        if !is_stale {
            return Ok(None);
        }
    }

    match std::fs::remove_file(lock_file) {
        Ok(()) => Ok(None),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(StateError::Io(format!(
            "unable to remove stale lock '{}': {err}",
            lock_file.display()
        ))),
    }
}

#[cfg(unix)]
fn clean_stale_impl(paths: &WorkspacePaths) -> Result<(), StateError> {
    if std::fs::symlink_metadata(&paths.lock_file).is_ok() {
        let _ = with_lock_directory(&paths.root_dir, false, || {
            remove_stale_lock_unix(&paths.lock_file)
        })?;
    }
    Ok(())
}

#[cfg(unix)]
fn acquire_impl(paths: &WorkspacePaths) -> Result<StateLock, StateError> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let my_pid = std::process::id();
    let start = process_start_unix(my_pid)
        .ok_or_else(|| StateError::Io("unable to read current process start time".into()))?;
    let payload = format!("pid={my_pid}\nstart={start}\n");
    let deadline = Instant::now() + LOCK_TIMEOUT;
    let mut last_owner: Option<u32> = None;

    loop {
        let acquired = with_lock_directory(&paths.root_dir, false, || {
            last_owner = remove_stale_lock_unix(&paths.lock_file)?;
            if std::fs::symlink_metadata(&paths.lock_file).is_ok() {
                return Ok(false);
            }
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&paths.lock_file)
                .map_err(|err| {
                    StateError::Io(format!(
                        "unable to create lock file '{}': {err}",
                        paths.lock_file.display()
                    ))
                })?;
            file.write_all(payload.as_bytes()).map_err(|err| {
                StateError::Io(format!(
                    "unable to write lock file '{}': {err}",
                    paths.lock_file.display()
                ))
            })?;
            file.sync_all().map_err(|err| {
                StateError::Io(format!(
                    "unable to sync lock file '{}': {err}",
                    paths.lock_file.display()
                ))
            })?;
            let _ = std::fs::set_permissions(
                &paths.lock_file,
                std::fs::Permissions::from_mode(0o600),
            );
            Ok(true)
        })?;

        if acquired == Some(true) {
            return Ok(StateLock {
                lock_file: paths.lock_file.clone(),
                payload,
                root_dir: paths.root_dir.clone(),
            });
        }

        if Instant::now() >= deadline {
            return Err(lock_conflict_error(last_owner));
        }
        std::thread::sleep(LOCK_POLL_INTERVAL);
    }
}

#[cfg(unix)]
fn drop_impl(lock: &mut StateLock) {
    let _ = with_lock_directory(&lock.root_dir, true, || {
        if let Ok(existing) = std::fs::read_to_string(&lock.lock_file) {
            if existing == lock.payload {
                let _ = std::fs::remove_file(&lock.lock_file);
            }
        }
        Ok(())
    });
}

// ============================================================================
// Windows implementation: high-offset sentinel LockFileEx + GetProcessTimes + FileDispositionInfo
// ============================================================================

#[cfg(windows)]
const LOCK_SENTINEL_OFFSET: u32 = 0x7FFF_FFFF;

#[cfg(windows)]
fn process_start_windows_handle(handle: windows_sys::Win32::Foundation::HANDLE) -> Option<String> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetProcessTimes;

    let mut creation = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut exit = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut kernel = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut user = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let ok = unsafe {
        GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user)
    };
    if ok != 0 {
        Some(format!(
            "{}:{}",
            creation.dwHighDateTime, creation.dwLowDateTime
        ))
    } else {
        None
    }
}

#[cfg(windows)]
fn current_process_start_windows() -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let pid = std::process::id();
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    let res = process_start_windows_handle(handle);
    unsafe {
        CloseHandle(handle);
    }
    res
}

#[cfg(windows)]
fn is_windows_process_holding_lock(pid: u32, expected_start: Option<&str>) -> bool {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, STILL_ACTIVE,
    };
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        let err = unsafe { GetLastError() };
        return err == ERROR_ACCESS_DENIED;
    }

    let mut exit_code: u32 = 0;
    let alive = unsafe { GetExitCodeProcess(handle, &mut exit_code) != 0 }
        && exit_code == STILL_ACTIVE as u32;
    let start_matches = if alive {
        match expected_start {
            Some(exp) => process_start_windows_handle(handle)
                .map(|actual| actual == exp)
                .unwrap_or(true),
            None => true,
        }
    } else {
        false
    };

    unsafe {
        CloseHandle(handle);
    }
    alive && start_matches
}

#[cfg(windows)]
fn read_lock_owner_pid(lock_file: &Path) -> Option<u32> {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(lock_file)
        .ok()?;
    let mut text = String::new();
    let _ = file.read_to_string(&mut text);
    parse_lock_payload(&text).0
}

#[cfg(windows)]
fn lock_sentinel_byte(file: &std::fs::File) -> Result<bool, StateError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_LOCK_VIOLATION, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;

    let handle = file.as_raw_handle() as HANDLE;
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    overlapped.Anonymous.Anonymous.Offset = LOCK_SENTINEL_OFFSET;
    overlapped.Anonymous.Anonymous.OffsetHigh = 0;
    let ok = unsafe {
        LockFileEx(
            handle,
            LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
            0,
            1,
            0,
            &mut overlapped,
        )
    };
    if ok != 0 {
        Ok(true)
    } else {
        let err = unsafe { GetLastError() };
        if err == ERROR_LOCK_VIOLATION {
            Ok(false)
        } else {
            Err(StateError::Io(format!(
                "LockFileEx failed with Win32 error {err}"
            )))
        }
    }
}

#[cfg(windows)]
fn unlock_sentinel_byte(file: &std::fs::File) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Storage::FileSystem::UnlockFileEx;
    use windows_sys::Win32::System::IO::OVERLAPPED;

    let handle = file.as_raw_handle() as HANDLE;
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    overlapped.Anonymous.Anonymous.Offset = LOCK_SENTINEL_OFFSET;
    overlapped.Anonymous.Anonymous.OffsetHigh = 0;
    unsafe {
        let _ = UnlockFileEx(handle, 0, 1, 0, &mut overlapped);
    }
}

#[cfg(windows)]
const WIN32_LOCK_ACCESS_MODE: u32 = 0x8000_0000 | 0x4000_0000 | 0x0001_0000; // GENERIC_READ | GENERIC_WRITE | DELETE

#[cfg(windows)]
fn clean_stale_impl(paths: &WorkspacePaths) -> Result<(), StateError> {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    if std::fs::symlink_metadata(&paths.lock_file).is_err() {
        return Ok(());
    }

    let Ok(mut file) = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .access_mode(WIN32_LOCK_ACCESS_MODE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(&paths.lock_file)
    else {
        return Ok(());
    };

    if !lock_sentinel_byte(&file).unwrap_or(false) {
        return Ok(());
    }

    let mut content = String::new();
    let _ = file.read_to_string(&mut content);
    let (owner_opt, expected_start) = parse_lock_payload(&content);
    let stale = if let Some(owner) = owner_opt {
        !is_windows_process_holding_lock(owner, expected_start.as_deref())
    } else {
        file.metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .is_some_and(|mtime| is_corrupt_lock_mtime_stale(mtime, SystemTime::now()))
    };

    if stale {
        let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
        let handle = file.as_raw_handle() as HANDLE;
        unsafe {
            let _ = SetFileInformationByHandle(
                handle,
                FileDispositionInfo,
                (&disp as *const FILE_DISPOSITION_INFO).cast::<std::ffi::c_void>(),
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            );
        }
    }
    unlock_sentinel_byte(&file);
    Ok(())
}

#[cfg(windows)]
fn acquire_impl(paths: &WorkspacePaths) -> Result<StateLock, StateError> {
    use std::io::{Read, Seek, SeekFrom, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    let my_pid = std::process::id();
    let start = current_process_start_windows()
        .ok_or_else(|| StateError::Io("unable to read current process start time".into()))?;
    let payload = format!("pid={my_pid}\nstart={start}\n");
    let deadline = Instant::now() + LOCK_TIMEOUT;
    let mut last_owner: Option<u32> = None;

    loop {
        let open_res = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .access_mode(WIN32_LOCK_ACCESS_MODE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .open(&paths.lock_file);

        let mut file = match open_res {
            Ok(f) => f,
            Err(err) => {
                let raw = err.raw_os_error();
                let is_delete_pending_or_share = raw == Some(ERROR_SHARING_VIOLATION as i32)
                    || (raw == Some(ERROR_ACCESS_DENIED as i32)
                        && std::fs::symlink_metadata(&paths.lock_file).is_ok());
                if is_delete_pending_or_share {
                    last_owner = read_lock_owner_pid(&paths.lock_file).or(last_owner);
                    if Instant::now() >= deadline {
                        return Err(lock_conflict_error(last_owner));
                    }
                    std::thread::sleep(LOCK_POLL_INTERVAL);
                    continue;
                }
                return Err(StateError::Io(format!(
                    "unable to open lock file '{}': {err}",
                    paths.lock_file.display()
                )));
            }
        };

        if !lock_sentinel_byte(&file)? {
            drop(file);
            last_owner = read_lock_owner_pid(&paths.lock_file).or(last_owner);
            if Instant::now() >= deadline {
                return Err(lock_conflict_error(last_owner));
            }
            std::thread::sleep(LOCK_POLL_INTERVAL);
            continue;
        }

        // Held sentinel LockFileEx: also check external lock holders (e.g., Node 'wx' without LockFileEx).
        let mut content = String::new();
        file.seek(SeekFrom::Start(0))
            .map_err(|e| StateError::Io(format!("seek lock file failed: {e}")))?;
        file.read_to_string(&mut content)
            .map_err(|e| StateError::Io(format!("read lock file failed: {e}")))?;

        let mut external_conflict = false;
        if !content.is_empty() {
            let (owner_opt, expected_start) = parse_lock_payload(&content);
            if let Some(owner) = owner_opt {
                if owner != my_pid
                    && is_windows_process_holding_lock(owner, expected_start.as_deref())
                {
                    last_owner = Some(owner);
                    external_conflict = true;
                }
            } else {
                let is_stale = file
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .is_some_and(|mtime| is_corrupt_lock_mtime_stale(mtime, SystemTime::now()));
                if !is_stale {
                    external_conflict = true;
                }
            }
        }

        if external_conflict {
            unlock_sentinel_byte(&file);
            drop(file);
            if Instant::now() >= deadline {
                return Err(lock_conflict_error(last_owner));
            }
            std::thread::sleep(LOCK_POLL_INTERVAL);
            continue;
        }

        file.set_len(0)
            .map_err(|e| StateError::Io(format!("truncate lock file failed: {e}")))?;
        file.seek(SeekFrom::Start(0))
            .map_err(|e| StateError::Io(format!("seek lock file failed: {e}")))?;
        file.write_all(payload.as_bytes())
            .map_err(|e| StateError::Io(format!("write lock file failed: {e}")))?;
        file.sync_all()
            .map_err(|e| StateError::Io(format!("sync lock file failed: {e}")))?;

        return Ok(StateLock {
            lock_file: paths.lock_file.clone(),
            payload,
            file: Some(file),
        });
    }
}

#[cfg(windows)]
fn drop_impl(lock: &mut StateLock) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };

    if let Some(file) = lock.file.take() {
        let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
        let handle = file.as_raw_handle() as HANDLE;
        let marked = unsafe {
            SetFileInformationByHandle(
                handle,
                FileDispositionInfo,
                (&disp as *const FILE_DISPOSITION_INFO).cast::<std::ffi::c_void>(),
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            ) != 0
        };
        unlock_sentinel_byte(&file);
        drop(file);
        if !marked {
            if let Ok(existing) = std::fs::read_to_string(&lock.lock_file) {
                if existing == lock.payload {
                    let _ = std::fs::remove_file(&lock.lock_file);
                }
            }
        }
    } else if let Ok(existing) = std::fs::read_to_string(&lock.lock_file) {
        if existing == lock.payload {
            let _ = std::fs::remove_file(&lock.lock_file);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_lock_payload_enforces_positive_i32_pid_bounds() {
        assert_eq!(parse_lock_payload("pid=0\n"), (None, None));
        assert_eq!(parse_lock_payload("pid=1\n"), (Some(1), None));

        let max_i32 = i32::MAX as u32;
        assert_eq!(
            parse_lock_payload(&format!("pid={max_i32}\nstart=10:20\n")),
            (Some(max_i32), Some("10:20".to_string()))
        );

        let over_i32 = max_i32 + 1;
        assert_eq!(
            parse_lock_payload(&format!("pid={over_i32}\nstart=10:20\n")),
            (None, Some("10:20".to_string()))
        );
        assert_eq!(
            parse_lock_payload(&format!("pid={}\n", u32::MAX)),
            (None, None)
        );
        assert_eq!(parse_lock_payload("pid=4294967295\n"), (None, None));
    }

    #[test]
    fn parse_lock_payload_rejects_invalid_lines_and_handles_crlf() {
        assert_eq!(parse_lock_payload(""), (None, None));
        assert_eq!(parse_lock_payload("pid=-1\n"), (None, None));
        assert_eq!(parse_lock_payload("pid=abc\n"), (None, None));
        assert_eq!(parse_lock_payload("garbage\nno_equals\n"), (None, None));
        assert_eq!(
            parse_lock_payload("start=123:456\r\npid=42\r\nstart=999:000\r\n"),
            (Some(42), Some("123:456".to_string()))
        );
    }

    #[cfg(unix)]
    #[test]
    fn unix_pid_guards_reject_out_of_range_pids_without_broadcast_kill() {
        assert!(is_pid_dead_unix(0));
        assert!(is_pid_dead_unix((i32::MAX as u32) + 1));
        assert!(is_pid_dead_unix(u32::MAX));
        assert!(!is_pid_dead_unix(std::process::id()));

        assert!(process_start_unix(0).is_none());
        assert!(process_start_unix((i32::MAX as u32) + 1).is_none());
        assert!(process_start_unix(u32::MAX).is_none());
        assert!(process_start_unix(std::process::id()).is_some());
    }
}

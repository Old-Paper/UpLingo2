// [FORK-FIX]: Windows has no LaunchServices-style "reopen the running app", so a second launch
// used to build its own WebView, tray icon and refresh scheduler, then fail to take the workspace
// lock and show the startup diagnostic banner. Each launch now claims a pair of named kernel
// events scoped to its workspace: the loser hands the foreground right to the running instance,
// waits until it has brought itself forward, and exits without showing anything.
use std::path::Path;

/// What the current process should do after coordinating with other instances.
// Only the Windows `claim` builds `Primary`/`Secondary`; elsewhere they are matched but never
// constructed, which `-D warnings` reports as dead code on macOS and Linux CI.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug)]
pub enum Startup {
    /// This process owns the workspace; keep the guard for the rest of its lifetime.
    Primary(PrimaryInstance),
    /// Another instance owns the workspace and has already been asked to show itself.
    Secondary,
    /// Coordination is unavailable on this platform or failed; start normally.
    Unmanaged,
}

/// Kernel objects that prove this process owns a workspace while it stays alive.
#[derive(Debug)]
pub struct PrimaryInstance {
    #[cfg(windows)]
    wake: isize,
    #[cfg(windows)]
    ack: isize,
}

impl PrimaryInstance {
    /// Runs `on_activate` on a background thread every time another launch asks for this
    /// instance. Blocking inside it until the window is in front keeps the handoff deterministic,
    /// because the waiting launch keeps the foreground permission alive meanwhile.
    #[cfg(windows)]
    pub fn listen<F>(self, on_activate: F)
    where
        F: Fn() + Send + 'static,
    {
        // Raw handles are not `Send`; carry them as integers and rebuild them in the thread.
        let wake = self.wake as usize;
        let ack = self.ack as usize;
        let spawned = std::thread::Builder::new()
            .name("inchwise-instance-activation".into())
            .spawn(move || {
                // The guard stays owned here, so the names live as long as the app.
                let _owner = self;
                let (wake, ack) = (wake as HANDLE, ack as HANDLE);
                loop {
                    if unsafe { WaitForSingleObject(wake, INFINITE) } != WAIT_OBJECT_0 {
                        break;
                    }
                    on_activate();
                    unsafe { SetEvent(ack) };
                }
            });
        if let Err(error) = spawned {
            eprintln!("inchwise-desktop: instance activation listener unavailable: {error}");
        }
    }

    #[cfg(not(windows))]
    pub fn listen<F>(self, _on_activate: F)
    where
        F: Fn() + Send + 'static,
    {
    }
}

#[cfg(windows)]
impl Drop for PrimaryInstance {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.wake as HANDLE);
            CloseHandle(self.ack as HANDLE);
        }
    }
}

/// Claims `root_dir` for this process, waking the owner when it is already taken.
#[cfg(windows)]
pub fn claim(root_dir: &Path) -> Startup {
    let (wake_name, ack_name) = event_names(root_dir);
    // Auto-reset events: a wake that arrives while the owner is busy stays latched until it waits.
    let wake = unsafe { CreateEventW(std::ptr::null(), 0, 0, wake_name.as_ptr()) };
    if wake.is_null() {
        return Startup::Unmanaged;
    }
    if unsafe { GetLastError() } != ERROR_ALREADY_EXISTS {
        let ack = unsafe { CreateEventW(std::ptr::null(), 0, 0, ack_name.as_ptr()) };
        if ack.is_null() {
            unsafe { CloseHandle(wake) };
            return Startup::Unmanaged;
        }
        return Startup::Primary(PrimaryInstance {
            wake: wake as isize,
            ack: ack as isize,
        });
    }

    // The owner created both events, so this name resolves to the same kernel object.
    let ack = unsafe { CreateEventW(std::ptr::null(), 0, 0, ack_name.as_ptr()) };
    // This launch is the user's foreground process, so Windows granted it the right to set the
    // foreground window. Hand that right over before the owner takes focus; it lives as long as
    // this process does, which is why we wait for the acknowledgement below.
    unsafe {
        AllowSetForegroundWindow(ASFW_ANY);
        SetEvent(wake);
        WaitForSingleObject(ack, SECONDARY_ACK_TIMEOUT_MS);
        if !ack.is_null() {
            CloseHandle(ack);
        }
        CloseHandle(wake);
    }
    Startup::Secondary
}

#[cfg(not(windows))]
pub fn claim(_root_dir: &Path) -> Startup {
    Startup::Unmanaged
}

/// How long a second launch keeps the foreground permission alive for the owner.
#[cfg(windows)]
const SECONDARY_ACK_TIMEOUT_MS: u32 = 4_000;

/// Kernel object names for `root_dir`: one instance per workspace, so isolated runs coexist.
#[cfg(windows)]
fn event_names(root_dir: &Path) -> (Vec<u16>, Vec<u16>) {
    let mut normalized = root_dir.to_string_lossy().to_lowercase();
    while normalized.len() > 1 && (normalized.ends_with('\\') || normalized.ends_with('/')) {
        normalized.pop();
    }
    let digest = crate::media::sha256_hex(normalized.as_bytes());
    let key = &digest[..32];
    let wide = |suffix: &str| {
        format!("Local\\Inchwise.Desktop.Instance.{suffix}.{key}")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    (wide("wake"), wide("ack"))
}

#[cfg(windows)]
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_OBJECT_0,
};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{
    CreateEventW, SetEvent, WaitForSingleObject, INFINITE,
};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};

#[cfg(all(windows, test))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn unique_root(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "inchwise_instance_{tag}_{}_{}",
            std::process::id(),
            nanos
        ))
    }

    fn wait_for(counter: &AtomicUsize, expected: usize) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if counter.load(Ordering::SeqCst) >= expected {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    #[test]
    fn keys_are_normalized_per_workspace() {
        let base = std::path::PathBuf::from(r"C:\Users\Demo\AppData\Roaming\Inchwise");
        let (wake, ack) = event_names(&base);
        assert_eq!(wake, event_names(&base.join("")).0);
        assert_eq!(ack, event_names(&base.join("")).1);
        assert_eq!(
            wake,
            event_names(&std::path::PathBuf::from(
                r"c:\users\demo\appdata\roaming\inchwise\"
            ))
            .0
        );
        assert_ne!(wake, event_names(&base.join("isolated")).0);
        assert_ne!(wake, ack, "wake and ack must be distinct objects");
    }

    #[test]
    fn a_second_claim_wakes_the_owner_and_waits_for_its_ack() {
        let root = unique_root("wake");
        let counter = Arc::new(AtomicUsize::new(0));

        let primary = match claim(&root) {
            Startup::Primary(guard) => guard,
            other => panic!("first claim must own the workspace, got {other:?}"),
        };
        let seen = Arc::clone(&counter);
        primary.listen(move || {
            seen.fetch_add(1, Ordering::SeqCst);
        });

        // Returns only after the owner acknowledged, so the wake was already handled.
        assert!(matches!(claim(&root), Startup::Secondary));
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        assert!(matches!(claim(&root), Startup::Secondary));
        assert!(wait_for(&counter, 2));
    }

    #[test]
    fn a_released_claim_lets_the_next_launch_become_the_owner() {
        let root = unique_root("release");
        let guard = match claim(&root) {
            Startup::Primary(guard) => guard,
            other => panic!("first claim must own the workspace, got {other:?}"),
        };
        drop(guard);
        let reused = claim(&root);
        assert!(
            matches!(reused, Startup::Primary(_)),
            "closing the guard must release the workspace names"
        );
    }

    #[test]
    fn distinct_workspaces_do_not_block_each_other() {
        let first = unique_root("a");
        let second = unique_root("b");
        assert!(matches!(claim(&first), Startup::Primary(_)));
        assert!(matches!(claim(&second), Startup::Primary(_)));
    }
}

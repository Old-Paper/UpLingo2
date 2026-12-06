// [FORK-FIX]: own each tool's process tree before its first instruction on Windows.
use std::io;
#[cfg(windows)]
pub(crate) use std::process::Command;
#[cfg(not(windows))]
pub(crate) use tokio::process::{Child, Command};
#[cfg(windows)]
pub(crate) use windows::Child;

#[derive(Default)]
pub(crate) struct ProcessTree {
    #[cfg(windows)]
    job: Option<windows::Job>,
}

pub(crate) fn spawn(cmd: &mut Command) -> io::Result<(Child, ProcessTree)> {
    #[cfg(unix)]
    // SAFETY: setsid and reading errno are safe between fork and exec.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    #[cfg(windows)]
    {
        spawn_windows(cmd, false)
    }
    #[cfg(not(windows))]
    Ok((cmd.kill_on_drop(true).spawn()?, ProcessTree::default()))
}

// [FORK-FIX]: Keep Node in a Job while allowing its interactive browser to outlive it.
#[cfg(windows)]
pub(crate) fn spawn_interactive(cmd: &mut Command) -> io::Result<(Child, ProcessTree)> {
    spawn_windows(cmd, true)
}

#[cfg(windows)]
fn spawn_windows(cmd: &mut Command, silent_breakaway: bool) -> io::Result<(Child, ProcessTree)> {
    let (child, job) = windows::spawn_suspended(cmd, silent_breakaway)?;
    Ok((Child::new(child)?, ProcessTree { job: Some(job) }))
}

impl ProcessTree {
    // Close the Job before awaiting pipe readers, as descendants may own the writers.
    pub(crate) fn finish(&mut self) {
        #[cfg(windows)]
        drop(self.job.take());
    }

    pub(crate) async fn kill(&mut self, child: &mut Child, _graceful: bool) {
        #[cfg(unix)]
        if let Some(pgid) = child.id().and_then(|pid| libc::pid_t::try_from(pid).ok()) {
            if pgid > 0 {
                if _graceful {
                    unsafe { libc::kill(-pgid, libc::SIGTERM) };
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                }
                unsafe { libc::kill(-pgid, libc::SIGKILL) };
            }
        }
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.terminate().await;
        }
        self.finish();
        let _ = child.kill().await;
    }
}

#[cfg(windows)]
pub(crate) use windows::{run_probe, terminate_all_jobs};

#[cfg(windows)]
mod windows {
    use std::io::{self, Read, Seek};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Output, Stdio};
    use std::sync::{Arc, Mutex, Weak};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    };
    use windows_sys::Win32::System::Threading::{
        OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
    };

    pub(super) struct Job(Arc<OwnedHandle>);

    // [FORK-FIX]: Shutdown can stop active tools without extending their Job lifetimes.
    static ACTIVE_JOBS: Mutex<Option<Vec<Weak<OwnedHandle>>>> = Mutex::new(Some(Vec::new()));

    pub(crate) fn terminate_all_jobs() {
        let jobs = ACTIVE_JOBS.lock().unwrap().take();
        for handle in jobs.into_iter().flatten().filter_map(|job| job.upgrade()) {
            unsafe { TerminateJobObject(handle.as_raw_handle(), 1) };
        }
    }

    impl Job {
        fn new(silent_breakaway: bool) -> io::Result<Self> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self(Arc::new(unsafe { OwnedHandle::from_raw_handle(handle) }));
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if silent_breakaway {
                limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            }
            if unsafe {
                SetInformationJobObject(
                    job.0.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    std::mem::size_of_val(&limits) as u32,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        pub(super) fn attach_and_resume(&self, process: HANDLE, pid: u32) -> io::Result<()> {
            if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process) } == 0 {
                return Err(io::Error::last_os_error());
            }
            let thread = initial_thread(pid)?;
            match unsafe { ResumeThread(thread.as_raw_handle()) } {
                1 => Ok(()),
                u32::MAX => Err(io::Error::last_os_error()),
                _ => Err(io::Error::other("unexpected initial thread suspend count")),
            }
        }

        pub(super) async fn terminate(&self) {
            if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } != 0 {
                let deadline = Instant::now() + Duration::from_secs(1);
                while self.has_processes() && Instant::now() < deadline {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }
        }

        pub(super) fn has_processes(&self) -> bool {
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            let queried = unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicAccountingInformation,
                    (&raw mut info).cast(),
                    std::mem::size_of_val(&info) as u32,
                    std::ptr::null_mut(),
                )
            };
            queried == 0 || info.ActiveProcesses != 0
        }
    }

    fn initial_thread(pid: u32) -> io::Result<OwnedHandle> {
        // CREATE_SUSPENDED guarantees the initial thread has not run. Rust 1.90 does
        // not expose its handle, so use ToolHelp and fail closed if the thread is ambiguous.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut entry = THREADENTRY32::default();
        let size = std::mem::size_of_val(&entry) as u32;
        entry.dwSize = size;
        let mut found = None;
        let mut ok = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
        while ok != 0 {
            if entry.th32OwnerProcessID == pid && found.replace(entry.th32ThreadID).is_some() {
                return Err(io::Error::other("suspended child has multiple threads"));
            }
            entry.dwSize = size;
            ok = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
            return Err(error);
        }
        let id = found
            .ok_or_else(|| io::Error::other("suspended child's initial thread was not found"))?;
        let handle = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, id) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    pub(super) fn spawn_suspended(
        cmd: &mut Command,
        silent_breakaway: bool,
    ) -> io::Result<(std::process::Child, Job)> {
        let mut active = ACTIVE_JOBS.lock().unwrap();
        let jobs = active.as_mut().ok_or_else(|| io::Error::other("application is exiting"))?;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let job = Job::new(silent_breakaway)?;
        let mut child = cmd.spawn()?;
        if let Err(error) = job.attach_and_resume(child.as_raw_handle(), child.id()) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        jobs.retain(|job| job.strong_count() > 0);
        jobs.push(Arc::downgrade(&job.0));
        Ok((child, job))
    }

    pub(crate) struct Child {
        inner: std::process::Child,
        pub(crate) stdout: Option<tokio::process::ChildStdout>,
        pub(crate) stderr: Option<tokio::process::ChildStderr>,
    }

    impl Child {
        pub(super) fn new(mut inner: std::process::Child) -> io::Result<Self> {
            Ok(Self {
                stdout: inner
                    .stdout
                    .take()
                    .map(tokio::process::ChildStdout::from_std)
                    .transpose()?,
                stderr: inner
                    .stderr
                    .take()
                    .map(tokio::process::ChildStderr::from_std)
                    .transpose()?,
                inner,
            })
        }

        pub(crate) fn try_wait(&mut self) -> io::Result<Option<std::process::ExitStatus>> {
            self.inner.try_wait()
        }

        pub(crate) async fn wait(&mut self) -> io::Result<std::process::ExitStatus> {
            loop {
                if let Some(status) = self.try_wait()? {
                    return Ok(status);
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }

        pub(super) async fn kill(&mut self) -> io::Result<()> {
            if self.try_wait()?.is_none() {
                self.inner.kill()?;
                self.wait().await?;
            }
            Ok(())
        }
    }

    pub(crate) fn run_probe(mut cmd: Command, timeout: Duration) -> io::Result<Output> {
        // Files let both streams drain throughout the synchronous probe without pipe buffer limits.
        let mut stdout = tempfile::tempfile()?;
        let mut stderr = tempfile::tempfile()?;
        cmd.stdout(Stdio::from(stdout.try_clone()?))
            .stderr(Stdio::from(stderr.try_clone()?));
        let (mut child, job) = spawn_suspended(&mut cmd, false)?;
        let deadline = Instant::now() + timeout;
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if Instant::now() >= deadline {
                drop(job);
                let _ = child.wait();
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "tool probe timed out",
                ));
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        drop(job);
        stdout.rewind()?;
        stderr.rewind()?;
        let mut out = Vec::new();
        let mut err = Vec::new();
        stdout.read_to_end(&mut out)?;
        stderr.read_to_end(&mut err)?;
        Ok(Output {
            status,
            stdout: out,
            stderr: err,
        })
    }
}

use super::{CredentialError, MAX_LOCAL_PLAIN_BYTES};
#[cfg(windows)]
use super::MAX_WINDOWS_ENVELOPE_BYTES;
#[cfg(windows)]
use crate::state::persistence::{rename_with_retry, retry_windows_file_op};
use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{compiler_fence, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub(crate) fn zeroize_bytes(buf: &mut Vec<u8>) {
    for b in buf.iter_mut() {
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    compiler_fence(Ordering::SeqCst);
    buf.clear();
}

pub(crate) fn zeroize_string(s: &mut String) {
    // SAFETY: zeroing UTF-8 bytes then clearing immediately leaves `s` empty and valid UTF-8.
    unsafe {
        zeroize_bytes(s.as_mut_vec());
    }
}

struct TempFileCleanup(Option<PathBuf>);

impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn validate_parent_dir(path: &Path, create_if_missing: bool) -> Result<&Path, CredentialError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| CredentialError::Io("credential file path has no parent directory".into()))?;

    let existed_as_dir = match std::fs::symlink_metadata(parent) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(CredentialError::SymlinkRejected(
                    "credential parent directory is a symlink".into(),
                ));
            }
            if !meta.is_dir() {
                return Err(CredentialError::Io(
                    "credential parent path is not a directory".into(),
                ));
            }
            true
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if !create_if_missing {
                return Ok(parent);
            }
            false
        }
        Err(err) => {
            return Err(CredentialError::Io(format!(
                "unable to inspect credential parent directory: {err}"
            )));
        }
    };

    if create_if_missing {
        if !existed_as_dir {
            std::fs::create_dir_all(parent).map_err(|err| {
                CredentialError::Io(format!("unable to create credential dir: {err}"))
            })?;
            let meta = std::fs::symlink_metadata(parent).map_err(|err| {
                CredentialError::Io(format!(
                    "unable to inspect credential parent directory: {err}"
                ))
            })?;
            if meta.file_type().is_symlink() {
                return Err(CredentialError::SymlinkRejected(
                    "credential parent directory is a symlink".into(),
                ));
            }
            if !meta.is_dir() {
                return Err(CredentialError::Io(
                    "credential parent path is not a directory".into(),
                ));
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700)).map_err(
                |err| CredentialError::Io(format!("unable to set 0700 on credential dir: {err}")),
            )?;
        }
    }

    Ok(parent)
}

fn check_target_not_symlink(path: &Path) -> Result<(), CredentialError> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(CredentialError::SymlinkRejected(
            "refusing symlinked credentials.json".into(),
        )),
        Ok(_) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(CredentialError::Io(format!(
            "unable to inspect credentials.json: {err}"
        ))),
    }
}

fn make_temp_path(parent: &Path) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let rand_hex = &Uuid::new_v4().simple().to_string()[..8];
    parent.join(format!(
        ".credentials-{}-{nanos}-{rand_hex}.tmp",
        std::process::id()
    ))
}

#[cfg(unix)]
fn fsync_dir(dir: &Path) {
    if let Ok(file) = std::fs::File::open(dir) {
        let _ = file.sync_all();
    }
}

#[cfg(unix)]
pub(crate) fn read_local_credentials(
    path: &Path,
    _is_isolated_root: bool,
) -> Result<Option<BTreeMap<String, String>>, CredentialError> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    let _ = validate_parent_dir(path, false)?;

    let mut file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
    {
        Ok(f) => f,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) if err.raw_os_error() == Some(libc::ELOOP) => {
            return Err(CredentialError::SymlinkRejected(
                "credentials.json is a symlink".into(),
            ));
        }
        Err(err) => {
            return Err(CredentialError::Io(format!(
                "unable to open credentials.json: {err}"
            )));
        }
    };

    let meta = file
        .metadata()
        .map_err(|err| CredentialError::Io(format!("unable to stat credentials.json: {err}")))?;
    if !meta.is_file() {
        return Err(CredentialError::InsecurePermissions(
            "credentials.json is not a regular file".into(),
        ));
    }
    let current_uid = unsafe { libc::geteuid() };
    if meta.uid() != current_uid {
        return Err(CredentialError::InsecurePermissions(
            "credentials.json owner does not match current user".into(),
        ));
    }
    if (meta.mode() & 0o077) != 0 {
        return Err(CredentialError::InsecurePermissions(
            "credentials.json must have 0600 permissions (no group/world access)".into(),
        ));
    }
    if meta.len() > MAX_LOCAL_PLAIN_BYTES as u64 {
        return Err(CredentialError::Io(
            "credentials.json exceeds 64 KiB limit".into(),
        ));
    }

    let mut buf = Vec::new();
    let read_res = (&mut file)
        .take((MAX_LOCAL_PLAIN_BYTES + 1) as u64)
        .read_to_end(&mut buf);
    if let Err(err) = read_res {
        zeroize_bytes(&mut buf);
        return Err(CredentialError::Io(format!(
            "unable to read credentials.json: {err}"
        )));
    }
    if buf.is_empty() || buf.len() > MAX_LOCAL_PLAIN_BYTES {
        zeroize_bytes(&mut buf);
        return Err(CredentialError::Io(
            "credentials.json is empty or exceeds 64 KiB limit".into(),
        ));
    }

    let parsed = serde_json::from_slice::<BTreeMap<String, String>>(&buf);
    zeroize_bytes(&mut buf);
    parsed
        .map(Some)
        .map_err(|_| CredentialError::Io("invalid credentials.json format".into()))
}

#[cfg(unix)]
pub(crate) fn write_local_credentials(
    path: &Path,
    map: &BTreeMap<String, String>,
    _is_isolated_root: bool,
) -> Result<(), CredentialError> {
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::io::AsRawFd;

    let parent = validate_parent_dir(path, true)?;
    check_target_not_symlink(path)?;

    if map.is_empty() {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(CredentialError::Io(format!(
                    "unable to remove empty credentials.json: {err}"
                )));
            }
        }
        fsync_dir(parent);
        return Ok(());
    }

    let mut bytes = serde_json::to_vec_pretty(map)
        .map_err(|_| CredentialError::Io("unable to serialize credentials.json".into()))?;
    bytes.push(b'\n');
    if bytes.len() > MAX_LOCAL_PLAIN_BYTES {
        zeroize_bytes(&mut bytes);
        return Err(CredentialError::Io(
            "credentials.json exceeds 64 KiB limit".into(),
        ));
    }

    let tmp_path = make_temp_path(parent);
    let mut cleanup = TempFileCleanup(Some(tmp_path.clone()));

    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&tmp_path)
        .map_err(|err| {
            zeroize_bytes(&mut bytes);
            CredentialError::Io(format!("unable to create temporary credential file: {err}"))
        })?;

    if unsafe { libc::fchmod(file.as_raw_fd(), 0o600) } != 0 {
        let err = std::io::Error::last_os_error();
        zeroize_bytes(&mut bytes);
        return Err(CredentialError::Io(format!(
            "unable to enforce 0600 on temporary credential file: {err}"
        )));
    }

    let write_res = (|| -> std::io::Result<()> {
        file.write_all(&bytes)?;
        file.sync_all()
    })();
    drop(file);
    zeroize_bytes(&mut bytes);
    write_res.map_err(|err| {
        CredentialError::Io(format!("unable to write temporary credential file: {err}"))
    })?;

    std::fs::rename(&tmp_path, path)
        .map_err(|err| CredentialError::Io(format!("unable to replace credentials.json: {err}")))?;
    cleanup.0 = None;
    fsync_dir(parent);
    Ok(())
}

#[cfg(windows)]
#[derive(serde::Serialize, serde::Deserialize)]
struct DpapiEnvelope {
    version: u32,
    scheme: String,
    ciphertext: String,
}

#[cfg(windows)]
const DPAPI_SCHEME_USER_V1: &str = "dpapi-user-v1";
#[cfg(windows)]
const DPAPI_SCHEME_MACHINE_ISOLATED_V1: &str = "dpapi-machine-isolated-v1";

#[cfg(windows)]
struct DpapiBlobGuard {
    blob: windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB,
    zeroize_on_drop: bool,
}

#[cfg(windows)]
impl Drop for DpapiBlobGuard {
    fn drop(&mut self) {
        if !self.blob.pbData.is_null() {
            if self.zeroize_on_drop && self.blob.cbData > 0 {
                unsafe {
                    for i in 0..(self.blob.cbData as usize) {
                        std::ptr::write_volatile(self.blob.pbData.add(i), 0);
                    }
                    compiler_fence(Ordering::SeqCst);
                }
            }
            unsafe {
                let _ = windows::Win32::Foundation::LocalFree(Some(
                    windows::Win32::Foundation::HLOCAL(self.blob.pbData.cast()),
                ));
            }
            self.blob.pbData = std::ptr::null_mut();
            self.blob.cbData = 0;
        }
    }
}

#[cfg(windows)]
fn is_user_dpapi_unavailable(err: &windows::core::Error) -> bool {
    use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_NO_SUCH_LOGON_SESSION};

    // [FORK-FIX]: a noninteractive session may lack the logon session for CurrentUser DPAPI.
    let code = err.code();
    code == ERROR_ACCESS_DENIED.to_hresult()
        || code.0 as u32 == ERROR_ACCESS_DENIED.0
        || code == ERROR_NO_SUCH_LOGON_SESSION.to_hresult()
}

#[cfg(windows)]
fn dpapi_protect_with_flags(
    plain: &[u8],
    flags: u32,
) -> Result<Vec<u8>, windows::core::Error> {
    use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr().cast_mut(),
    };
    let mut out_guard = DpapiBlobGuard {
        blob: CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        },
        zeroize_on_drop: false,
    };

    unsafe {
        CryptProtectData(
            &in_blob,
            None,
            None,
            None,
            None,
            flags,
            &mut out_guard.blob,
        )
    }?;

    if out_guard.blob.pbData.is_null() || out_guard.blob.cbData == 0 {
        return Err(windows::core::Error::from_hresult(
            windows::core::HRESULT(0x8000_4005u32 as i32),
        ));
    }

    let cipher = unsafe {
        std::slice::from_raw_parts(out_guard.blob.pbData, out_guard.blob.cbData as usize)
    }
    .to_vec();
    Ok(cipher)
}

#[cfg(windows)]
fn dpapi_protect(
    plain: &[u8],
    is_isolated_root: bool,
) -> Result<(Vec<u8>, &'static str), CredentialError> {
    use windows::Win32::Security::Cryptography::{
        CRYPTPROTECT_LOCAL_MACHINE, CRYPTPROTECT_UI_FORBIDDEN,
    };

    if plain.is_empty() || plain.len() > MAX_LOCAL_PLAIN_BYTES {
        return Err(CredentialError::Dpapi(
            "plaintext size out of bounds for DPAPI protection".into(),
        ));
    }

    match dpapi_protect_with_flags(plain, CRYPTPROTECT_UI_FORBIDDEN) {
        Ok(cipher) => Ok((cipher, DPAPI_SCHEME_USER_V1)),
        Err(err) if is_isolated_root && is_user_dpapi_unavailable(&err) => {
            let cipher = dpapi_protect_with_flags(
                plain,
                CRYPTPROTECT_UI_FORBIDDEN | CRYPTPROTECT_LOCAL_MACHINE,
            )
            .map_err(|fallback_err| {
                CredentialError::Dpapi(format!(
                    "CryptProtectData isolated fallback failed (0x{:08x})",
                    fallback_err.code().0 as u32
                ))
            })?;
            Ok((cipher, DPAPI_SCHEME_MACHINE_ISOLATED_V1))
        }
        Err(err) => Err(CredentialError::Dpapi(format!(
            "CryptProtectData failed (0x{:08x})",
            err.code().0 as u32
        ))),
    }
}

#[cfg(windows)]
fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, CredentialError> {
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if cipher.is_empty() || cipher.len() > MAX_WINDOWS_ENVELOPE_BYTES {
        return Err(CredentialError::Dpapi(
            "ciphertext size out of bounds for DPAPI unprotection".into(),
        ));
    }

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: cipher.len() as u32,
        pbData: cipher.as_ptr().cast_mut(),
    };
    let mut out_guard = DpapiBlobGuard {
        blob: CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        },
        zeroize_on_drop: true,
    };

    unsafe {
        CryptUnprotectData(
            &in_blob,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_guard.blob,
        )
    }
    .map_err(|err| {
        CredentialError::Dpapi(format!(
            "CryptUnprotectData failed (0x{:08x})",
            err.code().0 as u32
        ))
    })?;

    if out_guard.blob.pbData.is_null()
        || out_guard.blob.cbData == 0
        || out_guard.blob.cbData as usize > MAX_LOCAL_PLAIN_BYTES
    {
        return Err(CredentialError::Dpapi(
            "CryptUnprotectData returned invalid plaintext size".into(),
        ));
    }

    let plain = unsafe {
        std::slice::from_raw_parts(out_guard.blob.pbData, out_guard.blob.cbData as usize)
    }
    .to_vec();
    Ok(plain)
}

#[cfg(windows)]
pub(crate) fn read_local_credentials(
    path: &Path,
    is_isolated_root: bool,
) -> Result<Option<BTreeMap<String, String>>, CredentialError> {
    use base64::Engine;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    let _ = validate_parent_dir(path, false)?;

    // [FORK-FIX]: inspect the opened file itself before reading, including its reparse attributes.
    let file = match retry_windows_file_op(|| {
        OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
    }) {
        Ok(f) => f,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(CredentialError::Io(format!(
                "unable to open credentials.json: {err}"
            )));
        }
    };

    let meta = file
        .metadata()
        .map_err(|err| CredentialError::Io(format!("unable to stat credentials.json: {err}")))?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(CredentialError::SymlinkRejected(
            "credentials.json is a reparse point".into(),
        ));
    }
    if !meta.is_file() {
        return Err(CredentialError::InsecurePermissions(
            "credentials.json is not a regular file".into(),
        ));
    }
    if meta.len() > MAX_WINDOWS_ENVELOPE_BYTES as u64 {
        return Err(CredentialError::Io(
            "credentials.json exceeds 128 KiB envelope limit".into(),
        ));
    }

    let mut raw = Vec::new();
    file.take((MAX_WINDOWS_ENVELOPE_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|err| CredentialError::Io(format!("unable to read credentials.json: {err}")))?;
    if raw.is_empty() || raw.len() > MAX_WINDOWS_ENVELOPE_BYTES {
        return Err(CredentialError::Io(
            "credentials.json is empty or exceeds size limit".into(),
        ));
    }

    let envelope: DpapiEnvelope = serde_json::from_slice(&raw)
        .map_err(|_| CredentialError::Dpapi("invalid DPAPI credentials envelope".into()))?;
    if envelope.version != 1 {
        return Err(CredentialError::Dpapi(
            "unsupported DPAPI credentials envelope version".into(),
        ));
    }
    match envelope.scheme.as_str() {
        DPAPI_SCHEME_USER_V1 => {}
        DPAPI_SCHEME_MACHINE_ISOLATED_V1 => {
            if !is_isolated_root {
                return Err(CredentialError::Dpapi(
                    "refusing machine-isolated DPAPI envelope in non-isolated workspace".into(),
                ));
            }
        }
        _ => {
            return Err(CredentialError::Dpapi(
                "unsupported DPAPI credentials envelope scheme".into(),
            ));
        }
    }

    let cipher = base64::engine::general_purpose::STANDARD
        .decode(envelope.ciphertext.trim())
        .map_err(|_| CredentialError::Dpapi("invalid base64 DPAPI payload".into()))?;

    let mut plain = dpapi_unprotect(&cipher)?;
    let parsed = serde_json::from_slice::<BTreeMap<String, String>>(&plain);
    zeroize_bytes(&mut plain);
    parsed
        .map(Some)
        .map_err(|_| CredentialError::Dpapi("invalid decrypted credentials payload".into()))
}

#[cfg(windows)]
pub(crate) fn write_local_credentials(
    path: &Path,
    map: &BTreeMap<String, String>,
    is_isolated_root: bool,
) -> Result<(), CredentialError> {
    use base64::Engine;

    let parent = validate_parent_dir(path, true)?;
    check_target_not_symlink(path)?;

    if map.is_empty() {
        match retry_windows_file_op(|| std::fs::remove_file(path)) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(CredentialError::Io(format!(
                    "unable to remove empty credentials.json: {err}"
                )));
            }
        }
        return Ok(());
    }

    let mut plain = serde_json::to_vec_pretty(map)
        .map_err(|_| CredentialError::Io("unable to serialize credentials".into()))?;
    plain.push(b'\n');
    if plain.len() > MAX_LOCAL_PLAIN_BYTES {
        zeroize_bytes(&mut plain);
        return Err(CredentialError::Io(
            "credentials payload exceeds 64 KiB limit".into(),
        ));
    }

    let cipher_res = dpapi_protect(&plain, is_isolated_root);
    zeroize_bytes(&mut plain);
    let (cipher, scheme) = cipher_res?;

    let envelope = DpapiEnvelope {
        version: 1,
        scheme: scheme.to_string(),
        ciphertext: base64::engine::general_purpose::STANDARD.encode(&cipher),
    };
    let mut encoded = serde_json::to_vec_pretty(&envelope)
        .map_err(|_| CredentialError::Io("unable to serialize DPAPI envelope".into()))?;
    encoded.push(b'\n');
    // [FORK-FIX]: enforce the same envelope limit before replacing the readable copy.
    if encoded.len() > MAX_WINDOWS_ENVELOPE_BYTES {
        return Err(CredentialError::Io(
            "credentials.json exceeds 128 KiB envelope limit".into(),
        ));
    }

    let tmp_path = make_temp_path(parent);
    let mut cleanup = TempFileCleanup(None);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|err| {
            CredentialError::Io(format!("unable to create temporary credential file: {err}"))
        })?;
    cleanup.0 = Some(tmp_path.clone());

    file.write_all(&encoded)
        .and_then(|()| file.sync_all())
        .map_err(|err| {
            CredentialError::Io(format!("unable to write temporary credential file: {err}"))
        })?;
    drop(file);

    rename_with_retry(&tmp_path, path)
        .map_err(|err| CredentialError::Io(format!("unable to replace credentials.json: {err}")))?;
    cleanup.0 = None;
    Ok(())
}

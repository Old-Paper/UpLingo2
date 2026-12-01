use serde::Serialize;

pub const PERSONALIZE_SUBKEY: &str =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";
pub const APPS_USE_LIGHT_THEME_VALUE: &str = "AppsUseLightTheme";
pub const WINDOWS_THEME_SOURCE: &str = "windows-registry";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowsTrayTheme {
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemThemeChangedEvent {
    pub theme: WindowsTrayTheme,
    pub source: String,
}

/// Parses a Windows registry `REG_DWORD` value for `AppsUseLightTheme`.
///
/// Windows defaults to Light (`1`) when the key/value is missing, malformed,
/// or not a 4-byte `REG_DWORD`. Only `0` maps to `WindowsTrayTheme::Dark`;
/// any non-zero `REG_DWORD` maps to `WindowsTrayTheme::Light`.
pub fn parse_apps_use_light_theme_dword(
    reg_type: Option<u32>,
    data: Option<&[u8]>,
) -> WindowsTrayTheme {
    const REG_DWORD_TYPE: u32 = 4;
    match (reg_type, data) {
        (Some(REG_DWORD_TYPE), Some(bytes)) if bytes.len() == 4 => {
            let value = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
            if value == 0 {
                WindowsTrayTheme::Dark
            } else {
                WindowsTrayTheme::Light
            }
        }
        _ => WindowsTrayTheme::Light,
    }
}

/// Returns the compiled-in 32x32 RGBA tray icon matching the resolved Windows theme.
pub fn tray_icon_for_theme(theme: WindowsTrayTheme) -> tauri::image::Image<'static> {
    match theme {
        WindowsTrayTheme::Light => tauri::include_image!("icons/tray-win-light.png"),
        WindowsTrayTheme::Dark => tauri::include_image!("icons/tray-win-dark.png"),
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::{
        parse_apps_use_light_theme_dword, tray_icon_for_theme, SystemThemeChangedEvent,
        WindowsTrayTheme, APPS_USE_LIGHT_THEME_VALUE, PERSONALIZE_SUBKEY, WINDOWS_THEME_SOURCE,
    };
    use crate::commands::EVENT_SYSTEM_THEME_CHANGED;
    use crate::tray::TRAY_ID;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use tauri::{AppHandle, Emitter, Runtime};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, RegQueryValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_NOTIFY, KEY_QUERY_VALUE, REG_NOTIFY_CHANGE_LAST_SET, REG_VALUE_TYPE,
    };
    use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject, INFINITE};

    struct HKeyGuard(HKEY);

    impl Drop for HKeyGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn to_wide_null(input: &str) -> Vec<u16> {
        input.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub(crate) fn read_apps_use_light_theme_from_hkey(hkey: HKEY) -> WindowsTrayTheme {
        let value_wide = to_wide_null(APPS_USE_LIGHT_THEME_VALUE);
        let mut reg_type = REG_VALUE_TYPE::default();
        let mut buf = [0u8; 4];
        let mut cb_data: u32 = 4;
        let err = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR::from_raw(value_wide.as_ptr()),
                None,
                Some(&mut reg_type),
                Some(buf.as_mut_ptr()),
                Some(&mut cb_data),
            )
        };
        if err != ERROR_SUCCESS {
            return WindowsTrayTheme::Light;
        }
        let byte_len = usize::try_from(cb_data).unwrap_or(0).min(buf.len());
        parse_apps_use_light_theme_dword(Some(reg_type.0), Some(&buf[..byte_len]))
    }

    pub fn read_apps_use_light_theme_at(subkey: &str) -> WindowsTrayTheme {
        let subkey_wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        let err = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR::from_raw(subkey_wide.as_ptr()),
                None,
                KEY_QUERY_VALUE,
                &mut hkey,
            )
        };
        if err != ERROR_SUCCESS {
            return WindowsTrayTheme::Light;
        }
        let guard = HKeyGuard(hkey);
        read_apps_use_light_theme_from_hkey(guard.0)
    }

    pub fn read_apps_use_light_theme() -> WindowsTrayTheme {
        read_apps_use_light_theme_at(PERSONALIZE_SUBKEY)
    }

    pub fn spawn_windows_theme_watcher<R: Runtime>(
        app: AppHandle<R>,
        initial_theme: WindowsTrayTheme,
    ) {
        let _ = std::thread::Builder::new()
            .name("inchwise-win-theme-watcher".to_string())
            .spawn(move || {
                watch_apps_use_light_theme(PERSONALIZE_SUBKEY, initial_theme, INFINITE, |theme| {
                    apply_theme_update(&app, theme);
                });
            });
    }

    // [FORK-FIX]: Keep an auto-reset event armed while reading and applying the theme.
    pub(super) fn watch_apps_use_light_theme(
        subkey: &str,
        mut last_theme: WindowsTrayTheme,
        wait_ms: u32,
        mut on_change: impl FnMut(WindowsTrayTheme),
    ) {
        let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
        if event.is_null() {
            return;
        }
        let event = unsafe { OwnedHandle::from_raw_handle(event) };
        let subkey_wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        let open_err = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR::from_raw(subkey_wide.as_ptr()),
                None,
                KEY_QUERY_VALUE | KEY_NOTIFY,
                &mut hkey,
            )
        };
        if open_err != ERROR_SUCCESS {
            return;
        }
        let guard = HKeyGuard(hkey);

        loop {
            let notify_err = unsafe {
                RegNotifyChangeKeyValue(
                    guard.0,
                    false,
                    REG_NOTIFY_CHANGE_LAST_SET,
                    Some(HANDLE(event.as_raw_handle())),
                    true,
                )
            };
            if notify_err != ERROR_SUCCESS {
                break;
            }
            let next_theme = read_apps_use_light_theme_from_hkey(guard.0);
            if next_theme != last_theme {
                last_theme = next_theme;
                on_change(next_theme);
            }
            if unsafe { WaitForSingleObject(event.as_raw_handle(), wait_ms) } != WAIT_OBJECT_0 {
                break;
            }
        }
    }

    fn apply_theme_update<R: Runtime>(app: &AppHandle<R>, next_theme: WindowsTrayTheme) {
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_icon(Some(tray_icon_for_theme(next_theme)));
        }
        let _ = app.emit(
            EVENT_SYSTEM_THEME_CHANGED,
            SystemThemeChangedEvent {
                theme: next_theme,
                source: WINDOWS_THEME_SOURCE.to_string(),
            },
        );
    }
}

#[cfg(target_os = "windows")]
pub use windows_impl::{
    read_apps_use_light_theme, read_apps_use_light_theme_at, spawn_windows_theme_watcher,
};

// [FORK-FIX]: Keep theme tests in a dedicated module.
#[cfg(test)]
mod tests;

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
                // [FORK-FIX]: Keep an auto-reset event armed while reading and applying the theme.
                let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
                if event.is_null() {
                    return;
                }
                let event = unsafe { OwnedHandle::from_raw_handle(event) };
                let subkey_wide = to_wide_null(PERSONALIZE_SUBKEY);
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
                let mut last_theme = initial_theme;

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
                        apply_theme_update(&app, next_theme);
                    }
                    if unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } != WAIT_OBJECT_0 {
                        break;
                    }
                }
            });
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

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    const TRAY_WIN_LIGHT_PNG: &[u8] = include_bytes!("../../icons/tray-win-light.png");
    const TRAY_WIN_DARK_PNG: &[u8] = include_bytes!("../../icons/tray-win-dark.png");

    fn parse_png_ihdr(bytes: &[u8]) -> (u32, u32, u8, u8) {
        assert!(bytes.len() >= 26, "PNG too short");
        assert_eq!(&bytes[..8], PNG_MAGIC, "invalid PNG signature");
        assert_eq!(&bytes[12..16], b"IHDR", "missing IHDR chunk");
        let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        let bit_depth = bytes[24];
        let color_type = bytes[25];
        (width, height, bit_depth, color_type)
    }

    #[test]
    fn parse_apps_use_light_theme_dword_handles_all_cases() {
        // Missing value/type defaults to Light (Windows default = 1)
        assert_eq!(
            parse_apps_use_light_theme_dword(None, None),
            WindowsTrayTheme::Light
        );
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), None),
            WindowsTrayTheme::Light
        );
        assert_eq!(
            parse_apps_use_light_theme_dword(None, Some(&0u32.to_le_bytes())),
            WindowsTrayTheme::Light
        );

        // REG_DWORD 0 -> Dark
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), Some(&0u32.to_le_bytes())),
            WindowsTrayTheme::Dark
        );

        // REG_DWORD 1 and any non-zero value -> Light
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), Some(&1u32.to_le_bytes())),
            WindowsTrayTheme::Light
        );
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), Some(&2u32.to_le_bytes())),
            WindowsTrayTheme::Light
        );
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), Some(&u32::MAX.to_le_bytes())),
            WindowsTrayTheme::Light
        );

        // Wrong registry type (e.g. REG_SZ = 1) or truncated bytes -> Light fallback
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(1), Some(&0u32.to_le_bytes())),
            WindowsTrayTheme::Light
        );
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), Some(&[0, 0, 0])),
            WindowsTrayTheme::Light
        );
        assert_eq!(
            parse_apps_use_light_theme_dword(Some(4), Some(&[])),
            WindowsTrayTheme::Light
        );
    }

    #[test]
    fn tray_win_light_and_dark_icons_are_32x32_rgba_and_distinct() {
        assert_eq!(parse_png_ihdr(TRAY_WIN_LIGHT_PNG), (32, 32, 8, 6));
        assert_eq!(parse_png_ihdr(TRAY_WIN_DARK_PNG), (32, 32, 8, 6));
        assert_ne!(TRAY_WIN_LIGHT_PNG, TRAY_WIN_DARK_PNG);

        let light_img = tray_icon_for_theme(WindowsTrayTheme::Light);
        let dark_img = tray_icon_for_theme(WindowsTrayTheme::Dark);
        assert_eq!((light_img.width(), light_img.height()), (32, 32));
        assert_eq!((dark_img.width(), dark_img.height()), (32, 32));
        assert_ne!(light_img.rgba(), dark_img.rgba());

        // Verify transparent background and dark vs light foreground ink luminance
        fn rgba_stats(rgba: &[u8]) -> (usize, u32) {
            let mut transparent_count = 0usize;
            let mut opaque_count = 0u32;
            let mut luma_sum = 0u32;
            for &[r, g, b, a] in rgba.as_chunks::<4>().0 {
                if a == 0 {
                    transparent_count += 1;
                } else if a > 200 {
                    opaque_count += 1;
                    luma_sum += (u32::from(r) + u32::from(g) + u32::from(b)) / 3;
                }
            }
            (transparent_count, luma_sum / opaque_count.max(1))
        }

        let (light_transparent, light_avg_luma) = rgba_stats(light_img.rgba());
        let (dark_transparent, dark_avg_luma) = rgba_stats(dark_img.rgba());
        assert!(light_transparent > 400);
        assert!(dark_transparent > 400);
        assert!(
            light_avg_luma < 90,
            "Light taskbar tray icon should use dark ink, got avg luma {light_avg_luma}"
        );
        assert!(
            dark_avg_luma > 180,
            "Dark taskbar tray icon should use light ink, got avg luma {dark_avg_luma}"
        );
    }

    #[test]
    fn system_theme_changed_event_serializes_expected_json() {
        let ev = SystemThemeChangedEvent {
            theme: WindowsTrayTheme::Dark,
            source: WINDOWS_THEME_SOURCE.to_string(),
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["theme"], "dark");
        assert_eq!(json["source"], "windows-registry");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_registry_read_and_missing_fallback_in_isolated_hkcu_key() {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::ERROR_SUCCESS;
        use windows::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyW, RegDeleteTreeW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
            REG_DWORD, REG_SZ,
        };

        struct TempRegKeyCleanup {
            subkey: String,
        }
        impl Drop for TempRegKeyCleanup {
            fn drop(&mut self) {
                let wide: Vec<u16> = self.subkey.encode_utf16().chain(std::iter::once(0)).collect();
                unsafe {
                    let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR::from_raw(wide.as_ptr()));
                }
            }
        }

        let subkey = format!("Software\\Inchwise\\TestTheme_{}", std::process::id());
        let _cleanup = TempRegKeyCleanup {
            subkey: subkey.clone(),
        };

        // 1. Key does not exist yet -> defaults to Light
        assert_eq!(read_apps_use_light_theme_at(&subkey), WindowsTrayTheme::Light);

        // 2. Create key without AppsUseLightTheme value -> defaults to Light
        let subkey_wide: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let mut hkey = HKEY::default();
        let create_err = unsafe {
            RegCreateKeyW(
                HKEY_CURRENT_USER,
                PCWSTR::from_raw(subkey_wide.as_ptr()),
                &mut hkey,
            )
        };
        assert_eq!(create_err, ERROR_SUCCESS);
        assert_eq!(read_apps_use_light_theme_at(&subkey), WindowsTrayTheme::Light);

        let value_wide: Vec<u16> = APPS_USE_LIGHT_THEME_VALUE
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        // 3. Write REG_DWORD 0 -> Dark
        let zero = 0u32.to_le_bytes();
        let set_err = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR::from_raw(value_wide.as_ptr()),
                None,
                REG_DWORD,
                Some(&zero),
            )
        };
        assert_eq!(set_err, ERROR_SUCCESS);
        assert_eq!(read_apps_use_light_theme_at(&subkey), WindowsTrayTheme::Dark);

        // 4. Write REG_DWORD 1 -> Light
        let one = 1u32.to_le_bytes();
        let set_err = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR::from_raw(value_wide.as_ptr()),
                None,
                REG_DWORD,
                Some(&one),
            )
        };
        assert_eq!(set_err, ERROR_SUCCESS);
        assert_eq!(read_apps_use_light_theme_at(&subkey), WindowsTrayTheme::Light);

        // 5. Write non-DWORD REG_SZ "0" -> safe fallback to Light
        let str_zero = [b'0', 0, 0, 0];
        let set_err = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR::from_raw(value_wide.as_ptr()),
                None,
                REG_SZ,
                Some(&str_zero),
            )
        };
        assert_eq!(set_err, ERROR_SUCCESS);
        assert_eq!(read_apps_use_light_theme_at(&subkey), WindowsTrayTheme::Light);

        unsafe {
            let _ = RegCloseKey(hkey);
        }
    }
}

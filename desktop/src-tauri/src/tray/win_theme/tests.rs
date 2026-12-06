use super::*;

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const TRAY_WIN_LIGHT_PNG: &[u8] = include_bytes!("../../../icons/tray-win-light.png");
const TRAY_WIN_DARK_PNG: &[u8] = include_bytes!("../../../icons/tray-win-dark.png");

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

    // [FORK-FIX]: Exercise the production notification loop on the temporary key.
    let (changed, changes) = std::sync::mpsc::channel();
    let watch_key = subkey.clone();
    let watcher = std::thread::spawn(move || {
        super::windows_impl::watch_apps_use_light_theme(
            &watch_key,
            WindowsTrayTheme::Dark,
            5000,
            |theme| {
                let _ = changed.send(theme);
            },
        );
    });
    let wait_for_theme = |theme| {
        assert_eq!(
            changes.recv_timeout(std::time::Duration::from_secs(4)),
            Ok(theme),
        );
    };
    wait_for_theme(WindowsTrayTheme::Light);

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
    wait_for_theme(WindowsTrayTheme::Dark);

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
    wait_for_theme(WindowsTrayTheme::Light);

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
    drop(_cleanup);
    watcher.join().unwrap();
}

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};
#[cfg(not(target_os = "windows"))]
use tauri_plugin_positioner::{Position, WindowExt};

#[cfg(target_os = "windows")]
mod win_popup;

pub mod win_theme;

pub use crate::commands::{EVENT_SYSTEM_THEME_CHANGED, EVENT_TRAY_NAVIGATE_ACCOUNT};
pub use win_theme::{tray_icon_for_theme, SystemThemeChangedEvent, WindowsTrayTheme};
pub const TRAY_ID: &str = "main-tray";
pub const TRAY_WINDOW_LABEL: &str = "tray-card";
pub const MAIN_WINDOW_LABEL: &str = "main";
pub const EVENT_TRAY_OPENED: &str = "tray://opened";
pub const EVENT_TRAY_CLOSED: &str = "tray://closed";
pub const TRAY_DEBOUNCE_WINDOW: Duration = Duration::from_millis(250);

#[cfg(target_os = "windows")]
static EXITING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayNavigateAccountPayload {
    pub brand: Option<String>,
    pub platform: Option<String>,
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayClickAction {
    Show,
    Hide,
    IgnoreDebounced,
    Noop,
}

#[derive(Debug, Default)]
pub struct TrayDebounceGuard {
    last_focus_lost_at: Option<Instant>,
    debounce_window: Duration,
}

impl TrayDebounceGuard {
    pub fn new(debounce_window: Duration) -> Self {
        Self {
            last_focus_lost_at: None,
            debounce_window,
        }
    }

    pub fn on_focus_lost(&mut self, now: Instant) {
        self.last_focus_lost_at = Some(now);
    }

    /// Only arm the anti-reopen debounce when focus was lost while the pointer was
    /// actually over the tray icon (matching native macOS FollowerStatusItemController:202).
    /// Dismissing by clicking elsewhere must NOT swallow a quick subsequent click to reopen.
    pub fn on_focus_lost_with_origin(&mut self, now: Instant, pointer_over_tray: bool) {
        if pointer_over_tray {
            self.last_focus_lost_at = Some(now);
        } else {
            self.last_focus_lost_at = None;
        }
    }

    pub fn on_tray_event(
        &mut self,
        is_left_click_up: bool,
        is_visible: bool,
        now: Instant,
    ) -> TrayClickAction {
        if !is_left_click_up {
            return TrayClickAction::Noop;
        }
        self.on_left_click_up(is_visible, now)
    }

    pub fn on_left_click_up(&mut self, is_visible: bool, now: Instant) -> TrayClickAction {
        if is_visible {
            self.last_focus_lost_at = None;
            return TrayClickAction::Hide;
        }
        if let Some(prev) = self.last_focus_lost_at {
            if now.saturating_duration_since(prev) < self.debounce_window {
                self.last_focus_lost_at = None;
                return TrayClickAction::IgnoreDebounced;
            }
        }
        self.last_focus_lost_at = None;
        TrayClickAction::Show
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainCloseAction {
    Hide,
    ExitFullscreen,
    KeepOpen,
}

/// Conservative macOS main-window close policy:
/// - `Ok(false)` (normal desktop window): hide immediately so Dock Reopen / tray brings it back.
/// - `Ok(true)` (native macOS fullscreen): exit fullscreen only — never call `hide()` mid-transition.
/// - `Err(_)` (unknown): stay conservative and avoid hiding during an unverified state.
pub fn decide_main_close_action(is_fullscreen: Result<bool, ()>) -> MainCloseAction {
    match is_fullscreen {
        Ok(false) => MainCloseAction::Hide,
        Ok(true) => MainCloseAction::ExitFullscreen,
        Err(()) => MainCloseAction::KeepOpen,
    }
}

pub struct ManagedTrayState {
    pub debounce: Mutex<TrayDebounceGuard>,
    pub visible: AtomicBool,
    #[cfg(target_os = "windows")]
    windows_popup: Mutex<win_popup::Presentation>,
}

impl Default for ManagedTrayState {
    fn default() -> Self {
        Self::new()
    }
}

impl ManagedTrayState {
    pub fn new() -> Self {
        Self {
            debounce: Mutex::new(TrayDebounceGuard::new(TRAY_DEBOUNCE_WINDOW)),
            visible: AtomicBool::new(true),
            #[cfg(target_os = "windows")]
            windows_popup: Mutex::new(win_popup::Presentation::default()),
        }
    }
}

#[cfg(target_os = "windows")]
fn cancel_pending_windows_popup<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<ManagedTrayState>() {
        state.windows_popup.lock().unwrap().pending = None;
    }
}

pub fn wake_and_focus_main_window<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    cancel_pending_windows_popup(app);
    let main_win = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "main window is not available".to_string())?;
    // [FORK-FIX]: Restore the Windows window before showing it and taking focus.
    if cfg!(target_os = "windows") || main_win.is_minimized().unwrap_or(false) {
        main_win.unminimize().map_err(|e| e.to_string())?;
    }
    main_win.show().map_err(|e| e.to_string())?;
    main_win.set_focus().map_err(|e| e.to_string())?;
    if let Some(tray_win) = app.get_webview_window(TRAY_WINDOW_LABEL) {
        let _ = app.emit_to(TRAY_WINDOW_LABEL, EVENT_TRAY_CLOSED, ());
        let _ = tray_win.hide();
    }
    Ok(())
}

// [FORK-FIX]: Mark explicit exit before stopping the Widget and active tool processes.
#[cfg(target_os = "windows")]
fn exit_on_windows<R: Runtime>(app: &AppHandle<R>) {
    if EXITING.swap(true, Ordering::AcqRel) {
        return;
    }
    app.state::<crate::sidecar::ManagedSidecarState>()
        .stop_widget_server_blocking();
    crate::process_tree::terminate_all_jobs();
    app.exit(0);
}

pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let icon = tauri::include_image!("icons/tray-template.png");
    #[cfg(target_os = "windows")]
    let initial_win_theme = win_theme::read_apps_use_light_theme();
    #[cfg(target_os = "windows")]
    let icon = win_theme::tray_icon_for_theme(initial_win_theme);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let icon = tauri::include_image!("icons/tray-win.png");

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("积微 Inchwise")
        .show_menu_on_left_click(false);

    #[cfg(target_os = "macos")]
    let builder = builder.icon_as_template(true);

    // [FORK-FIX]: Windows uses a native right-click menu and keeps the left-click card.
    #[cfg(target_os = "windows")]
    let builder = {
        const OPEN: &str = "tray-open-main";
        const EXIT: &str = "tray-exit";
        let menu = tauri::menu::MenuBuilder::new(app)
            .text(OPEN, "打开主窗口")
            .separator()
            .text(EXIT, "退出积微")
            .build()?;
        builder.menu(&menu).on_menu_event(|app, event| match event.id().as_ref() {
            OPEN => {
                let _ = wake_and_focus_main_window(app);
            }
            EXIT => exit_on_windows(app),
            _ => {}
        })
    };

    builder
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            #[cfg(not(target_os = "windows"))]
            tauri_plugin_positioner::on_tray_event(app, &event);

            #[cfg(target_os = "macos")]
            let is_trigger = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Down,
                    ..
                }
            );
            #[cfg(not(target_os = "macos"))]
            let is_trigger = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            );

            if is_trigger {
                let Some(tray_win) = app.get_webview_window(TRAY_WINDOW_LABEL) else {
                    return;
                };
                let is_visible = tray_win.is_visible().unwrap_or(false);
                // [FORK-FIX]: A second click can cancel a presentation awaiting WebView startup.
                #[cfg(target_os = "windows")]
                let is_visible = is_visible || app.state::<ManagedTrayState>()
                    .windows_popup.lock().unwrap().pending.is_some();
                let action = if let Some(state) = app.try_state::<ManagedTrayState>() {
                    if let Ok(mut guard) = state.debounce.lock() {
                        guard.on_left_click_up(is_visible, Instant::now())
                    } else if is_visible {
                        TrayClickAction::Hide
                    } else {
                        TrayClickAction::Show
                    }
                } else if is_visible {
                    TrayClickAction::Hide
                } else {
                    TrayClickAction::Show
                };

                match action {
                    TrayClickAction::Hide => {
                        #[cfg(target_os = "windows")]
                        cancel_pending_windows_popup(app);
                        let _ = app.emit_to(TRAY_WINDOW_LABEL, EVENT_TRAY_CLOSED, ());
                        let _ = tray_win.hide();
                    }
                    TrayClickAction::Show => {
                        #[cfg(target_os = "windows")]
                        if let TrayIconEvent::Click { position, rect, .. } = event {
                            win_popup::request_open(&tray_win, position, rect);
                        }
                        #[cfg(not(target_os = "windows"))]
                        {
                            let _ = tray_win
                                .move_window_constrained(Position::TrayCenter)
                                .or_else(|_| tray_win.move_window(Position::TrayCenter));
                            let _ = tray_win.show();
                            let _ = tray_win.set_focus();
                            let _ = app.emit_to(TRAY_WINDOW_LABEL, EVENT_TRAY_OPENED, ());
                        }
                    }
                    TrayClickAction::IgnoreDebounced | TrayClickAction::Noop => {}
                }
            }
        })
        .build(app)?;

    #[cfg(target_os = "windows")]
    win_theme::spawn_windows_theme_watcher(app.clone(), initial_win_theme);

    Ok(())
}

fn point_in_rect(px: f64, py: f64, rx: f64, ry: f64, rw: f64, rh: f64) -> bool {
    rw > 0.0 && rh > 0.0 && px >= rx && px <= rx + rw && py >= ry && py <= ry + rh
}

fn is_cursor_over_tray_icon<R: Runtime>(window: &Window<R>) -> Option<bool> {
    let cursor = window.cursor_position().ok()?;
    let tray = window.app_handle().tray_by_id(TRAY_ID)?;
    let rect = tray.rect().ok()??;
    #[cfg(target_os = "windows")]
    let scale = 1.0;
    #[cfg(not(target_os = "windows"))]
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = rect.position.to_physical::<f64>(scale);
    let size = rect.size.to_physical::<f64>(scale);
    Some(point_in_rect(
        cursor.x,
        cursor.y,
        pos.x,
        pos.y,
        size.width,
        size.height,
    ))
}

pub fn handle_tray_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    // On macOS, clicking the red close button (×) or pressing ⌘W hides a normal main window
    // instead of destroying it so clicking the Dock icon or menu-bar "打开积微 ↗" brings it back instantly.
    // If the window is in native fullscreen, exit fullscreen only (never hide mid-transition).
    #[cfg(target_os = "macos")]
    if window.label() == MAIN_WINDOW_LABEL {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            match decide_main_close_action(window.is_fullscreen().map_err(|_| ())) {
                MainCloseAction::Hide => {
                    let _ = window.hide();
                }
                MainCloseAction::ExitFullscreen => {
                    let _ = window.set_fullscreen(false);
                }
                MainCloseAction::KeepOpen => {}
            }
        }
        return;
    }

    // [FORK-FIX]: Keep the Windows main window reopenable while the tray is enabled.
    #[cfg(target_os = "windows")]
    if window.label() == MAIN_WINDOW_LABEL {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if !EXITING.load(Ordering::Acquire) {
                api.prevent_close();
                let app = window.app_handle();
                if app.state::<ManagedTrayState>().visible.load(Ordering::Acquire) {
                    let _ = window.hide();
                } else {
                    exit_on_windows(app);
                }
            }
        }
        return;
    }

    if window.label() != TRAY_WINDOW_LABEL {
        return;
    }
    if let WindowEvent::Focused(false) = event {
        if window.is_visible().unwrap_or(false) {
            // [FORK-FIX]: Only suppress reopening on Windows when the tray hit is confirmed.
            let over_tray = is_cursor_over_tray_icon(window).unwrap_or(!cfg!(target_os = "windows"));
            if let Some(state) = window.app_handle().try_state::<ManagedTrayState>() {
                if let Ok(mut guard) = state.debounce.lock() {
                    guard.on_focus_lost_with_origin(Instant::now(), over_tray);
                }
            }
            let _ = window.app_handle().emit_to(TRAY_WINDOW_LABEL, EVENT_TRAY_CLOSED, ());
            let _ = window.hide();
        }
    }
}

// [FORK-FIX]: The Windows popup stays hidden until React and its event listeners are ready.
#[tauri::command]
pub fn tray_card_ready<R: Runtime>(window: tauri::WebviewWindow<R>) -> Result<(), String> {
    if window.label() != TRAY_WINDOW_LABEL {
        return Err("command is only available to the tray card".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let ready_window = window.clone();
        window.run_on_main_thread(move || win_popup::mark_ready(&ready_window))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_windows_system_theme() -> Option<WindowsTrayTheme> {
    #[cfg(target_os = "windows")]
    {
        Some(win_theme::read_apps_use_light_theme())
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

#[tauri::command]
pub fn set_tray_visible<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, ManagedTrayState>,
    visible: bool,
) -> Result<bool, String> {
    state.visible.store(visible, Ordering::SeqCst);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_visible(visible).map_err(|e| e.to_string())?;
    }
    if !visible {
        #[cfg(target_os = "windows")]
        cancel_pending_windows_popup(&app);
        if let Some(tray_win) = app.get_webview_window(TRAY_WINDOW_LABEL) {
            let _ = tray_win.hide();
        }
    }
    Ok(visible)
}

#[tauri::command]
pub fn show_main_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    wake_and_focus_main_window(&app)
}

#[tauri::command]
pub fn open_account_from_tray<R: Runtime>(
    app: AppHandle<R>,
    brand: Option<String>,
    platform: Option<String>,
    account_id: Option<String>,
) -> Result<(), String> {
    wake_and_focus_main_window(&app)?;
    app.emit_to(
        MAIN_WINDOW_LABEL,
        EVENT_TRAY_NAVIGATE_ACCOUNT,
        TrayNavigateAccountPayload {
            brand,
            platform,
            account_id,
        },
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn hide_tray_card<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    cancel_pending_windows_popup(&app);
    if let Some(tray_win) = app.get_webview_window(TRAY_WINDOW_LABEL) {
        let _ = app.emit_to(TRAY_WINDOW_LABEL, EVENT_TRAY_CLOSED, ());
        tray_win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    const TRAY_TEMPLATE_PNG: &[u8] = include_bytes!("../../icons/tray-template.png");
    const TRAY_WIN_PNG: &[u8] = include_bytes!("../../icons/tray-win.png");
    const TAURI_CONF_JSON: &str = include_str!("../../tauri.conf.json");
    const DEFAULT_CAPABILITY_JSON: &str = include_str!("../../capabilities/default.json");
    const TRAY_CAPABILITY_JSON: &str = include_str!("../../capabilities/tray-card.json");

    fn read_png_ihdr_dimensions(bytes: &[u8]) -> (u32, u32) {
        assert!(bytes.len() >= 24, "PNG too short");
        assert_eq!(&bytes[..8], PNG_MAGIC, "invalid PNG signature");
        assert_eq!(&bytes[12..16], b"IHDR", "missing IHDR chunk");
        let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        (width, height)
    }

    #[test]
    fn tray_debounce_guard_state_machine() {
        let mut guard = TrayDebounceGuard::new(Duration::from_millis(250));
        let t0 = Instant::now();

        // Non-left-up events are ignored
        assert_eq!(guard.on_tray_event(false, false, t0), TrayClickAction::Noop);
        assert_eq!(guard.on_tray_event(false, true, t0), TrayClickAction::Noop);

        // First click when hidden -> Show
        assert_eq!(
            guard.on_left_click_up(false, t0),
            TrayClickAction::Show
        );

        // Click when visible -> Hide
        assert_eq!(
            guard.on_left_click_up(true, t0 + Duration::from_millis(50)),
            TrayClickAction::Hide
        );

        // Focus lost just before click up within 250ms -> IgnoreDebounced
        let t1 = t0 + Duration::from_millis(500);
        guard.on_focus_lost(t1);
        assert_eq!(
            guard.on_left_click_up(false, t1 + Duration::from_millis(120)),
            TrayClickAction::IgnoreDebounced
        );

        // Next click outside debounce window -> Show
        let t2 = t1 + Duration::from_millis(600);
        guard.on_focus_lost(t2);
        assert_eq!(
            guard.on_left_click_up(false, t2 + Duration::from_millis(250)),
            TrayClickAction::Show
        );

        // Dismissed by clicking OUTSIDE the tray icon -> quick reopen within 80ms MUST Show (never swallowed)
        let t3 = t2 + Duration::from_millis(500);
        guard.on_focus_lost_with_origin(t3, false);
        assert_eq!(
            guard.on_left_click_up(false, t3 + Duration::from_millis(80)),
            TrayClickAction::Show
        );

        // Dismissed by clicking ON the tray icon -> immediate trailing click within 20ms is debounced,
        // and the very next click reopens cleanly
        let t4 = t3 + Duration::from_millis(400);
        guard.on_focus_lost_with_origin(t4, true);
        assert_eq!(
            guard.on_left_click_up(false, t4 + Duration::from_millis(20)),
            TrayClickAction::IgnoreDebounced
        );
        assert_eq!(
            guard.on_left_click_up(false, t4 + Duration::from_millis(120)),
            TrayClickAction::Show
        );

        assert!(point_in_rect(110.0, 12.0, 100.0, 0.0, 28.0, 24.0));
        assert!(!point_in_rect(500.0, 400.0, 100.0, 0.0, 28.0, 24.0));
    }

    #[test]
    fn main_close_action_is_conservative_for_fullscreen_and_errors() {
        assert_eq!(decide_main_close_action(Ok(false)), MainCloseAction::Hide);
        assert_eq!(
            decide_main_close_action(Ok(true)),
            MainCloseAction::ExitFullscreen
        );
        assert_eq!(decide_main_close_action(Err(())), MainCloseAction::KeepOpen);
    }

    #[test]
    fn tray_navigate_payload_serializes_camel_case() {
        let payload = TrayNavigateAccountPayload {
            brand: Some("示例品牌".to_string()),
            platform: Some("B站".to_string()),
            account_id: Some("acc-123".to_string()),
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["brand"], "示例品牌");
        assert_eq!(json["platform"], "B站");
        assert_eq!(json["accountId"], "acc-123");
        assert!(json.get("account_id").is_none());
    }

    #[test]
    fn embedded_tray_icons_are_valid_pngs() {
        let (tw, th) = read_png_ihdr_dimensions(TRAY_TEMPLATE_PNG);
        assert_eq!((tw, th), (44, 44));
        let (ww, wh) = read_png_ihdr_dimensions(TRAY_WIN_PNG);
        assert_eq!((ww, wh), (32, 32));
    }

    #[test]
    fn tauri_conf_and_capabilities_isolation_contract() {
        let conf: Value = serde_json::from_str(TAURI_CONF_JSON).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        let tray_win = windows
            .iter()
            .find(|w| w["label"] == "tray-card")
            .expect("tray-card window missing from tauri.conf.json");

        assert_eq!(tray_win["url"], "tray.html");
        assert_eq!(tray_win["width"], 344);
        assert_eq!(tray_win["height"], 460);
        assert_eq!(tray_win["visible"], false);
        assert_eq!(tray_win["decorations"], false);
        assert_eq!(tray_win["skipTaskbar"], true);
        assert_eq!(tray_win["alwaysOnTop"], true);
        assert_eq!(tray_win["resizable"], false);
        assert_eq!(tray_win["focus"], false);
        assert_eq!(tray_win["transparent"], true);
        assert_eq!(tray_win["noRedirectionBitmap"], true);
        assert_eq!(tray_win["shadow"], true);

        let csp = conf["app"]["security"]["csp"]
            .as_str()
            .expect("CSP must be configured");
        assert!(csp.contains("inchwise-media:"));
        assert!(csp.contains("http://inchwise-media.localhost"));
        assert!(csp.contains("https://inchwise-media.localhost"));
        assert!(csp.contains("ipc:"));
        assert!(csp.contains("http://ipc.localhost"));
        assert!(csp.contains("https://ipc.localhost"));

        let default_cap: Value = serde_json::from_str(DEFAULT_CAPABILITY_JSON).unwrap();
        assert_eq!(
            default_cap["windows"].as_array().unwrap(),
            &[Value::String("main".to_string())]
        );

        let tray_cap: Value = serde_json::from_str(TRAY_CAPABILITY_JSON).unwrap();
        assert_eq!(
            tray_cap["windows"].as_array().unwrap(),
            &[Value::String("tray-card".to_string())]
        );
        let perms: Vec<&str> = tray_cap["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert!(perms.contains(&"core:default"));
        assert!(perms.contains(&"core:event:default"));
        assert!(perms.contains(&"core:window:allow-hide"));
        assert!(perms.contains(&"core:window:allow-is-visible"));
        assert!(perms.contains(&"core:window:allow-set-focus"));
        assert!(perms.contains(&"core:window:allow-set-size"));
        assert!(perms.contains(&"positioner:default"));
        assert!(!perms.contains(&"opener:default"));
        assert!(!perms.contains(&"core:tray:default"));
    }
}

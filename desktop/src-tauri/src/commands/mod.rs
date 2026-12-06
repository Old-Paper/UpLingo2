pub mod accounts;
pub mod ai;
pub mod credentials;
pub mod environment;
pub mod gateway;
pub mod media;
pub mod scheduler;
pub mod sidecar;
pub mod workspace;

pub use workspace::{app_info, ping, workspace_startup_status};

use serde::Serialize;
use tauri::Emitter;

pub const EVENT_STATE_UPDATED: &str = "workspace://state-updated";
pub const EVENT_REFRESH_PROGRESS: &str = "gateway://refresh-progress";
pub const EVENT_DOWNLOAD_PROGRESS: &str = "media://download-progress";
pub const EVENT_SCHEDULER_STATUS: &str = "scheduler://refresh-status";
pub const EVENT_TRANSCRIBE_PROGRESS: &str = "benchmark://transcribe-progress";
pub const EVENT_TRAY_NAVIGATE_ACCOUNT: &str = "tray://navigate-account";
pub const EVENT_TRAY_NAVIGATE: &str = "tray://navigate";
pub const EVENT_SYSTEM_THEME_CHANGED: &str = "system://theme-changed";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateUpdatedEvent {
    pub reason: String,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayRefreshProgressEvent {
    pub account_id: String,
    pub stage: String,
    pub message: String,
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadProgressEvent {
    pub video_id: String,
    pub fraction: Option<f64>,
    pub stage_text: String,
    pub state: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeProgressEvent {
    pub video_id: String,
    pub done: usize,
    pub total: usize,
}

pub fn emit_state_updated<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    reason: &str,
    revision: u64,
) {
    let _ = app.emit(
        EVENT_STATE_UPDATED,
        StateUpdatedEvent {
            reason: reason.to_string(),
            revision,
        },
    );
}

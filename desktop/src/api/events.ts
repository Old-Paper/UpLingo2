import type { UnlistenFn } from '@tauri-apps/api/event';
import { listenIpc } from './bridge';
import {
  TAURI_EVENTS,
  type GatewayRefreshProgressEvent,
  type MediaDownloadProgressEvent,
  type SchedulerStatusSnapshot,
  type StateUpdatedEvent,
  type SystemThemeChangedEvent,
  type TauriEventMap,
  type TranscribeProgressEvent,
  type TrayNavigateAccountEvent,
  type TrayNavigateEvent,
} from './types';

export function subscribeTauriEvent<K extends keyof TauriEventMap>(
  event: K,
  handler: (payload: TauriEventMap[K]) => void,
): Promise<UnlistenFn> {
  return listenIpc<TauriEventMap[K]>(event, handler);
}

export function subscribeStateUpdated(
  handler: (payload: StateUpdatedEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.STATE_UPDATED, handler);
}

export function subscribeRefreshProgress(
  handler: (payload: GatewayRefreshProgressEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.REFRESH_PROGRESS, handler);
}

export function subscribeDownloadProgress(
  handler: (payload: MediaDownloadProgressEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.DOWNLOAD_PROGRESS, handler);
}

export function subscribeSchedulerStatus(
  handler: (payload: SchedulerStatusSnapshot) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.SCHEDULER_STATUS, handler);
}

export function subscribeTranscribeProgress(
  handler: (payload: TranscribeProgressEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.TRANSCRIBE_PROGRESS, handler);
}

export function subscribeTrayNavigateAccount(
  handler: (payload: TrayNavigateAccountEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.TRAY_NAVIGATE_ACCOUNT, handler);
}

export function subscribeTrayNavigate(
  handler: (payload: TrayNavigateEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.TRAY_NAVIGATE, handler);
}

export function subscribeSystemThemeChanged(
  handler: (payload: SystemThemeChangedEvent) => void,
): Promise<UnlistenFn> {
  return subscribeTauriEvent(TAURI_EVENTS.SYSTEM_THEME_CHANGED, handler);
}

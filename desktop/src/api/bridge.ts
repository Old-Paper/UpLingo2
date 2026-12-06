import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import { getDefaultMockBridge, type DesktopMockBridge } from './mockBridge';

let activeDemoBridge: DesktopMockBridge | null = null;

export function setDemoBridge(bridge: DesktopMockBridge | null): void {
  activeDemoBridge = bridge;
}

export function isDemoBridgeActive(): boolean {
  return activeDemoBridge !== null;
}

export function isTauriRuntime(): boolean {
  return isTauri();
}

function getWebBridge(): DesktopMockBridge {
  if (typeof window !== 'undefined' && window.__INCHWISE_MOCK_BRIDGE__) {
    return window.__INCHWISE_MOCK_BRIDGE__;
  }
  return getDefaultMockBridge();
}

/**
 * Strict runtime isolation:
 * - When an isolated in-memory Demo Bridge is active, ALWAYS route ALL IPC/events to it
 *   so zero calls can ever reach Tauri or mutate real `state.json`.
 * - Otherwise, when `isTauriRuntime()` is true, ALWAYS invoke Tauri IPC directly and NEVER fall back to any mock bridge.
 * - When `isTauriRuntime()` is false, route to injected `window.__INCHWISE_MOCK_BRIDGE__` or InMemoryDesktopBridge.
 */
export async function invokeIpc<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (activeDemoBridge) {
    return (await activeDemoBridge.invoke(cmd, args)) as T;
  }
  if (isTauriRuntime()) {
    return args === undefined ? invoke<T>(cmd) : invoke<T>(cmd, args);
  }
  return (await getWebBridge().invoke(cmd, args)) as T;
}

export async function listenIpc<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (activeDemoBridge) {
    return activeDemoBridge.listen<T>(event, handler);
  }
  if (isTauriRuntime()) {
    return listen<T>(event, (ev) => {
      handler(ev.payload);
    });
  }
  return getWebBridge().listen<T>(event, handler);
}

export function validateHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('无效的外部链接地址');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`仅允许打开 http:// 或 https:// 链接（当前协议：${parsed.protocol}）`);
  }
  return parsed.toString();
}

export async function openExternalUrl(rawUrl: string): Promise<void> {
  const safeUrl = validateHttpUrl(rawUrl);
  if (activeDemoBridge) {
    if (activeDemoBridge.openExternalUrl) {
      await activeDemoBridge.openExternalUrl(safeUrl);
    }
    return;
  }
  if (isTauriRuntime()) {
    await openUrl(safeUrl);
    return;
  }
  const webBridge = getWebBridge();
  if (webBridge.openExternalUrl) {
    await webBridge.openExternalUrl(safeUrl);
    return;
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }
}

export async function openLocalDirectory(dirPath: string): Promise<void> {
  const cleanPath = dirPath.trim();
  if (!cleanPath) {
    throw new Error('目录路径为空');
  }
  if (activeDemoBridge) {
    if (activeDemoBridge.openLocalDirectory) {
      await activeDemoBridge.openLocalDirectory(cleanPath);
    }
    return;
  }
  if (isTauriRuntime()) {
    await openPath(cleanPath);
    return;
  }
  const webBridge = getWebBridge();
  if (webBridge.openLocalDirectory) {
    await webBridge.openLocalDirectory(cleanPath);
  }
}

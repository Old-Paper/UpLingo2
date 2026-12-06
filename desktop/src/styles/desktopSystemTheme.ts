import { invokeIpc, isTauriRuntime, subscribeSystemThemeChanged } from '../api';
import { readUiPreferences } from '../state/preferences';
import { applyBackendSystemTheme, setThemeOverride } from './theme';

export function isWindowsDesktopRuntime(): boolean {
  return isTauriRuntime() &&
    (/^win/i.test(navigator.platform) || /Windows NT/i.test(navigator.userAgent));
}

// [FORK-FIX]: Read the registry snapshot after registering for changes so a WebView
// started after the native theme watcher still receives the current Windows setting.
export function startDesktopSystemThemeSync() {
  let active = true;
  let receivedEvent = false;
  let unlisten: (() => void) | undefined;
  const applyTheme = (theme: 'light' | 'dark') => {
    applyBackendSystemTheme(theme);
    setThemeOverride(readUiPreferences().themeOverride);
  };
  const ready = subscribeSystemThemeChanged(({ theme }) => {
    if (active) {
      receivedEvent = true;
      applyTheme(theme);
    }
  }).then((stop) => {
    if (active) unlisten = stop;
    else stop();
  }).catch(() => {}).then(async () => {
    if (!active || receivedEvent || !isWindowsDesktopRuntime()) return;
    const theme = await invokeIpc<'light' | 'dark' | null>('get_windows_system_theme');
    if (active && !receivedEvent && theme) applyTheme(theme);
  }).catch(() => {});

  return {
    ready,
    stop() {
      active = false;
      unlisten?.();
    },
  };
}

import { invoke, isTauri } from '@tauri-apps/api/core';

export type ThemeOverride = 'system' | 'light' | 'dark';
export type DeltaColorScheme = 'red-up' | 'green-up';

let backendSystemThemeHint: 'light' | 'dark' | null = null;
let lastSyncedNativeTheme: ThemeOverride | null = null;
const backendThemeListeners = new Set<(theme: 'light' | 'dark') => void>();

function syncNativeWindowTheme(mode: ThemeOverride, force = false): void {
  if (!force && lastSyncedNativeTheme === mode) return;
  lastSyncedNativeTheme = mode;
  if (isTauri()) {
    void invoke('set_app_theme', { theme: mode }).catch(() => {});
  }
}

export function getThemeOverride(): ThemeOverride {
  if (typeof document === 'undefined') {
    return 'system';
  }
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'light' || attr === 'dark') {
    return attr;
  }
  return 'system';
}

export function setThemeOverride(mode: ThemeOverride): void {
  if (typeof document === 'undefined') {
    return;
  }
  if (mode === 'system') {
    document.documentElement.removeAttribute('data-theme');
    if (backendSystemThemeHint !== null) {
      document.documentElement.setAttribute('data-system-theme', backendSystemThemeHint);
    }
  } else {
    document.documentElement.setAttribute('data-theme', mode);
    document.documentElement.removeAttribute('data-system-theme');
  }
  syncNativeWindowTheme(mode, mode === 'system');
}

export function applyBackendSystemTheme(theme: 'light' | 'dark' | null): void {
  backendSystemThemeHint = theme;
  if (typeof document !== 'undefined') {
    if (theme === null || getThemeOverride() !== 'system') {
      document.documentElement.removeAttribute('data-system-theme');
    } else {
      document.documentElement.setAttribute('data-system-theme', theme);
    }
  }
  if (theme !== null) {
    for (const listener of backendThemeListeners) {
      listener(theme);
    }
  }
}

export function applyDeltaScheme(scheme: DeltaColorScheme): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.documentElement.setAttribute('data-delta-scheme', scheme);
}

export function resolveSystemTheme(): 'light' | 'dark' {
  if (backendSystemThemeHint !== null) {
    return backendSystemThemeHint;
  }
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function subscribeSystemTheme(listener: (theme: 'light' | 'dark') => void): () => void {
  backendThemeListeners.add(listener);
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {
      backendThemeListeners.delete(listener);
    };
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (event: MediaQueryListEvent) => {
    // [FORK-FIX]: Windows supplies AppsUseLightTheme through the native bridge.
    // A WebView media query can disagree with the user's Windows app setting.
    if (backendSystemThemeHint === null) {
      listener(event.matches ? 'dark' : 'light');
    }
  };
  mq.addEventListener('change', onChange);
  return () => {
    backendThemeListeners.delete(listener);
    mq.removeEventListener('change', onChange);
  };
}

declare global {
  interface Window {
    __INCHWISE_THEME__?: {
      getThemeOverride: () => ThemeOverride;
      setThemeOverride: (mode: ThemeOverride) => void;
      applyDeltaScheme: (scheme: DeltaColorScheme) => void;
      resolveSystemTheme: () => 'light' | 'dark';
    };
  }
}

if (typeof window !== 'undefined') {
  window.__INCHWISE_THEME__ = {
    getThemeOverride,
    setThemeOverride,
    applyDeltaScheme,
    resolveSystemTheme,
  };
}

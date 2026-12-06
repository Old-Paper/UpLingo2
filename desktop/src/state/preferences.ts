import { useCallback, useEffect, useState } from 'react';
import {
  applyDeltaScheme,
  setThemeOverride,
  type DeltaColorScheme,
  type ThemeOverride,
} from '../styles/theme';

export type NavTab =
  | 'today'
  | 'schedule'
  | 'review'
  | 'accounts'
  | 'benchmarks'
  | 'settings';

export type TrendColorScheme = 'red-up-green-down' | 'green-up-red-down';
export type TodayPeriodDays = 7 | 30 | 90;
export type TodayChartMode = 'gain' | 'percent' | 'total';

export interface UiPreferences {
  onboardingCompleted: boolean;
  themeOverride: ThemeOverride;
  trendColorScheme: TrendColorScheme;
  hiddenPlatforms: string[];
  trayIconEnabled: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  activeTab: NavTab;
  todayPeriodDays: TodayPeriodDays;
  todayChartMode: TodayChartMode;
  globalBrand: string | null;
  todayChartBrand: string | null;
  todayChartPlatform: string | null;
}

export const PREFERENCE_KEYS = {
  onboardingCompleted: 'inchwise.ui.onboardingCompleted',
  themeOverride: 'inchwise.ui.themeOverride',
  trendColorScheme: 'inchwise.ui.trendColorScheme',
  hiddenPlatforms: 'inchwise.ui.hiddenPlatforms',
  trayIconEnabled: 'inchwise.ui.trayIconEnabled',
  sidebarCollapsed: 'inchwise.ui.sidebarCollapsed',
  sidebarWidth: 'inchwise.ui.sidebarWidth',
  activeTab: 'inchwise.ui.activeTab',
  todayPeriodDays: 'inchwise.ui.todayPeriodDays',
  todayChartMode: 'inchwise.ui.todayChartMode',
  globalBrand: 'inchwise.ui.globalBrand',
  todayChartBrand: 'inchwise.ui.todayChartBrand',
  todayChartPlatform: 'inchwise.ui.todayChartPlatform',
} as const;

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  onboardingCompleted: false,
  themeOverride: 'system',
  trendColorScheme: 'red-up-green-down',
  hiddenPlatforms: [],
  trayIconEnabled: true,
  sidebarCollapsed: false,
  sidebarWidth: 200,
  activeTab: 'today',
  todayPeriodDays: 30,
  todayChartMode: 'gain',
  globalBrand: null,
  todayChartBrand: null,
  todayChartPlatform: null,
};

const VALID_TABS = new Set<NavTab>([
  'today',
  'schedule',
  'review',
  'accounts',
  'benchmarks',
  'settings',
]);

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function safeReadJson(key: string): unknown {
  const storage = getStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return undefined;
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota / security errors in restricted environments
  }
}

function normalizeHiddenPlatforms(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function clampSidebarWidth(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_UI_PREFERENCES.sidebarWidth;
  }
  return Math.min(220, Math.max(180, Math.round(raw)));
}

export function toDeltaColorScheme(scheme: TrendColorScheme): DeltaColorScheme {
  return scheme === 'green-up-red-down' ? 'green-up' : 'red-up';
}

function normalizeNullableFilter(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function readUiPreferences(): UiPreferences {
  const onboardingRaw = safeReadJson(PREFERENCE_KEYS.onboardingCompleted);
  const themeRaw = safeReadJson(PREFERENCE_KEYS.themeOverride);
  const trendRaw = safeReadJson(PREFERENCE_KEYS.trendColorScheme);
  const hiddenRaw = safeReadJson(PREFERENCE_KEYS.hiddenPlatforms);
  const trayRaw = safeReadJson(PREFERENCE_KEYS.trayIconEnabled);
  const collapsedRaw = safeReadJson(PREFERENCE_KEYS.sidebarCollapsed);
  const widthRaw = safeReadJson(PREFERENCE_KEYS.sidebarWidth);
  const tabRaw = safeReadJson(PREFERENCE_KEYS.activeTab);
  const periodRaw = safeReadJson(PREFERENCE_KEYS.todayPeriodDays);
  const chartRaw = safeReadJson(PREFERENCE_KEYS.todayChartMode);
  const globalBrandRaw = safeReadJson(PREFERENCE_KEYS.globalBrand);
  const chartBrandRaw = safeReadJson(PREFERENCE_KEYS.todayChartBrand);
  const chartPlatformRaw = safeReadJson(PREFERENCE_KEYS.todayChartPlatform);
  const legacyScheduleBrandRaw = getStorage()?.getItem('inchwise.ui.scheduleBrand');
  const normalizedChartBrand = normalizeNullableFilter(chartBrandRaw);
  const normalizedScheduleBrand = normalizeNullableFilter(legacyScheduleBrandRaw);
  const normalizedGlobalBrand =
    globalBrandRaw !== undefined
      ? normalizeNullableFilter(globalBrandRaw)
      : (normalizedChartBrand ?? normalizedScheduleBrand);

  return {
    onboardingCompleted:
      typeof onboardingRaw === 'boolean'
        ? onboardingRaw
        : DEFAULT_UI_PREFERENCES.onboardingCompleted,
    themeOverride:
      themeRaw === 'system' || themeRaw === 'light' || themeRaw === 'dark'
        ? themeRaw
        : DEFAULT_UI_PREFERENCES.themeOverride,
    trendColorScheme:
      trendRaw === 'red-up-green-down' || trendRaw === 'green-up-red-down'
        ? trendRaw
        : DEFAULT_UI_PREFERENCES.trendColorScheme,
    hiddenPlatforms: normalizeHiddenPlatforms(hiddenRaw),
    trayIconEnabled:
      typeof trayRaw === 'boolean'
        ? trayRaw
        : DEFAULT_UI_PREFERENCES.trayIconEnabled,
    sidebarCollapsed:
      typeof collapsedRaw === 'boolean'
        ? collapsedRaw
        : DEFAULT_UI_PREFERENCES.sidebarCollapsed,
    sidebarWidth: clampSidebarWidth(widthRaw),
    activeTab:
      typeof tabRaw === 'string' && VALID_TABS.has(tabRaw as NavTab)
        ? (tabRaw as NavTab)
        : DEFAULT_UI_PREFERENCES.activeTab,
    todayPeriodDays:
      periodRaw === 7 || periodRaw === 30 || periodRaw === 90
        ? periodRaw
        : DEFAULT_UI_PREFERENCES.todayPeriodDays,
    todayChartMode:
      chartRaw === 'gain' || chartRaw === 'percent' || chartRaw === 'total'
        ? chartRaw
        : DEFAULT_UI_PREFERENCES.todayChartMode,
    globalBrand: normalizedGlobalBrand,
    todayChartBrand: normalizedGlobalBrand ?? normalizedChartBrand,
    todayChartPlatform: normalizeNullableFilter(chartPlatformRaw),
  };
}

type PrefListener = (prefs: UiPreferences) => void;
const listeners = new Set<PrefListener>();

function notifyListeners(next: UiPreferences): void {
  setThemeOverride(next.themeOverride);
  applyDeltaScheme(toDeltaColorScheme(next.trendColorScheme));
  for (const listener of listeners) {
    listener(next);
  }
}

export function updateUiPreferences(
  patch: Partial<UiPreferences>,
): UiPreferences {
  const current = readUiPreferences();
  const nextGlobalBrand =
    patch.globalBrand !== undefined
      ? normalizeNullableFilter(patch.globalBrand)
      : patch.todayChartBrand !== undefined
        ? normalizeNullableFilter(patch.todayChartBrand)
        : current.globalBrand;

  const next: UiPreferences = {
    ...current,
    ...patch,
    hiddenPlatforms:
      patch.hiddenPlatforms !== undefined
        ? normalizeHiddenPlatforms(patch.hiddenPlatforms)
        : current.hiddenPlatforms,
    sidebarWidth:
      patch.sidebarWidth !== undefined
        ? clampSidebarWidth(patch.sidebarWidth)
        : current.sidebarWidth,
    globalBrand: nextGlobalBrand,
    todayChartBrand: nextGlobalBrand,
    todayChartPlatform:
      patch.todayChartPlatform !== undefined
        ? normalizeNullableFilter(patch.todayChartPlatform)
        : current.todayChartPlatform,
  };

  if (patch.onboardingCompleted !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.onboardingCompleted, next.onboardingCompleted);
  }
  if (patch.themeOverride !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.themeOverride, next.themeOverride);
  }
  if (patch.trendColorScheme !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.trendColorScheme, next.trendColorScheme);
  }
  if (patch.hiddenPlatforms !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.hiddenPlatforms, next.hiddenPlatforms);
  }
  if (patch.trayIconEnabled !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.trayIconEnabled, next.trayIconEnabled);
  }
  if (patch.sidebarCollapsed !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.sidebarCollapsed, next.sidebarCollapsed);
  }
  if (patch.sidebarWidth !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.sidebarWidth, next.sidebarWidth);
  }
  if (patch.activeTab !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.activeTab, next.activeTab);
  }
  if (patch.todayPeriodDays !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.todayPeriodDays, next.todayPeriodDays);
  }
  if (patch.todayChartMode !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.todayChartMode, next.todayChartMode);
  }
  if (patch.globalBrand !== undefined || patch.todayChartBrand !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.globalBrand, next.globalBrand);
    safeWriteJson(PREFERENCE_KEYS.todayChartBrand, next.todayChartBrand);
    const storage = getStorage();
    if (storage && next.globalBrand === null) {
      try {
        storage.removeItem('inchwise.ui.scheduleBrand');
      } catch {
        // ignore
      }
    }
  }
  if (patch.todayChartPlatform !== undefined) {
    safeWriteJson(PREFERENCE_KEYS.todayChartPlatform, next.todayChartPlatform);
  }

  notifyListeners(next);
  return next;
}

export function toggleHiddenPlatform(platform: string): UiPreferences {
  const clean = platform.trim();
  if (!clean) return readUiPreferences();
  const current = readUiPreferences();
  const exists = current.hiddenPlatforms.includes(clean);
  const hiddenPlatforms = exists
    ? current.hiddenPlatforms.filter((p) => p !== clean)
    : [...current.hiddenPlatforms, clean];
  return updateUiPreferences({ hiddenPlatforms });
}

export function resetUiPreferences(): UiPreferences {
  const storage = getStorage();
  if (storage) {
    for (const key of Object.values(PREFERENCE_KEYS)) {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore storage errors
      }
    }
  }
  const defaults = { ...DEFAULT_UI_PREFERENCES, hiddenPlatforms: [] };
  notifyListeners(defaults);
  return defaults;
}

export function useUiPreferences(): {
  preferences: UiPreferences;
  updatePreferences: (patch: Partial<UiPreferences>) => UiPreferences;
  toggleHiddenPlatform: (platform: string) => UiPreferences;
  reloadPreferences: () => UiPreferences;
} {
  const [preferences, setPreferences] = useState<UiPreferences>(() => {
    const initial = readUiPreferences();
    setThemeOverride(initial.themeOverride);
    applyDeltaScheme(toDeltaColorScheme(initial.trendColorScheme));
    return initial;
  });

  useEffect(() => {
    const onUpdate = (next: UiPreferences) => {
      setPreferences(next);
    };
    listeners.add(onUpdate);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith('inchwise.ui.')) {
        const refreshed = readUiPreferences();
        setThemeOverride(refreshed.themeOverride);
        applyDeltaScheme(toDeltaColorScheme(refreshed.trendColorScheme));
        setPreferences(refreshed);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(onUpdate);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const update = useCallback((patch: Partial<UiPreferences>) => {
    return updateUiPreferences(patch);
  }, []);

  const toggleHidden = useCallback((platform: string) => {
    return toggleHiddenPlatform(platform);
  }, []);

  const reload = useCallback(() => {
    const refreshed = readUiPreferences();
    setThemeOverride(refreshed.themeOverride);
    applyDeltaScheme(toDeltaColorScheme(refreshed.trendColorScheme));
    setPreferences(refreshed);
    return refreshed;
  }, []);

  return {
    preferences,
    updatePreferences: update,
    toggleHiddenPlatform: toggleHidden,
    reloadPreferences: reload,
  };
}

import { useEffect, useState } from 'react';
import { isDemoBridgeActive } from '../api/bridge';
import {
  platformToSidecarSlug,
  sidecarSlugToLabel,
  type SidecarPlatformHealthDto,
} from '../api/sidecar';
import { normalizePlatformName } from '../components/sketchbook/PlatformLogo';

export const SIDECAR_HEALTH_STORAGE_KEY = 'inchwise.ui.sidecarHealth.v1';
export const SIDECAR_HEALTH_TTL_MS = 24 * 60 * 60 * 1000;

export interface SidecarHealthEntry {
  brand: string;
  platform: string;
  slug: string;
  loggedIn: boolean;
  detail: string;
  updatedAtMs: number;
}

export type SidecarHealthMap = Record<string, SidecarHealthEntry>;

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function makeSidecarHealthKey(brand: string, platform: string): string {
  return `${brand.trim()}::${normalizePlatformName(platform)}`;
}

export function readSidecarHealthMap(nowMs: number = Date.now()): SidecarHealthMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SIDECAR_HEALTH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: SidecarHealthMap = {};
    let pruned = false;
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') {
        pruned = true;
        continue;
      }
      const item = val as Partial<SidecarHealthEntry>;
      if (
        typeof item.brand !== 'string' ||
        typeof item.platform !== 'string' ||
        typeof item.loggedIn !== 'boolean' ||
        typeof item.updatedAtMs !== 'number' ||
        !Number.isFinite(item.updatedAtMs)
      ) {
        pruned = true;
        continue;
      }
      if (nowMs - item.updatedAtMs > SIDECAR_HEALTH_TTL_MS) {
        pruned = true;
        continue;
      }
      result[key] = {
        brand: item.brand,
        platform: normalizePlatformName(item.platform),
        slug:
          typeof item.slug === 'string' && item.slug
            ? item.slug
            : platformToSidecarSlug(item.platform) ?? '',
        loggedIn: item.loggedIn,
        detail: typeof item.detail === 'string' ? item.detail : '',
        updatedAtMs: item.updatedAtMs,
      };
    }
    if (pruned) {
      writeSidecarHealthMap(result);
    }
    return result;
  } catch {
    return {};
  }
}

function writeSidecarHealthMap(next: SidecarHealthMap): void {
  if (typeof window === 'undefined') return;
  try {
    if (Object.keys(next).length === 0) {
      window.localStorage.removeItem(SIDECAR_HEALTH_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SIDECAR_HEALTH_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

export function recordDoctorPlatformStates(
  brand: string,
  states: SidecarPlatformHealthDto[] | undefined,
  nowMs: number = Date.now(),
): void {
  if (isDemoBridgeActive()) return;
  const cleanBrand = brand.trim();
  if (!cleanBrand || !Array.isArray(states) || states.length === 0) return;

  const current = readSidecarHealthMap(nowMs);
  for (const state of states) {
    // "Not checked" is not "signed out": recording it would show an expired-login dot for a platform the run never
    // looked at, and overwrite a real answer from an earlier run.
    if (state.skipped) continue;
    const label = normalizePlatformName(state.platform || sidecarSlugToLabel(state.slug));
    const slug = state.slug || platformToSidecarSlug(label) || '';
    const key = makeSidecarHealthKey(cleanBrand, label);
    current[key] = {
      brand: cleanBrand,
      platform: label,
      slug,
      loggedIn: Boolean(state.loggedIn),
      detail: (state.detail ?? '').trim(),
      updatedAtMs: nowMs,
    };
  }
  writeSidecarHealthMap(current);
  notifyListeners();
}

export function clearBrandExpiredHealth(
  brand: string,
  nowMs: number = Date.now(),
): void {
  if (isDemoBridgeActive()) return;
  const cleanBrand = brand.trim();
  if (!cleanBrand) return;
  const current = readSidecarHealthMap(nowMs);
  let changed = false;
  for (const [key, entry] of Object.entries(current)) {
    if (entry.brand.trim() === cleanBrand && !entry.loggedIn) {
      current[key] = {
        ...entry,
        loggedIn: true,
        detail: '已通过同步验证',
        updatedAtMs: nowMs,
      };
      changed = true;
    }
  }
  if (changed) {
    writeSidecarHealthMap(current);
    notifyListeners();
  }
}

export function clearSidecarHealth(): void {
  writeSidecarHealthMap({});
  notifyListeners();
}

export function useSidecarHealthMap(): SidecarHealthMap {
  const [map, setMap] = useState<SidecarHealthMap>(() => readSidecarHealthMap());

  useEffect(() => {
    const sync = () => {
      setMap(readSidecarHealthMap());
    };
    listeners.add(sync);
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === null || ev.key === SIDECAR_HEALTH_STORAGE_KEY) {
        sync();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return map;
}

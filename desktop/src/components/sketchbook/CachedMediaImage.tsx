import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ensureCachedImage, type ImageCacheFolder } from '../../api';

const resolvedUrlCache = new Map<string, string>();
const inflightUrlCache = new Map<string, Promise<string | null>>();

export function resetCachedMediaCacheForTest(): void {
  resolvedUrlCache.clear();
  inflightUrlCache.clear();
}

export function isDirectSafeMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('inchwise-media://') ||
    lower.startsWith('http://inchwise-media.localhost/') ||
    lower.startsWith('https://inchwise-media.localhost/') ||
    ((lower.startsWith('http://localhost:') || lower.startsWith('http://127.0.0.1:')) &&
      lower.includes('/__e2e_media__/')) ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    trimmed.startsWith('/')
  ) {
    return true;
  }
  return false;
}

export function isRemoteHttpUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return (
    (lower.startsWith('https://') || lower.startsWith('http://')) &&
    !isDirectSafeMediaUrl(url)
  );
}

function stableUrlHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function resolveCacheKey(cacheKey: string | undefined, url: string): string {
  const clean = (cacheKey ?? '').trim().replace(/[^a-zA-Z0-9._-]+/g, '_');
  const urlTag = stableUrlHash(url);
  if (!clean) return `media_${urlTag}`;
  return `${clean}_${urlTag}`;
}

function loadCachedMediaUrl(
  folder: ImageCacheFolder,
  key: string,
  url: string,
): Promise<string | null> {
  const mapKey = `${folder}::${key}::${url}`;
  const cached = resolvedUrlCache.get(mapKey);
  if (cached) return Promise.resolve(cached);

  const existing = inflightUrlCache.get(mapKey);
  if (existing) return existing;

  const task = ensureCachedImage(folder, key, url)
    .then((dto) => {
      const playback = dto?.playbackUrl?.trim() ?? '';
      if (!playback || !isDirectSafeMediaUrl(playback)) {
        return null;
      }
      resolvedUrlCache.set(mapKey, playback);
      return playback;
    })
    .catch(() => null)
    .finally(() => {
      inflightUrlCache.delete(mapKey);
    });

  inflightUrlCache.set(mapKey, task);
  return task;
}

export interface CachedMediaImageProps {
  src?: string | null;
  folder: ImageCacheFolder;
  cacheKey?: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  loading?: 'lazy' | 'eager';
  referrerPolicy?: React.HTMLAttributeReferrerPolicy;
  fallback?: ReactNode;
  onError?: () => void;
  'data-testid'?: string;
}

/**
 * CSP-safe image component: passes through `inchwise-media://`, `data:`, and `blob:` URLs
 * directly, and transparently caches external `http(s)://` media via `ensureCachedImage`.
 */
export function CachedMediaImage({
  src,
  folder,
  cacheKey,
  alt,
  className,
  style,
  loading,
  referrerPolicy = 'no-referrer',
  fallback = null,
  onError,
  'data-testid': testId,
}: CachedMediaImageProps) {
  const raw = src?.trim() ?? '';
  const direct = isDirectSafeMediaUrl(raw);
  const remote = isRemoteHttpUrl(raw);
  const effectiveKey = remote ? resolveCacheKey(cacheKey, raw) : '';
  const mapKey = remote ? `${folder}::${effectiveKey}::${raw}` : '';

  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => {
    if (direct) return raw;
    if (remote && mapKey) return resolvedUrlCache.get(mapKey) ?? null;
    return null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!raw) {
      setResolvedSrc(null);
      return;
    }
    if (direct) {
      setResolvedSrc(raw);
      return;
    }
    if (!remote) {
      setResolvedSrc(null);
      return;
    }
    const hit = resolvedUrlCache.get(mapKey);
    if (hit) {
      setResolvedSrc(hit);
      return;
    }
    setResolvedSrc(null);
    let cancelled = false;
    void loadCachedMediaUrl(folder, effectiveKey, raw).then((playback) => {
      if (cancelled) return;
      if (playback) {
        setResolvedSrc(playback);
      } else {
        setFailed(true);
        onError?.();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [raw, direct, remote, folder, effectiveKey, mapKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!raw || failed || !resolvedSrc) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      className={className}
      style={style}
      loading={loading}
      decoding="async"
      referrerPolicy={referrerPolicy}
      data-testid={testId}
      onError={() => {
        if (mapKey) {
          resolvedUrlCache.delete(mapKey);
        }
        setFailed(true);
        onError?.();
      }}
    />
  );
}

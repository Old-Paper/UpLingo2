import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  attachLocalBenchmarkVideo,
  cancelBenchmarkDownload,
  downloadBenchmarkVideo,
  isTauriRuntime,
  removeBenchmarkVideoLocalFile,
  type BenchmarkVideoDto,
  type MediaDownloadProgressEvent,
} from '../../api';
import {
  CachedMediaImage,
  SketchButton,
  SketchCard,
  normalizePlatformName,
} from '../sketchbook';
import {
  formatClock,
  formatFileSize,
  type BenchmarkTimestamp,
} from '../../domain/benchmark';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { isEditableElement } from '../../state/navigation';

const TIMESTAMP_SHORTCUT = formatPrimaryShortcut('T');

const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;
const MAX_CACHED_BLOB_URLS = 8;
const MAX_THUMB_CACHE_FRAMES = 24;
const THUMB_HOVER_SETTLE_MS = 100;
const VOLUME_STORAGE_KEY = 'inchwise.ui.benchmarkVolume';
const MUTED_STORAGE_KEY = 'inchwise.ui.benchmarkMuted';

function clampVolume(val: number): number {
  if (!Number.isFinite(val)) return 1;
  return Math.max(0, Math.min(1, Math.round(val * 100) / 100));
}

function readInitialVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw === null) return 1;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampVolume(parsed) : 1;
  } catch {
    return 1;
  }
}

function readInitialMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistVolumeState(volume: number, muted: boolean): void {
  try {
    window.localStorage.setItem(VOLUME_STORAGE_KEY, String(clampVolume(volume)));
    window.localStorage.setItem(MUTED_STORAGE_KEY, muted ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

export function isSafeLocalThumbnailSrc(src: string | null | undefined): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  if (trimmed.startsWith('blob:') || trimmed.startsWith('inchwise-media://')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname === 'inchwise-media.localhost'
    );
  } catch {
    return false;
  }
}

export function inferInitialPortrait(platform: string, sourceUrl?: string | null): boolean {
  if (sourceUrl) {
    let pathname = sourceUrl;
    try {
      pathname = new URL(sourceUrl).pathname;
    } catch {
      pathname = sourceUrl.split(/[?#]/, 1)[0] ?? sourceUrl;
    }
    if (/\/(?:shorts|reels?)(?:\/|$)/i.test(pathname)) return true;
  }
  const normalized = normalizePlatformName(platform);
  return (
    normalized === '抖音' ||
    normalized === 'TikTok' ||
    normalized === '小红书' ||
    normalized === '视频号'
  );
}

export interface BenchmarkAiBandSegment {
  indexLabel: string;
  heading: string;
  startSeconds?: number | null;
  endSeconds?: number | null;
  isTimelineBand?: boolean;
}

interface ScrubberHoverState {
  ratio: number;
  leftPx: number;
  hoverSeconds: number;
  bucketKey: number;
  matchedPin: BenchmarkTimestamp | null;
  matchedBand: { indexLabel: string; heading: string } | null;
  thumbDataUrl: string | null;
}

export interface BenchmarkVideoStageProps {
  video: BenchmarkVideoDto;
  downloadProgress: MediaDownloadProgressEvent | null;
  ytDlpReady: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  timestamps?: BenchmarkTimestamp[];
  aiSegments?: BenchmarkAiBandSegment[];
  isShortcutActive: boolean;
  theaterMode?: boolean;
  onToggleTheaterMode?: () => void;
  onDurationChange?: (seconds: number) => void;
  onInsertTimestamp: (seconds: number) => void;
  onSeekToSeconds?: (seconds: number) => void;
  onTimeChange?: (seconds: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  onClearDownloadProgress?: (videoId: string) => void;
  onStageNotice?: (msg: string) => void;
}

export function BenchmarkVideoStage({
  video,
  downloadProgress,
  ytDlpReady,
  videoRef,
  timestamps = [],
  aiSegments = [],
  isShortcutActive,
  theaterMode = false,
  onToggleTheaterMode,
  onDurationChange,
  onInsertTimestamp,
  onSeekToSeconds,
  onTimeChange,
  onPlayingChange,
  onClearDownloadProgress,
  onStageNotice,
}: BenchmarkVideoStageProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const controlsBarRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const localBlobUrlsRef = useRef<Map<string, string>>(new Map());
  const currentTimeRef = useRef(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(video.durationSeconds ?? 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasActivatedPlayback, setHasActivatedPlayback] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [isPortrait, setIsPortrait] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [volume, setVolume] = useState<number>(() => readInitialVolume());
  const [muted, setMuted] = useState<boolean>(() => readInitialMuted());
  const lastNonZeroVolumeRef = useRef<number>(readInitialVolume() > 0 ? readInitialVolume() : 0.8);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const [dragging, setDragging] = useState(false);
  const [showPathInput, setShowPathInput] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [confirmRemoveLocal, setConfirmRemoveLocal] = useState(false);
  const [openMenu, setOpenMenu] = useState<'none' | 'speed' | 'shortcuts' | 'more'>('none');
  const [volumeOpen, setVolumeOpen] = useState(false);
  const volumeWrapRef = useRef<HTMLDivElement | null>(null);
  const volumeTrackRef = useRef<HTMLDivElement | null>(null);
  const volumeDraggingRef = useRef(false);
  const volumeCloseTimerRef = useRef<number | null>(null);
  const volumeDragCleanupRef = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [localBlobUrls, setLocalBlobUrls] = useState<Record<string, string>>({});
  const [hoverState, setHoverState] = useState<ScrubberHoverState | null>(null);

  // Offscreen thumbnail sampler state (serialized seek lock + 24-frame LRU + 100ms settle)
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCacheRef = useRef<Map<number, string>>(new Map());
  const thumbDisabledRef = useRef(false);
  const seekInFlightRef = useRef(false);
  const pendingSeekSecRef = useRef<number | null>(null);
  const activeHoverBucketRef = useRef<number | null>(null);
  const hoverSettleTimerRef = useRef<number | null>(null);

  const releasePreviewDecoder = useCallback(() => {
    if (hoverSettleTimerRef.current !== null) {
      window.clearTimeout(hoverSettleTimerRef.current);
      hoverSettleTimerRef.current = null;
    }
    seekInFlightRef.current = false;
    pendingSeekSecRef.current = null;
    activeHoverBucketRef.current = null;
    thumbCacheRef.current.clear();
    thumbDisabledRef.current = false;
    if (previewVideoRef.current) {
      try {
        previewVideoRef.current.pause();
        previewVideoRef.current.removeAttribute('src');
        previewVideoRef.current.load();
      } catch {
        // ignore in jsdom
      }
      previewVideoRef.current = null;
    }
  }, []);

  useEffect(() => {
    const map = localBlobUrlsRef.current;
    const hit = map.get(video.id);
    if (hit !== undefined) {
      map.delete(video.id);
      map.set(video.id, hit);
    }
  }, [video.id]);

  useEffect(() => {
    currentTimeRef.current = 0;
    setCurrentTime(0);
    onTimeChange?.(0);
    const initialDur = video.durationSeconds ?? 0;
    setDuration(initialDur);
    onDurationChange?.(initialDur);
    setIsPlaying(false);
    setHasActivatedPlayback(false);
    setCoverFailed(false);
    onPlayingChange?.(false);
    setHoverState(null);
    releasePreviewDecoder();
    setIsPortrait(inferInitialPortrait(video.platform, video.sourceUrl));
    setPlaybackRate(1);
    setConfirmRemoveLocal(false);
    setShowPathInput(false);
    setOpenMenu('none');
    setVolumeOpen(false);
    setErrorMsg(null);
  }, [
    video.id,
    video.durationSeconds,
    video.platform,
    video.sourceUrl,
    onTimeChange,
    onDurationChange,
    onPlayingChange,
    releasePreviewDecoder,
  ]);

  useEffect(() => {
    if (!volumeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setVolumeOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [volumeOpen]);

  useEffect(() => {
    if (openMenu === 'none') return;
    const onPointerDown = (e: MouseEvent) => {
      if (controlsBarRef.current && !controlsBarRef.current.contains(e.target as Node)) {
        setOpenMenu('none');
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu('none');
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      releasePreviewDecoder();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      volumeDragCleanupRef.current?.();
      volumeDragCleanupRef.current = null;
      if (volumeCloseTimerRef.current !== null) {
        window.clearTimeout(volumeCloseTimerRef.current);
        volumeCloseTimerRef.current = null;
      }
      for (const u of localBlobUrlsRef.current.values()) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
      localBlobUrlsRef.current.clear();
    };
  }, []);

  const attachPath = useCallback(
    async (sourcePath: string, file?: File) => {
      const trimmed = sourcePath.trim();
      if (!trimmed) return;
      setBusy(true);
      setErrorMsg(null);
      try {
        await attachLocalBenchmarkVideo(video.id, trimmed);
        if (!mountedRef.current) return;
        const map = localBlobUrlsRef.current;
        const prevUrl = map.get(video.id);
        if (file) {
          try {
            const blobUrl = URL.createObjectURL(file);
            if (prevUrl && prevUrl !== blobUrl) {
              try {
                URL.revokeObjectURL(prevUrl);
              } catch {
                // ignore
              }
            }
            map.delete(video.id);
            map.set(video.id, blobUrl);
            // Bounded LRU eviction: cap memory while preserving recent multi-video switching
            const evictedIds: string[] = [];
            while (map.size > MAX_CACHED_BLOB_URLS) {
              const oldestKey = map.keys().next().value;
              if (oldestKey === undefined) break;
              const oldestUrl = map.get(oldestKey);
              map.delete(oldestKey);
              evictedIds.push(oldestKey);
              if (oldestUrl) {
                try {
                  URL.revokeObjectURL(oldestUrl);
                } catch {
                  // ignore
                }
              }
            }
            setLocalBlobUrls((prev) => {
              const next = { ...prev, [video.id]: blobUrl };
              for (const k of evictedIds) delete next[k];
              return next;
            });
          } catch {
            // ignore
          }
        } else if (prevUrl) {
          try {
            URL.revokeObjectURL(prevUrl);
          } catch {
            // ignore
          }
          map.delete(video.id);
          setLocalBlobUrls((prev) => {
            if (!(video.id in prev)) return prev;
            const copy = { ...prev };
            delete copy[video.id];
            return copy;
          });
        }
        onClearDownloadProgress?.(video.id);
        setShowPathInput(false);
        setManualPath('');
      } catch (err) {
        if (mountedRef.current) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setBusy(false);
        }
      }
    },
    [video.id, onClearDownloadProgress],
  );

  useEffect(() => {
    if (!isTauriRuntime() || !isShortcutActive) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (!active) return;
          if (event.payload.type === 'over') {
            setDragging(true);
          } else if (event.payload.type === 'leave') {
            setDragging(false);
          } else if (event.payload.type === 'drop') {
            setDragging(false);
            const firstPath = event.payload.paths?.[0];
            if (firstPath) {
              void attachPath(firstPath);
            }
          }
        }),
      )
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, [isShortcutActive, attachPath]);

  const effectiveSrc = localBlobUrls[video.id] || video.playbackUrl || null;
  const effectiveState =
    video.downloadState === 'ready' && Boolean(effectiveSrc)
      ? 'ready'
      : (downloadProgress?.state ?? video.downloadState);
  const hasReadyVideo = effectiveState === 'ready' && Boolean(effectiveSrc);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    try {
      if (Math.abs(el.volume - volume) > 0.005) {
        el.volume = volume;
      }
      if (el.muted !== muted) {
        el.muted = muted;
      }
    } catch {
      // ignore in jsdom
    }
  }, [volume, muted, video.id, effectiveSrc, videoRef]);

  const applyVolume = useCallback(
    (nextRaw: number) => {
      const clamped = clampVolume(nextRaw);
      const nextMuted = clamped === 0;
      if (clamped > 0) {
        lastNonZeroVolumeRef.current = clamped;
      }
      setVolume(clamped);
      setMuted(nextMuted);
      persistVolumeState(clamped, nextMuted);
      const el = videoRef.current;
      if (el) {
        try {
          el.volume = clamped;
          el.muted = nextMuted;
        } catch {
          // ignore
        }
      }
    },
    [videoRef],
  );

  const toggleMute = useCallback(() => {
    const currentlySilent = mutedRef.current || volumeRef.current === 0;
    let nextVol = volumeRef.current;
    let nextMuted = false;
    if (currentlySilent) {
      if (nextVol <= 0) {
        nextVol = lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 0.8;
      }
      nextMuted = false;
    } else {
      if (nextVol > 0) {
        lastNonZeroVolumeRef.current = nextVol;
      }
      nextMuted = true;
    }
    setVolume(nextVol);
    setMuted(nextMuted);
    persistVolumeState(nextVol, nextMuted);
    const el = videoRef.current;
    if (el) {
      try {
        el.volume = nextVol;
        el.muted = nextMuted;
      } catch {
        // ignore
      }
    }
  }, [videoRef]);

  const openVolumePopover = useCallback(() => {
    if (volumeCloseTimerRef.current !== null) {
      window.clearTimeout(volumeCloseTimerRef.current);
      volumeCloseTimerRef.current = null;
    }
    setOpenMenu('none');
    setVolumeOpen(true);
  }, []);

  const scheduleCloseVolumePopover = useCallback(() => {
    if (volumeDraggingRef.current) return;
    if (volumeCloseTimerRef.current !== null) {
      window.clearTimeout(volumeCloseTimerRef.current);
    }
    volumeCloseTimerRef.current = window.setTimeout(() => {
      volumeCloseTimerRef.current = null;
      if (!volumeDraggingRef.current) {
        setVolumeOpen(false);
      }
    }, 140);
  }, []);

  const updateVolumeFromClientY = useCallback(
    (clientY: number) => {
      const track = volumeTrackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = 1 - (clientY - rect.top) / rect.height;
      applyVolume(ratio);
    },
    [applyVolume],
  );

  const handleVolumeTrackPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      volumeDragCleanupRef.current?.();
      volumeDraggingRef.current = true;
      updateVolumeFromClientY(e.clientY);
      const onMove = (ev: PointerEvent) => updateVolumeFromClientY(ev.clientY);
      const cleanup = () => {
        volumeDraggingRef.current = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        if (volumeDragCleanupRef.current === cleanup) {
          volumeDragCleanupRef.current = null;
        }
        if (
          volumeWrapRef.current &&
          !volumeWrapRef.current.matches(':hover') &&
          !volumeWrapRef.current.contains(document.activeElement)
        ) {
          scheduleCloseVolumePopover();
        }
      };
      volumeDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [updateVolumeFromClientY, scheduleCloseVolumePopover],
  );

  // Release cached offscreen decoder & LRU frames whenever the underlying media source changes
  // (e.g. replacing local file or finishing a download for the same video.id).
  useEffect(() => {
    releasePreviewDecoder();
  }, [effectiveSrc, releasePreviewDecoder]);

  const togglePlayPause = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      setHasActivatedPlayback(true);
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else {
      el.pause();
    }
  }, [videoRef]);

  const requestNativeFullscreen = useCallback(() => {
    const el = videoRef.current as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (!el) return;
    setHasActivatedPlayback(true);
    try {
      if (typeof el.requestFullscreen === 'function') {
        void el.requestFullscreen().catch(() => {
          el.webkitEnterFullscreen?.();
        });
        return;
      }
      el.webkitEnterFullscreen?.();
    } catch {
      // ignore unsupported fullscreen in test environment
    }
  }, [videoRef]);

  const seekAbsolute = useCallback(
    (seconds: number) => {
      const el = videoRef.current;
      const maxSec = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
      const clamped = Math.max(0, Math.min(maxSec, seconds));
      if (clamped > 0) setHasActivatedPlayback(true);
      setCurrentTime(clamped);
      onTimeChange?.(clamped);
      if (el) {
        try {
          el.currentTime = clamped;
        } catch {
          // ignore in jsdom
        }
      }
    },
    [duration, videoRef, onTimeChange],
  );

  const handleSeekOffset = useCallback(
    (deltaSec: number) => {
      const el = videoRef.current;
      const base =
        el && Number.isFinite(el.currentTime) ? el.currentTime : currentTimeRef.current;
      seekAbsolute(base + deltaSec);
    },
    [seekAbsolute, videoRef],
  );

  // Global ⌘T / Ctrl+T shortcut to insert [mm:ss], plus Space / K (play/pause), J/L & ←/→ (±5s), and ,/. (±1/30s frame step)
  useEffect(() => {
    if (!isShortcutActive || !hasReadyVideo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const targetEl = e.target instanceof HTMLElement ? e.target : null;

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 't'
      ) {
        const isNotesTextarea =
          targetEl?.tagName === 'TEXTAREA' &&
          targetEl.getAttribute('data-testid') === 'benchmark-notes-textarea';
        if (isEditableElement(e.target) && !isNotesTextarea) return;
        e.preventDefault();
        const sec = videoRef.current?.currentTime ?? currentTimeRef.current;
        onInsertTimestamp(sec);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey || isEditableElement(e.target)) return;
      if (
        targetEl &&
        targetEl.closest(
          'button, a, input, select, textarea, [role="button"], [role="tab"], [role="slider"]',
        )
      ) {
        return;
      }

      const lower = e.key.toLowerCase();
      if (e.key === ' ' || lower === 'k') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowLeft' || lower === 'j') {
        e.preventDefault();
        handleSeekOffset(-5);
      } else if (e.key === 'ArrowRight' || lower === 'l') {
        e.preventDefault();
        handleSeekOffset(5);
      } else if (e.key === ',') {
        e.preventDefault();
        videoRef.current?.pause();
        handleSeekOffset(-1 / 30);
      } else if (e.key === '.') {
        e.preventDefault();
        videoRef.current?.pause();
        handleSeekOffset(1 / 30);
      } else if (lower === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        applyVolume((mutedRef.current ? 0 : volumeRef.current) + 0.1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        applyVolume((mutedRef.current ? 0 : volumeRef.current) - 0.1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isShortcutActive,
    hasReadyVideo,
    onInsertTimestamp,
    videoRef,
    togglePlayPause,
    handleSeekOffset,
    toggleMute,
    applyVolume,
  ]);

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) {
      try {
        videoRef.current.playbackRate = rate;
      } catch {
        // ignore in jsdom
      }
    }
  };

  const findMagnetPin = useCallback(
    (relX: number, width: number, effDuration: number): BenchmarkTimestamp | null => {
      if (effDuration <= 0 || timestamps.length === 0) return null;
      const rawSeconds = width > 0 ? (relX / width) * effDuration : 0;
      const snapSecThreshold = Math.max(1.2, effDuration * 0.018);
      let matchedPin: BenchmarkTimestamp | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const ts of timestamps) {
        const pinPx = (ts.seconds / effDuration) * width;
        const pxDist = Math.abs(pinPx - relX);
        const secDist = Math.abs(ts.seconds - rawSeconds);
        if (pxDist <= 8 || secDist <= snapSecThreshold) {
          if (secDist < bestDist) {
            bestDist = secDist;
            matchedPin = ts;
          }
        }
      }
      return matchedPin;
    },
    [timestamps],
  );

  const scrubFromClientX = (clientX: number, allowMagnetSnap = false) => {
    const bar = scrubberRef.current;
    if (!bar || duration <= 0) return;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
    if (allowMagnetSnap) {
      const snapped = findMagnetPin(relX, rect.width, duration);
      if (snapped) {
        if (onSeekToSeconds) onSeekToSeconds(snapped.seconds);
        else seekAbsolute(snapped.seconds);
        return;
      }
    }
    const ratio = Math.max(0, Math.min(1, relX / rect.width));
    seekAbsolute(ratio * duration);
  };

  const handleScrubberPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    if ((e.target as HTMLElement | null)?.closest('.wb-scrubber-pin')) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    scrubFromClientX(e.clientX, true);
    const onMove = (ev: PointerEvent) => scrubFromClientX(ev.clientX, false);
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const handleTriggerDownload = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await downloadBenchmarkVideo(video.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== '已取消') {
        setErrorMsg(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancelDownload = async () => {
    setBusy(true);
    try {
      await cancelBenchmarkDownload(video.id);
      onStageNotice?.('已取消下载');
    } catch {
      // ignore
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveLocal = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await removeBenchmarkVideoLocalFile(video.id);
      onClearDownloadProgress?.(video.id);
      const prevUrl = localBlobUrlsRef.current.get(video.id);
      if (prevUrl) {
        try {
          URL.revokeObjectURL(prevUrl);
        } catch {
          // ignore
        }
        localBlobUrlsRef.current.delete(video.id);
      }
      setLocalBlobUrls((prev) => {
        const copy = { ...prev };
        delete copy[video.id];
        return copy;
      });
      setConfirmRemoveLocal(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFilePicked = (file: File | null | undefined) => {
    if (!file) return;
    const rawPath = (file as File & { path?: string }).path || file.name;
    void attachPath(rawPath, file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleFilePicked(file);
    }
  };

  const progressFraction =
    downloadProgress && typeof downloadProgress.fraction === 'number'
      ? Math.max(0.06, Math.min(1, downloadProgress.fraction))
      : 0.12;

  const playRatio =
    duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;

  // Compute time-bound AI bands (modules 1–4 only; module 5 checklist excluded)
  const resolvedAiBands = useMemo(() => {
    const eligible = aiSegments
      .filter((seg) => seg.isTimelineBand !== false)
      .slice(0, 4);
    if (eligible.length < 2) return [];

    const validAnchors = eligible.filter(
      (s) => typeof s.startSeconds === 'number' && Number.isFinite(s.startSeconds),
    );
    const useRealAnchors = duration > 0 && validAnchors.length >= 2;

    if (!useRealAnchors) {
      return eligible.map((seg, idx, arr) => {
        const start = duration > 0 ? (idx / arr.length) * duration : 0;
        const end = duration > 0 ? ((idx + 1) / arr.length) * duration : 1;
        return {
          ...seg,
          startSec: start,
          endSec: end,
          weight: 1,
        };
      });
    }

    return eligible.map((seg, idx, arr) => {
      const fallbackStart = (idx / arr.length) * duration;
      const startSec = Math.max(
        0,
        Math.min(duration, seg.startSeconds ?? fallbackStart),
      );
      const nextAnchorStart = arr[idx + 1]?.startSeconds ?? null;
      const rawEnd =
        seg.endSeconds ??
        (nextAnchorStart !== null && nextAnchorStart > startSec
          ? nextAnchorStart
          : ((idx + 1) / arr.length) * duration);
      const endSec = Math.max(startSec + 0.5, Math.min(duration, rawEnd));
      return {
        ...seg,
        startSec,
        endSec,
        weight: Math.max(0.4, endSec - startSec),
      };
    });
  }, [aiSegments, duration]);

  const requestThumbnailSample = useCallback(
    (targetSeconds: number) => {
      if (
        thumbDisabledRef.current ||
        !hasReadyVideo ||
        !isSafeLocalThumbnailSrc(effectiveSrc)
      ) {
        return;
      }
      const bucket = Math.max(0, Math.round(targetSeconds * 2));
      const cached = thumbCacheRef.current.get(bucket);
      if (cached) {
        // Refresh LRU position
        thumbCacheRef.current.delete(bucket);
        thumbCacheRef.current.set(bucket, cached);
        setHoverState((prev) =>
          prev && prev.bucketKey === bucket ? { ...prev, thumbDataUrl: cached } : prev,
        );
        return;
      }

      if (seekInFlightRef.current) {
        pendingSeekSecRef.current = targetSeconds;
        return;
      }

      if (!previewVideoRef.current) {
        try {
          const pv = document.createElement('video');
          pv.muted = true;
          pv.playsInline = true;
          pv.preload = 'metadata';
          pv.crossOrigin = 'anonymous';
          pv.src = effectiveSrc!;
          previewVideoRef.current = pv;
        } catch {
          thumbDisabledRef.current = true;
          return;
        }
      }
      if (!previewCanvasRef.current) {
        const c = document.createElement('canvas');
        c.width = 96;
        c.height = 54;
        previewCanvasRef.current = c;
      }

      const pv = previewVideoRef.current;
      const canvas = previewCanvasRef.current;
      if (!pv || !canvas) return;

      seekInFlightRef.current = true;
      const runSeek = (sec: number) => {
        const bKey = Math.max(0, Math.round(sec * 2));
        const finishSeek = (dataUrl: string | null) => {
          seekInFlightRef.current = false;
          if (!mountedRef.current) return;
          if (dataUrl) {
            const cache = thumbCacheRef.current;
            cache.delete(bKey);
            cache.set(bKey, dataUrl);
            while (cache.size > MAX_THUMB_CACHE_FRAMES) {
              const oldest = cache.keys().next().value;
              if (oldest === undefined) break;
              cache.delete(oldest);
            }
            if (activeHoverBucketRef.current === bKey) {
              setHoverState((prev) =>
                prev && prev.bucketKey === bKey ? { ...prev, thumbDataUrl: dataUrl } : prev,
              );
            }
          }
          const nextPending = pendingSeekSecRef.current;
          pendingSeekSecRef.current = null;
          if (nextPending !== null && !thumbDisabledRef.current) {
            const nextBucket = Math.max(0, Math.round(nextPending * 2));
            if (activeHoverBucketRef.current === nextBucket) {
              requestThumbnailSample(nextPending);
            }
          }
        };

        let settled = false;
        const needsMetadata = pv.readyState < 1;
        const timeoutId = window.setTimeout(
          () => {
            if (settled) return;
            settled = true;
            pv.removeEventListener('loadedmetadata', onMetadataReady);
            pv.removeEventListener('seeked', onSeeked);
            pv.removeEventListener('error', onError);
            finishSeek(null);
          },
          needsMetadata ? 1400 : 650,
        );

        const onError = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          pv.removeEventListener('loadedmetadata', onMetadataReady);
          pv.removeEventListener('seeked', onSeeked);
          pv.removeEventListener('error', onError);
          thumbDisabledRef.current = true;
          finishSeek(null);
        };

        const onSeeked = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          pv.removeEventListener('loadedmetadata', onMetadataReady);
          pv.removeEventListener('seeked', onSeeked);
          pv.removeEventListener('error', onError);
          try {
            if (pv.videoWidth <= 0 || pv.videoHeight <= 0) {
              finishSeek(null);
              return;
            }
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              finishSeek(null);
              return;
            }
            ctx.drawImage(pv, 0, 0, canvas.width, canvas.height);
            const url = canvas.toDataURL('image/jpeg', 0.72);
            finishSeek(url);
          } catch {
            // SecurityError / tainted canvas: degrade cleanly to text-only popover
            thumbDisabledRef.current = true;
            finishSeek(null);
          }
        };

        const applyTargetSeek = () => {
          if (settled) return;
          const maxDur =
            Number.isFinite(pv.duration) && pv.duration > 0
              ? pv.duration
              : duration || sec;
          try {
            pv.currentTime = Math.max(0, Math.min(maxDur, sec));
          } catch {
            onError();
          }
        };

        const onMetadataReady = () => {
          if (settled) return;
          pv.removeEventListener('loadedmetadata', onMetadataReady);
          applyTargetSeek();
        };

        pv.addEventListener('seeked', onSeeked, { once: true });
        pv.addEventListener('error', onError, { once: true });
        if (needsMetadata) {
          pv.addEventListener('loadedmetadata', onMetadataReady, { once: true });
        } else {
          applyTargetSeek();
        }
      };

      runSeek(targetSeconds);
    },
    [duration, effectiveSrc, hasReadyVideo],
  );

  const handleScrubberPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const el = scrubberRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : 300;
      const relX = Math.max(0, Math.min(width, e.clientX - rect.left));
      const ratio = width > 0 ? relX / width : 0;
      const effDuration = duration > 0 ? duration : video.durationSeconds ?? 0;
      const rawSeconds = effDuration > 0 ? ratio * effDuration : 0;

      // Magnet snap to nearest timestamp pin within ±8px or ±max(1.2s, 1.8% duration)
      const matchedPin = findMagnetPin(relX, width, effDuration);

      const displaySeconds = matchedPin ? matchedPin.seconds : rawSeconds;
      const matchedBand =
        resolvedAiBands.find(
          (b) => displaySeconds >= b.startSec && displaySeconds <= b.endSec + 0.01,
        ) ??
        resolvedAiBands[
          Math.min(
            resolvedAiBands.length - 1,
            Math.floor(ratio * resolvedAiBands.length),
          )
        ] ??
        null;

      const bucketKey = Math.max(0, Math.round(displaySeconds * 2));
      activeHoverBucketRef.current = bucketKey;
      const cachedThumb = thumbCacheRef.current.get(bucketKey) ?? null;
      const clampedLeftPx = Math.max(56, Math.min(width - 56, relX));

      setHoverState({
        ratio,
        leftPx: clampedLeftPx,
        hoverSeconds: displaySeconds,
        bucketKey,
        matchedPin,
        matchedBand: matchedBand
          ? { indexLabel: matchedBand.indexLabel, heading: matchedBand.heading }
          : null,
        thumbDataUrl: cachedThumb,
      });

      if (hoverSettleTimerRef.current !== null) {
        window.clearTimeout(hoverSettleTimerRef.current);
      }
      if (!cachedThumb && effDuration > 0 && !thumbDisabledRef.current) {
        hoverSettleTimerRef.current = window.setTimeout(() => {
          hoverSettleTimerRef.current = null;
          requestThumbnailSample(displaySeconds);
        }, THUMB_HOVER_SETTLE_MS);
      }
    },
    [duration, video.durationSeconds, findMagnetPin, resolvedAiBands, requestThumbnailSample],
  );

  const handleScrubberPointerLeave = useCallback(() => {
    if (hoverSettleTimerRef.current !== null) {
      window.clearTimeout(hoverSettleTimerRef.current);
      hoverSettleTimerRef.current = null;
    }
    activeHoverBucketRef.current = null;
    setHoverState(null);
  }, []);

  return (
    <SketchCard variant="raised" className="wb-stage-card" data-testid="benchmark-video-stage">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          style={{ display: 'none' }}
          data-testid="benchmark-local-file-input"
          onChange={(e) => {
            handleFilePicked(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        {hasReadyVideo ? (
          <>
            <div
              className="wb-stage-surface"
              data-ready="true"
              data-aspect={isPortrait ? 'portrait' : 'landscape'}
              data-dragging={dragging ? 'true' : 'false'}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <video
                ref={videoRef}
                className="wb-stage-video"
                src={effectiveSrc ?? undefined}
                poster={video.coverUrl ?? undefined}
                preload="metadata"
                playsInline
                onClick={togglePlayPause}
                data-testid="benchmark-video-player"
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  const d = el.duration;
                  if (Number.isFinite(d) && d > 0) {
                    setDuration(d);
                    onDurationChange?.(d);
                  }
                  const vw = el.videoWidth;
                  const vh = el.videoHeight;
                  if (vw > 0 && vh > 0) {
                    setIsPortrait(vh > vw);
                  }
                  try {
                    el.volume = volumeRef.current;
                    el.muted = mutedRef.current;
                  } catch {
                    // ignore
                  }
                }}
                onVolumeChange={(e) => {
                  const el = e.currentTarget;
                  if (Number.isFinite(el.volume)) {
                    const clamped = clampVolume(el.volume);
                    if (clamped > 0) lastNonZeroVolumeRef.current = clamped;
                    setVolume(clamped);
                    setMuted(el.muted || clamped === 0);
                    persistVolumeState(clamped, el.muted || clamped === 0);
                  }
                }}
                onPlay={() => {
                  setHasActivatedPlayback(true);
                  setIsPlaying(true);
                  onPlayingChange?.(true);
                }}
                onPause={() => {
                  setIsPlaying(false);
                  onPlayingChange?.(false);
                }}
                onEnded={() => {
                  setIsPlaying(false);
                  onPlayingChange?.(false);
                }}
                onTimeUpdate={(e) => {
                  if (Number.isFinite(e.currentTarget.currentTime)) {
                    if (e.currentTarget.currentTime > 0) {
                      setHasActivatedPlayback(true);
                    }
                    setCurrentTime(e.currentTarget.currentTime);
                    onTimeChange?.(e.currentTarget.currentTime);
                  }
                }}
                onRateChange={(e) => {
                  if (Number.isFinite(e.currentTarget.playbackRate)) {
                    setPlaybackRate(e.currentTarget.playbackRate);
                  }
                }}
              />
              {!isPlaying &&
              !hasActivatedPlayback &&
              currentTime === 0 &&
              Boolean(video.coverUrl) &&
              !coverFailed ? (
                <button
                  type="button"
                  className="wb-stage-cover-overlay"
                  aria-label="播放视频"
                  onClick={togglePlayPause}
                  data-testid="benchmark-video-cover"
                >
                  <CachedMediaImage
                    src={video.coverUrl}
                    folder="workCovers"
                    cacheKey={`bm_video_${video.id}`}
                    alt={video.title}
                    className="wb-stage-cover-img"
                    onError={() => setCoverFailed(true)}
                  />
                  <span className="wb-stage-cover-play" aria-hidden="true">
                    ▶
                  </span>
                  {duration > 0 ? (
                    <span className="wb-stage-cover-duration sketch-mono tabular-nums">
                      {formatClock(duration)}
                    </span>
                  ) : null}
                </button>
              ) : null}
              {onToggleTheaterMode ? (
                <button
                  type="button"
                  className="wb-stage-theater-btn"
                  aria-pressed={theaterMode}
                  title={
                    theaterMode
                      ? '退出放大拉片 (Esc)'
                      : '放大视频并保留右侧拆解笔记区'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleTheaterMode();
                  }}
                  data-testid="benchmark-theater-toggle"
                >
                  {theaterMode ? '⤡ 退出放大' : '⤢ 放大'}
                </button>
              ) : null}
            </div>

            {/* Time-bound AI Structure Color Bands (modules 1–4; module 5 checklist excluded) */}
            {resolvedAiBands.length >= 2 ? (
              <div
                className="wb-ai-bands"
                style={{
                  gridTemplateColumns: resolvedAiBands
                    .map((b) => `${b.weight.toFixed(2)}fr`)
                    .join(' '),
                }}
                role="group"
                aria-label="AI 结构分段色带"
                data-testid="benchmark-ai-bands"
              >
                {resolvedAiBands.map((seg, idx) => (
                  <button
                    key={`${seg.indexLabel}-${idx}`}
                    type="button"
                    className="wb-ai-band"
                    data-band-idx={idx}
                    title={
                      seg.startSeconds != null
                        ? `${seg.heading} (${formatClock(seg.startSec)})`
                        : seg.heading
                    }
                    aria-label={`跳至分段：${seg.heading}`}
                    onClick={() => {
                      if (onSeekToSeconds) onSeekToSeconds(seg.startSec);
                      else seekAbsolute(seg.startSec);
                    }}
                  >
                    <span className="wb-ai-band-label">{seg.indexLabel}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {/* Custom Sketchbook Timeline Scrubber with Note Timestamp Pins & 0ms Hover Popover */}
            <div
              ref={scrubberRef}
              className="wb-scrubber-wrap"
              role="slider"
              tabIndex={0}
              aria-label="视频拉片时间轴"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(currentTime)}
              onPointerDown={handleScrubberPointerDown}
              onPointerMove={handleScrubberPointerMove}
              onPointerLeave={handleScrubberPointerLeave}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  handleSeekOffset(-3);
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  handleSeekOffset(3);
                }
              }}
              data-testid="benchmark-timeline-scrubber"
            >
              {hoverState ? (
                <div
                  className="wb-scrubber-hover-popover"
                  style={{ left: `${hoverState.leftPx}px` }}
                  data-testid="benchmark-scrubber-hover-popover"
                >
                  {hoverState.thumbDataUrl ? (
                    <img
                      src={hoverState.thumbDataUrl}
                      alt=""
                      className="wb-scrubber-hover-thumb"
                      width={96}
                      height={54}
                    />
                  ) : null}
                  <div className="wb-scrubber-hover-meta">
                    <span className="sketch-mono tabular-nums wb-scrubber-hover-clock">
                      {formatClock(hoverState.hoverSeconds)}
                    </span>
                    {hoverState.matchedBand ? (
                      <span className="wb-scrubber-hover-band">
                        {hoverState.matchedBand.heading}
                      </span>
                    ) : null}
                  </div>
                  {hoverState.matchedPin ? (
                    <div className="wb-scrubber-hover-pin">
                      <span>
                        {hoverState.matchedPin.fullText ||
                          hoverState.matchedPin.snippet ||
                          '笔记打点'}
                      </span>
                      <span className="wb-scrubber-hover-pin-cta">点击跳至打点</span>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="wb-scrubber-track">
                <div
                  className="wb-scrubber-fill"
                  style={{ width: `${(playRatio * 100).toFixed(2)}%` }}
                />
                <div
                  className="wb-scrubber-thumb"
                  style={{ left: `${(playRatio * 100).toFixed(2)}%` }}
                />
              </div>
              {duration > 0 && timestamps.length > 0
                ? timestamps
                    .filter((ts) => ts.seconds <= duration + 1)
                    .map((ts) => {
                      const pct = Math.max(
                        0,
                        Math.min(100, (ts.seconds / duration) * 100),
                      );
                      return (
                        <button
                          key={ts.token}
                          type="button"
                          className="wb-scrubber-pin"
                          style={{ left: `${pct.toFixed(2)}%` }}
                          title={`${ts.clock}${ts.snippet ? ` · ${ts.snippet}` : ''}`}
                          aria-label={`跳至笔记打点 ${ts.clock}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (onSeekToSeconds) onSeekToSeconds(ts.seconds);
                            else seekAbsolute(ts.seconds);
                          }}
                          data-testid={`timeline-pin-${ts.clock}`}
                        />
                      );
                    })
                : null}
            </div>

            <div
              ref={controlsBarRef}
              className="wb-player-controls"
              data-testid="benchmark-player-controls"
            >
              <div className="wb-inline-actions">
                <SketchButton
                  variant="quiet"
                  size="sm"
                  aria-label={isPlaying ? '暂停播放' : '播放视频'}
                  title="播放 / 暂停 (Space / K)"
                  onClick={togglePlayPause}
                  data-testid="benchmark-play-toggle"
                >
                  {isPlaying ? '⏸' : '▶'}
                </SketchButton>
                <span
                  className="sketch-mono tabular-nums"
                  style={{
                    fontSize: '11px',
                    color: 'var(--sketch-ink)',
                    fontWeight: 600,
                    padding: '0 2px',
                  }}
                  data-testid="benchmark-clock"
                >
                  {formatClock(currentTime)} / {formatClock(duration)}
                </span>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => handleSeekOffset(-3)}
                  data-testid="benchmark-seek-back"
                >
                  -3s
                </SketchButton>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => handleSeekOffset(3)}
                  data-testid="benchmark-seek-forward"
                >
                  +3s
                </SketchButton>
              </div>

              <div className="wb-inline-actions">
                {/* Hover-to-Adjust Vertical Volume Capsule + Click-to-Mute Sketch Icon */}
                {(() => {
                  const isSilent = muted || volume === 0;
                  const effectivePct = isSilent ? 0 : Math.round(volume * 100);
                  return (
                    <div
                      ref={volumeWrapRef}
                      className="wb-volume-wrap"
                      onMouseEnter={openVolumePopover}
                      onMouseLeave={scheduleCloseVolumePopover}
                      onFocusCapture={openVolumePopover}
                      onBlurCapture={(e) => {
                        const next = e.relatedTarget;
                        if (
                          next instanceof Node &&
                          volumeWrapRef.current?.contains(next)
                        ) {
                          return;
                        }
                        scheduleCloseVolumePopover();
                      }}
                      onWheel={(e) => {
                        e.preventDefault();
                        applyVolume(
                          (mutedRef.current ? 0 : volumeRef.current) +
                            (e.deltaY < 0 ? 0.05 : -0.05),
                        );
                      }}
                    >
                      <SketchButton
                        variant="quiet"
                        size="sm"
                        className="wb-volume-trigger-btn"
                        aria-pressed={isSilent}
                        aria-label={
                          isSilent
                            ? '已静音，点击取消静音'
                            : `音量 ${effectivePct}%，点击静音`
                        }
                        title="点击静音 / 取消静音 (M)，悬浮或 ↑ / ↓ 调节音量"
                        data-muted={isSilent ? 'true' : 'false'}
                        onClick={toggleMute}
                        data-testid="benchmark-volume-trigger"
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 16 16"
                          fill="none"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path
                            d="M2.25 6.15C2.25 5.87 2.47 5.65 2.75 5.65H4.95L8.25 2.95C8.58 2.68 9.05 2.91 9.05 3.33V12.67C9.05 13.09 8.58 13.32 8.25 13.05L4.95 10.35H2.75C2.47 10.35 2.25 10.13 2.25 9.85V6.15Z"
                            stroke="currentColor"
                            strokeWidth="1.3"
                          />
                          {isSilent ? (
                            <path
                              d="M11.2 6.05L14 9.95M14 6.05L11.2 9.95"
                              stroke="currentColor"
                              strokeWidth="1.3"
                            />
                          ) : volume <= 0.5 ? (
                            <path
                              d="M11.2 5.75C12.05 6.65 12.05 9.35 11.2 10.25"
                              stroke="currentColor"
                              strokeWidth="1.3"
                            />
                          ) : (
                            <>
                              <path
                                d="M10.95 5.85C11.75 6.7 11.75 9.3 10.95 10.15"
                                stroke="currentColor"
                                strokeWidth="1.3"
                              />
                              <path
                                d="M12.8 4.1C14.15 5.7 14.15 10.3 12.8 11.9"
                                stroke="currentColor"
                                strokeWidth="1.3"
                              />
                            </>
                          )}
                        </svg>
                      </SketchButton>
                      {volumeOpen ? (
                        <div className="wb-volume-popover-dock">
                          <div
                            className="wb-director-popover wb-volume-popover"
                            role="dialog"
                            aria-label="调节视频音量"
                            data-testid="benchmark-volume-popover"
                          >
                            <span
                              className="wb-volume-percent sketch-mono tabular-nums"
                              data-testid="benchmark-volume-percent"
                            >
                              {effectivePct}%
                            </span>
                            <button
                              type="button"
                              className="wb-volume-step-btn"
                              aria-label="调大音量"
                              title="调大音量 (+10%)"
                              onClick={() =>
                                applyVolume(
                                  (mutedRef.current ? 0 : volumeRef.current) + 0.1,
                                )
                              }
                              data-testid="benchmark-volume-up"
                            >
                              <svg
                                width="10"
                                height="10"
                                viewBox="0 0 12 12"
                                fill="none"
                                strokeLinecap="round"
                                aria-hidden="true"
                              >
                                <path
                                  d="M6 2.5V9.5M2.5 6H9.5"
                                  stroke="currentColor"
                                  strokeWidth="1.4"
                                />
                              </svg>
                            </button>
                            <div
                              ref={volumeTrackRef}
                              className="wb-volume-track-wrap"
                              role="slider"
                              tabIndex={0}
                              aria-label="视频音量滑块"
                              aria-orientation="vertical"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={effectivePct}
                              onPointerDown={handleVolumeTrackPointerDown}
                              onKeyDown={(e) => {
                                if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                                  e.preventDefault();
                                  applyVolume(
                                    (mutedRef.current ? 0 : volumeRef.current) + 0.05,
                                  );
                                } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                                  e.preventDefault();
                                  applyVolume(
                                    (mutedRef.current ? 0 : volumeRef.current) - 0.05,
                                  );
                                } else if (e.key === 'Home') {
                                  e.preventDefault();
                                  applyVolume(0);
                                } else if (e.key === 'End') {
                                  e.preventDefault();
                                  applyVolume(1);
                                }
                              }}
                              data-testid="benchmark-volume-slider"
                            >
                              <div className="wb-volume-track">
                                <div
                                  className="wb-volume-fill"
                                  style={{ height: `${effectivePct}%` }}
                                />
                                <div
                                  className="wb-volume-thumb"
                                  style={{ bottom: `${effectivePct}%` }}
                                />
                              </div>
                            </div>
                            <button
                              type="button"
                              className="wb-volume-step-btn"
                              aria-label="调小音量"
                              title="调小音量 (-10%)"
                              onClick={() =>
                                applyVolume(
                                  (mutedRef.current ? 0 : volumeRef.current) - 0.1,
                                )
                              }
                              data-testid="benchmark-volume-down"
                            >
                              <svg
                                width="10"
                                height="10"
                                viewBox="0 0 12 12"
                                fill="none"
                                strokeLinecap="round"
                                aria-hidden="true"
                              >
                                <path
                                  d="M2.5 6H9.5"
                                  stroke="currentColor"
                                  strokeWidth="1.4"
                                />
                              </svg>
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                {/* Speed Dropdown */}
                <div className="wb-director-menu-wrap">
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    aria-expanded={openMenu === 'speed'}
                    aria-haspopup="menu"
                    onClick={() => setOpenMenu((m) => (m === 'speed' ? 'none' : 'speed'))}
                    data-testid="benchmark-speed-trigger"
                  >
                    <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <span>{playbackRate}×</span>
                      <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                        <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  </SketchButton>
                  {openMenu === 'speed' ? (
                    <div
                      className="wb-director-popover"
                      role="menu"
                      aria-label="播放倍速"
                    >
                      {SPEED_OPTIONS.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          role="menuitemradio"
                          aria-checked={Math.abs(playbackRate - rate) < 0.01}
                          className="wb-director-menu-item tabular-nums"
                          onClick={() => {
                            handleSpeedChange(rate);
                            setOpenMenu('none');
                          }}
                          data-testid={`benchmark-speed-${rate}`}
                        >
                          <span>{rate}×</span>
                          {Math.abs(playbackRate - rate) < 0.01 ? <span>✓</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                <SketchButton
                  variant="primaryInk"
                  size="sm"
                  title={`插入当前时间码到拆解笔记 (${TIMESTAMP_SHORTCUT})`}
                  onClick={() => {
                    const sec = videoRef.current?.currentTime ?? currentTime;
                    onInsertTimestamp(sec);
                  }}
                  data-testid="benchmark-insert-timestamp-btn"
                >
                  插时间码 {TIMESTAMP_SHORTCUT}
                </SketchButton>

                {/* Shortcuts Disclosure [?] */}
                <div className="wb-director-menu-wrap">
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    aria-label="拉片快捷键说明"
                    aria-expanded={openMenu === 'shortcuts'}
                    onClick={() =>
                      setOpenMenu((m) => (m === 'shortcuts' ? 'none' : 'shortcuts'))
                    }
                    data-testid="benchmark-shortcuts-btn"
                  >
                    ?
                  </SketchButton>
                  {openMenu === 'shortcuts' ? (
                    <div
                      className="wb-director-popover wb-director-popover--wide"
                      role="dialog"
                      aria-label="拉片快捷键"
                    >
                      <div className="wb-director-popover-title">拉片快捷键</div>
                      <div className="wb-director-shortcut-row">
                        <span>Space / K</span>
                        <span>播放 / 暂停</span>
                      </div>
                      <div className="wb-director-shortcut-row">
                        <span>J / L / ← / →</span>
                        <span>快退 / 快进 5 秒</span>
                      </div>
                      <div className="wb-director-shortcut-row">
                        <span>, / .</span>
                        <span>逐帧微调</span>
                      </div>
                      <div className="wb-director-shortcut-row">
                        <span>{TIMESTAMP_SHORTCUT}</span>
                        <span>插入当前时间码</span>
                      </div>
                      <div className="wb-director-shortcut-row">
                        <span>M</span>
                        <span>静音 / 取消静音</span>
                      </div>
                      <div className="wb-director-shortcut-row">
                        <span>↑ / ↓</span>
                        <span>调大 / 调小音量</span>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Overflow Menu [⋯] */}
                <div className="wb-director-menu-wrap">
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    aria-label="更多视频操作"
                    aria-expanded={openMenu === 'more'}
                    aria-haspopup="menu"
                    onClick={() => setOpenMenu((m) => (m === 'more' ? 'none' : 'more'))}
                    data-testid="benchmark-more-menu-btn"
                  >
                    ⋯
                  </SketchButton>
                  {openMenu === 'more' ? (
                    <div
                      className="wb-director-popover wb-director-popover--wide"
                      role="menu"
                      aria-label="本地视频文件操作"
                    >
                      <div className="wb-director-popover-meta tabular-nums">
                        {video.localVideoFilename || '已缓存本地视频'}
                        {video.fileSizeBytes ? ` · ${formatFileSize(video.fileSizeBytes)}` : ''}
                      </div>
                      <button
                        type="button"
                        role="menuitem"
                        className="wb-director-menu-item"
                        onClick={() => {
                          setOpenMenu('none');
                          requestNativeFullscreen();
                        }}
                        data-testid="benchmark-native-fullscreen-btn"
                      >
                        原画全屏播放
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wb-director-menu-item"
                        onClick={() => {
                          setOpenMenu('none');
                          fileInputRef.current?.click();
                        }}
                        data-testid="benchmark-replace-local-btn"
                      >
                        替换本地视频…
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wb-director-menu-item wb-director-menu-item--danger"
                        onClick={() => {
                          setOpenMenu('none');
                          setConfirmRemoveLocal(true);
                        }}
                        data-testid="benchmark-remove-local-btn"
                      >
                        删除本地缓存视频
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            {confirmRemoveLocal ? (
              <div
                className="sketch-feedback sketch-feedback--error"
                data-testid="benchmark-remove-local-confirm"
              >
                <div className="wb-toolbar-row">
                  <span>
                    仅删除本地视频释放空间，完整保留拆解笔记、口播逐字稿和 AI 拆解。
                  </span>
                  <div className="wb-inline-actions">
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleRemoveLocal()}
                      data-testid="benchmark-confirm-remove-local-btn"
                    >
                      确认删本地视频
                    </SketchButton>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      disabled={busy}
                      onClick={() => setConfirmRemoveLocal(false)}
                    >
                      取消
                    </SketchButton>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        ) : effectiveState === 'downloading' ? (
          <div className="wb-stage-strip" data-testid="benchmark-downloading-strip">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 240px' }}>
              <div className="wb-toolbar-row">
                <strong style={{ fontSize: 'var(--text-secondary)' }}>
                  {downloadProgress?.stageText || '正在下载视频…'}
                </strong>
                <span className="tabular-nums" style={{ fontSize: 'var(--text-caption)' }}>
                  {Math.round(progressFraction * 100)}%
                </span>
              </div>
              <div className="sketch-progress-track" style={{ height: 6 }}>
                <div
                  className="sketch-progress-fill"
                  style={{ width: `${Math.round(progressFraction * 100)}%` }}
                />
              </div>
            </div>
            <SketchButton
              variant="quiet"
              size="sm"
              disabled={busy}
              onClick={() => void handleCancelDownload()}
              data-testid="benchmark-cancel-download-btn"
            >
              取消下载
            </SketchButton>
          </div>
        ) : effectiveState === 'failed' ? (
          <div
            className="wb-stage-strip"
            data-dragging={dragging ? 'true' : 'false'}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            data-testid="benchmark-failed-strip"
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 220px' }}>
              <strong
                style={{
                  fontSize: 'var(--text-secondary)',
                  color: 'var(--sketch-negative-red)',
                }}
              >
                ⚠ 本地视频暂未下载成功
              </strong>
              <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                {downloadProgress?.error || video.downloadError || '可重试下载或直接导入本地 MP4'}
              </span>
            </div>
            <div className="wb-inline-actions">
              <SketchButton
                variant="primaryInk"
                size="sm"
                disabled={busy}
                onClick={() => void handleTriggerDownload()}
                data-testid="benchmark-retry-download-btn"
              >
                重试下载
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                data-testid="benchmark-import-local-btn"
              >
                导入本地…
              </SketchButton>
              <SketchButton
                variant="inline"
                size="sm"
                onClick={() => setShowPathInput((v) => !v)}
              >
                输入路径
              </SketchButton>
            </div>
          </div>
        ) : (
          <div
            className="wb-stage-strip"
            data-dragging={dragging ? 'true' : 'false'}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            data-testid="benchmark-pending-strip"
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 220px' }}>
              <strong style={{ fontSize: 'var(--text-secondary)' }}>尚未缓存本地视频</strong>
              <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                {ytDlpReady
                  ? '可自动下载无水印/源视频，或拖入本地 MP4 逐帧拉片'
                  : '支持无水印直链下载（兜底需安装 yt-dlp），或拖入本地 MP4'}
              </span>
            </div>
            <div className="wb-inline-actions">
              <SketchButton
                variant="primaryInk"
                size="sm"
                disabled={busy}
                onClick={() => void handleTriggerDownload()}
                data-testid="benchmark-download-btn"
              >
                下载视频
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                data-testid="benchmark-import-local-btn"
              >
                导入本地…
              </SketchButton>
              <SketchButton
                variant="inline"
                size="sm"
                onClick={() => setShowPathInput((v) => !v)}
              >
                输入路径
              </SketchButton>
            </div>
          </div>
        )}

        {showPathInput ? (
          <div className="wb-toolbar-row" data-testid="benchmark-manual-path-row">
            <input
              type="text"
              className="sketch-input"
              style={{ flex: '1 1 220px' }}
              placeholder="粘贴本地视频路径（mp4 / mov / m4v / mkv / webm）"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              data-testid="benchmark-manual-path-input"
            />
            <SketchButton
              variant="quiet"
              size="sm"
              disabled={busy || !manualPath.trim()}
              onClick={() => void attachPath(manualPath)}
              data-testid="benchmark-manual-path-submit"
            >
              关联视频
            </SketchButton>
          </div>
        ) : null}

        {errorMsg ? (
          <div className="sketch-feedback sketch-feedback--error" role="alert">
            {errorMsg}
          </div>
        ) : null}
      </div>
    </SketchCard>
  );
}

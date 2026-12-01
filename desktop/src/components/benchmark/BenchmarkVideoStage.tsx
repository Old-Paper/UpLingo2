import {
  useCallback,
  useEffect,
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
import { SketchButton, SketchCard } from '../sketchbook';
import {
  formatClock,
  formatFileSize,
  type BenchmarkTimestamp,
} from '../../domain/benchmark';
import { formatPrimaryShortcut } from '../../domain/shortcuts';
import { isEditableElement } from '../../state/navigation';

const TIMESTAMP_SHORTCUT = formatPrimaryShortcut('T');

const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;

export interface BenchmarkVideoStageProps {
  video: BenchmarkVideoDto;
  downloadProgress: MediaDownloadProgressEvent | null;
  ytDlpReady: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  timestamps?: BenchmarkTimestamp[];
  isShortcutActive: boolean;
  onInsertTimestamp: (seconds: number) => void;
  onSeekToSeconds?: (seconds: number) => void;
  onClearDownloadProgress?: (videoId: string) => void;
  onStageNotice?: (msg: string) => void;
}

export function BenchmarkVideoStage({
  video,
  downloadProgress,
  ytDlpReady,
  videoRef,
  timestamps = [],
  isShortcutActive,
  onInsertTimestamp,
  onSeekToSeconds,
  onClearDownloadProgress,
  onStageNotice,
}: BenchmarkVideoStageProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const localBlobUrlsRef = useRef<Record<string, string>>({});
  const currentTimeRef = useRef(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(video.durationSeconds ?? 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPortrait, setIsPortrait] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [showPathInput, setShowPathInput] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [confirmRemoveLocal, setConfirmRemoveLocal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [localBlobUrls, setLocalBlobUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    currentTimeRef.current = 0;
    setCurrentTime(0);
    setDuration(video.durationSeconds ?? 0);
    setIsPlaying(false);
    setIsPortrait(
      video.platform === '抖音' ||
        video.platform === 'TikTok' ||
        video.platform === '小红书' ||
        video.platform === '视频号',
    );
    setPlaybackRate(1);
    setConfirmRemoveLocal(false);
    setShowPathInput(false);
    setErrorMsg(null);
  }, [video.id, video.durationSeconds, video.platform]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const u of Object.values(localBlobUrlsRef.current)) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
      localBlobUrlsRef.current = {};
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
        const prevUrl = localBlobUrlsRef.current[video.id];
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
            localBlobUrlsRef.current[video.id] = blobUrl;
            setLocalBlobUrls((prev) => ({ ...prev, [video.id]: blobUrl }));
          } catch {
            // ignore
          }
        } else if (prevUrl) {
          try {
            URL.revokeObjectURL(prevUrl);
          } catch {
            // ignore
          }
          delete localBlobUrlsRef.current[video.id];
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

  const togglePlayPause = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else {
      el.pause();
    }
  }, [videoRef]);

  const seekAbsolute = useCallback(
    (seconds: number) => {
      const el = videoRef.current;
      const maxSec = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
      const clamped = Math.max(0, Math.min(maxSec, seconds));
      setCurrentTime(clamped);
      if (el) {
        try {
          el.currentTime = clamped;
        } catch {
          // ignore in jsdom
        }
      }
    },
    [duration, videoRef],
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

  const scrubFromClientX = (clientX: number) => {
    const bar = scrubberRef.current;
    if (!bar || duration <= 0) return;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    seekAbsolute(ratio * duration);
  };

  const handleScrubberPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    if ((e.target as HTMLElement | null)?.closest('.wb-scrubber-pin')) return;
    e.preventDefault();
    scrubFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => scrubFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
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
      const prevUrl = localBlobUrlsRef.current[video.id];
      if (prevUrl) {
        try {
          URL.revokeObjectURL(prevUrl);
        } catch {
          // ignore
        }
        delete localBlobUrlsRef.current[video.id];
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
                preload="metadata"
                playsInline
                onClick={togglePlayPause}
                data-testid="benchmark-video-player"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setDuration(d);
                  const vw = e.currentTarget.videoWidth;
                  const vh = e.currentTarget.videoHeight;
                  if (vw > 0 && vh > 0) {
                    setIsPortrait(vh > vw);
                  }
                }}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onTimeUpdate={(e) => {
                  if (Number.isFinite(e.currentTarget.currentTime)) {
                    setCurrentTime(e.currentTarget.currentTime);
                  }
                }}
                onRateChange={(e) => {
                  if (Number.isFinite(e.currentTarget.playbackRate)) {
                    setPlaybackRate(e.currentTarget.playbackRate);
                  }
                }}
              />
            </div>

            {/* Custom Sketchbook Timeline Scrubber with Note Timestamp Pins */}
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

            <div className="wb-player-controls" data-testid="benchmark-player-controls">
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
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => handleSeekOffset(-3)}
                  data-testid="benchmark-seek-back"
                >
                  -3秒
                </SketchButton>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => handleSeekOffset(3)}
                  data-testid="benchmark-seek-forward"
                >
                  +3秒
                </SketchButton>
                <span
                  className="sketch-mono tabular-nums"
                  style={{
                    fontSize: 'var(--text-caption)',
                    color: 'var(--sketch-ink)',
                    fontWeight: 600,
                    padding: '0 4px',
                  }}
                  data-testid="benchmark-clock"
                >
                  {formatClock(currentTime)} / {formatClock(duration)}
                </span>
              </div>

              <div className="wb-inline-actions">
                <div className="wb-inline-actions" role="group" aria-label="播放倍速">
                  {SPEED_OPTIONS.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      className="sketch-chip tabular-nums"
                      style={{ padding: '2px 7px', minHeight: 24, fontSize: 11 }}
                      aria-pressed={Math.abs(playbackRate - rate) < 0.01}
                      onClick={() => handleSpeedChange(rate)}
                      data-testid={`benchmark-speed-${rate}`}
                    >
                      {rate}×
                    </button>
                  ))}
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
              </div>
            </div>

            <div
              className="wb-toolbar-row"
              style={{
                fontSize: '11px',
                color: 'var(--sketch-ink-muted)',
              }}
            >
              <span className="tabular-nums">
                {video.localVideoFilename || '已缓存本地视频'}
                {video.fileSizeBytes ? ` · ${formatFileSize(video.fileSizeBytes)}` : ''}
                {' · '}
                <span>快捷键：J/K/L 控速 · ,/. 逐帧 · {TIMESTAMP_SHORTCUT} 打点</span>
              </span>
              <div className="wb-inline-actions">
                <SketchButton
                  variant="inline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  data-testid="benchmark-replace-local-btn"
                >
                  替换视频…
                </SketchButton>
                <SketchButton
                  variant="inline"
                  size="sm"
                  onClick={() => setConfirmRemoveLocal(true)}
                  data-testid="benchmark-remove-local-btn"
                >
                  删本地视频
                </SketchButton>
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
                      variant="primaryInk"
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
              variant="primaryInk"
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

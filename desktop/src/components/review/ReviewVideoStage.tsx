import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import { getMediaPlaybackUrl } from '../../api';
import { SketchButton, SketchCard } from '../sketchbook';

const CONTROLLED_MEDIA_PREFIX = /^(benchmarks|avatars|covers)\//i;
const MAX_CACHED_REVIEW_BLOB_URLS = 8;

export interface ReviewVideoStageHandle {
  focusOrPick: () => void;
}

export interface ReviewVideoStageProps {
  localVideoPath: string | null;
  onAttachPath: (nextPath: string) => void;
  onUnlinkVideo: () => void;
}

export const ReviewVideoStage = forwardRef<ReviewVideoStageHandle, ReviewVideoStageProps>(
  function ReviewVideoStage({ localVideoPath, onAttachPath, onUnlinkVideo }, ref) {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const stageContainerRef = useRef<HTMLDivElement | null>(null);
    const videoElementRef = useRef<HTMLVideoElement | null>(null);
    const blobUrlsRef = useRef<Map<string, string>>(new Map());
    const [blobByPath, setBlobByPath] = useState<Record<string, string>>({});
    const [controlledUrl, setControlledUrl] = useState<string | null>(null);
    const [dragging, setDragging] = useState(false);
    const [playbackError, setPlaybackError] = useState<string | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        focusOrPick: () => {
          if (localVideoPath) {
            stageContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            videoElementRef.current?.focus();
          } else {
            fileInputRef.current?.click();
          }
        },
      }),
      [localVideoPath],
    );

  const isControlledRelative = Boolean(
    localVideoPath && CONTROLLED_MEDIA_PREFIX.test(localVideoPath.trim()),
  );

    useEffect(() => {
      if (!localVideoPath) return;
      const map = blobUrlsRef.current;
      const hit = map.get(localVideoPath);
      if (hit !== undefined) {
        map.delete(localVideoPath);
        map.set(localVideoPath, hit);
      }
    }, [localVideoPath]);

    useEffect(() => {
      let active = true;
    setPlaybackError(null);
    if (!localVideoPath || !isControlledRelative) {
      setControlledUrl(null);
      return;
    }
    void getMediaPlaybackUrl(localVideoPath.trim())
      .then((url) => {
        if (active) setControlledUrl(url);
      })
      .catch((err) => {
        if (active) {
          setControlledUrl(null);
          setPlaybackError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [localVideoPath, isControlledRelative]);

  useEffect(() => {
    return () => {
      for (const url of blobUrlsRef.current.values()) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      blobUrlsRef.current.clear();
    };
  }, []);

  const attachFile = (file: File | null | undefined) => {
    if (!file) return;
    const rawPath = (file as File & { path?: string }).path?.trim() || file.name;
    let nextBlob = '';
    try {
      nextBlob = URL.createObjectURL(file);
    } catch {
      nextBlob = '';
    }
    if (nextBlob) {
      const map = blobUrlsRef.current;
      const prevUrl = map.get(rawPath);
      if (prevUrl && prevUrl !== nextBlob) {
        try {
          URL.revokeObjectURL(prevUrl);
        } catch {
          // ignore
        }
      }
      map.delete(rawPath);
      map.set(rawPath, nextBlob);
      const evictedPaths: string[] = [];
      while (map.size > MAX_CACHED_REVIEW_BLOB_URLS) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestUrl = map.get(oldestKey);
        map.delete(oldestKey);
        evictedPaths.push(oldestKey);
        if (oldestUrl) {
          try {
            URL.revokeObjectURL(oldestUrl);
          } catch {
            // ignore
          }
        }
      }
      setBlobByPath((prev) => {
        const next = { ...prev, [rawPath]: nextBlob };
        for (const k of evictedPaths) delete next[k];
        return next;
      });
    }
    setPlaybackError(null);
    onAttachPath(rawPath);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      attachFile(file);
    }
  };

  const activeBlobUrl = localVideoPath ? blobByPath[localVideoPath] ?? null : null;
  const videoSrc = isControlledRelative ? controlledUrl : activeBlobUrl;

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="video/*"
      style={{ display: 'none' }}
      data-testid="review-video-file-input"
      onChange={(e) => {
        attachFile(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );

  // Quiet single-line drop bar when no video is attached yet (zero bloated empty card!)
  if (!localVideoPath && !videoSrc) {
    return (
      <div
        className="wb-stage-compact-bar"
        data-dragging={dragging ? 'true' : 'false'}
        data-testid="review-video-stage"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        {fileInput}
        <span style={{ fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
          回看成片（可选）：拖入或选择导出的本地视频对照复盘前 3 秒
        </span>
        <SketchButton
          variant="quiet"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          data-testid="review-video-select-btn"
        >
          选择本地视频…
        </SketchButton>
      </div>
    );
  }

  return (
    <div ref={stageContainerRef} style={{ minWidth: 0 }}>
      <SketchCard variant="raised" data-testid="review-video-stage">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="wb-toolbar-row">
            <strong style={{ fontSize: 'var(--text-section-title)' }}>回看成片</strong>
            <div className="wb-inline-actions">
              {fileInput}
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                data-testid="review-video-select-btn"
              >
                更换…
              </SketchButton>
              <SketchButton
                variant="inline"
                size="sm"
                onClick={onUnlinkVideo}
                data-testid="review-video-unlink-btn"
              >
                取消关联
              </SketchButton>
            </div>
          </div>

          {videoSrc ? (
            <div
              className="wb-stage-surface"
              data-dragging={dragging ? 'true' : 'false'}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <video
                ref={videoElementRef}
                className="wb-stage-video"
                src={videoSrc}
                controls
                preload="metadata"
                data-testid="review-video-player"
                onError={() =>
                  setPlaybackError('视频流加载失败，请检查文件或重新拖入本地视频。')
                }
              />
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
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 'var(--text-secondary)', fontWeight: 600 }}>
                  找不到或受限：请重新选择或拖入视频文件
                </span>
                <span
                  className="sketch-mono"
                  style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}
                >
                  {localVideoPath}
                </span>
              </div>
            </div>
          )}

          {playbackError ? (
            <div className="sketch-feedback sketch-feedback--error" role="alert">
              {playbackError}
            </div>
          ) : null}
        </div>
      </SketchCard>
    </div>
  );
});

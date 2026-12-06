import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  addBenchmarkVideo,
  checkLocalEnvironment,
  deleteBenchmarkVideo,
  downloadBenchmarkVideo,
  finalizeBenchmarkVideoDelete,
  openExternalUrl,
  parseBenchmarkVideoLink,
  refreshBenchmarks,
  subscribeDownloadProgress,
  subscribeRefreshProgress,
  subscribeTranscribeProgress,
  undoDeleteBenchmarkVideo,
  updateBenchmarkVideo,
  type BenchmarkVideoDto,
  type GatewayRefreshProgressEvent,
  type MediaDownloadProgressEvent,
  type TranscribeProgressEvent,
} from '../api';
import { BenchmarkAccountModal } from '../components/benchmark/BenchmarkAccountModal';
import { BenchmarkBloggerDetail } from '../components/benchmark/BenchmarkBloggerDetail';
import {
  BenchmarkStudyWorkspace,
  parseAiModules,
  type StudySaveStatus,
  type StudyTab,
} from '../components/benchmark/BenchmarkStudyWorkspace';
import { BenchmarkVideoStage } from '../components/benchmark/BenchmarkVideoStage';
import { extractShareUrl } from '../domain/commandParser';
import {
  CachedMediaImage,
  formatCompactNumber,
  LineArtEmptyState,
  normalizePlatformName,
  PlatformLogo,
  SketchButton,
  SplitPaneResizer,
  useResizablePaneWidth,
} from '../components/sketchbook';
import {
  BENCHMARK_VIDEO_LIMIT,
  BENCHMARK_VIDEO_PLATFORMS,
  computeBenchmarkAccountSummary,
  extractBenchmarkTimestamps,
  fallbackBenchmarkTitle,
  formatClock,
  formatTimestampToken,
} from '../domain/benchmark';
import { addDaysToCivilDay, extractLocalDateKey, getLocalTodayDay } from '../domain/followerTrends';
import { computeHookAndBenchmarkWinRates } from '../domain/workReview';
import { isMacOverlayRuntime } from '../hooks/useDesktopWindowPolish';
import { useAccountUndo } from '../state/accountUndo';
import { isEditableElement, useNavigation } from '../state/navigation';
import { useSchedulePrefill } from '../state/workbenchDraft';
import { useWorkspace } from '../state/workspace';

type SidebarTab = 'videos' | 'bloggers';

const SIDEBAR_TAB_KEY = 'inchwise.ui.benchmarkSidebarTab';

function readSidebarTabPref(): SidebarTab {
  try {
    return window.localStorage.getItem(SIDEBAR_TAB_KEY) === 'bloggers'
      ? 'bloggers'
      : 'videos';
  } catch {
    return 'videos';
  }
}

function writeSidebarTabPref(tab: SidebarTab): void {
  try {
    window.localStorage.setItem(SIDEBAR_TAB_KEY, tab);
  } catch {
    // ignore
  }
}

export function BenchmarkPage() {
  const { snapshot } = useWorkspace();
  const {
    activeTab,
    globalBrand,
    isSetupWizardOpen,
    selectedBenchmarkVideoId,
    pendingBenchmarkTimestampSec,
    clearPendingBenchmarkTimestampSec,
    navigateTo,
  } = useNavigation();
  const { setSchedulePrefill } = useSchedulePrefill();
  const { registerUndoAction } = useAccountUndo();
  const listPane = useResizablePaneWidth('benchmarkList', 292, 240, 420);

  const todayDay = getLocalTodayDay();
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(() => readSidebarTabPref());
  const [platformFilter, setPlatformFilter] = useState<string>('全部平台');

  const [quickLinkInput, setQuickLinkInput] = useState('');
  const [quickAdding, setQuickAdding] = useState(false);
  const quickAddingRef = useRef(false);
  const [quickStatusLabel, setQuickStatusLabel] = useState<string | null>(null);
  const [quickStatusError, setQuickStatusError] = useState(false);

  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(
    () => selectedBenchmarkVideoId ?? null,
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [studyTab, setStudyTab] = useState<StudyTab>('notes');
  const [focusMode, setFocusMode] = useState(false);
  const [theaterMode, setTheaterMode] = useState(false);
  const [playbackTime, setPlaybackTime] = useState(0);
  const [stageDuration, setStageDuration] = useState(0);
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);

  const [notesDraft, setNotesDraft] = useState('');
  const [saveStatus, setSaveStatus] = useState<StudySaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDeleteVideo, setConfirmDeleteVideo] = useState(false);
  const [failedThumbIds, setFailedThumbIds] = useState<Set<string>>(() => new Set());

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const refreshingAllRef = useRef(false);
  const deletingVideoRef = useRef(false);
  const [refreshProgress, setRefreshProgress] =
    useState<GatewayRefreshProgressEvent | null>(null);

  const [ytDlpReady, setYtDlpReady] = useState(false);
  const [downloadProgressMap, setDownloadProgressMap] = useState<
    Record<string, MediaDownloadProgressEvent>
  >({});
  const [transcribeProgressMap, setTranscribeProgressMap] = useState<
    Record<string, TranscribeProgressEvent>
  >({});

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const mountedRef = useRef(true);
  const lastAutoFlushSigRef = useRef<string | null>(null);
  const filterFlushGenRef = useRef(0);
  const flushNotesSaveRef = useRef<() => Promise<boolean>>(async () => true);
  const latestNotesRef = useRef<{ videoId: string | null; notes: string }>({
    videoId: null,
    notes: '',
  });

  const allVideos = snapshot?.benchmarkVideos ?? [];
  const allAccounts = snapshot?.benchmarkAccounts ?? [];

  // Honor external jump from Command Palette (⌘K) or cross-tab navigation
  useEffect(() => {
    if (!selectedBenchmarkVideoId) return;
    if (allVideos.some((v) => v.id === selectedBenchmarkVideoId)) {
      setPlatformFilter('全部平台');
      setSidebarTab('videos');
      writeSidebarTabPref('videos');
      setSelectedVideoId(selectedBenchmarkVideoId);
    }
  }, [selectedBenchmarkVideoId, allVideos]);

  const filteredVideos = useMemo(() => {
    if (platformFilter === '全部平台') return allVideos;
    return allVideos.filter((v) => normalizePlatformName(v.platform) === platformFilter);
  }, [allVideos, platformFilter]);

  const filteredAccounts = useMemo(() => {
    if (platformFilter === '全部平台') return allAccounts;
    return allAccounts.filter((a) => normalizePlatformName(a.platform) === platformFilter);
  }, [allAccounts, platformFilter]);

  // Subscribe to progress events & local env
  useEffect(() => {
    let active = true;
    const unsubs: Array<() => void> = [];

    void checkLocalEnvironment()
      .then((rep) => {
        if (!active) return;
        const ytdlp = rep.tools.find((t) => t.id === 'yt-dlp');
        setYtDlpReady(ytdlp?.status === 'ready');
      })
      .catch(() => {});

    void subscribeDownloadProgress((ev) => {
      if (!active) return;
      setDownloadProgressMap((prev) => ({ ...prev, [ev.videoId]: ev }));
    }).then((fn) => {
      if (active) unsubs.push(fn);
      else fn();
    });

    void subscribeTranscribeProgress((ev) => {
      if (!active) return;
      setTranscribeProgressMap((prev) => ({ ...prev, [ev.videoId]: ev }));
    }).then((fn) => {
      if (active) unsubs.push(fn);
      else fn();
    });

    void subscribeRefreshProgress((ev) => {
      if (!active || ev.stage !== 'benchmark') return;
      setRefreshProgress(ev);
    }).then((fn) => {
      if (active) unsubs.push(fn);
      else fn();
    });

    return () => {
      active = false;
      for (const fn of unsubs) fn();
    };
  }, []);

  // Ensure valid selection (flush dirty notes before filter-driven video switch)
  useEffect(() => {
    const sig = `${filteredVideos.map((v) => v.id).join(',')}|${selectedVideoId ?? ''}`;
    if (filteredVideos.length === 0) {
      if (
        dirtyRef.current &&
        latestNotesRef.current.videoId &&
        lastAutoFlushSigRef.current !== sig
      ) {
        lastAutoFlushSigRef.current = sig;
        void flushNotesSaveRef.current();
      }
      if (allVideos.length === 0) setSelectedVideoId(null);
    } else if (filteredVideos.some((v) => v.id === selectedVideoId)) {
      lastAutoFlushSigRef.current = null;
    } else {
      const nextId = filteredVideos[0].id;
      if ((dirtyRef.current || saveStatus === 'error') && latestNotesRef.current.videoId) {
        if (lastAutoFlushSigRef.current === sig) return;
        lastAutoFlushSigRef.current = sig;
        const gen = ++filterFlushGenRef.current;
        void flushNotesSaveRef.current().then((ok) => {
          if (!mountedRef.current || gen !== filterFlushGenRef.current) return;
          if (ok) {
            setSelectedVideoId(nextId);
          }
        });
      } else {
        lastAutoFlushSigRef.current = null;
        setSelectedVideoId(nextId);
      }
    }
  }, [filteredVideos, allVideos.length, selectedVideoId, saveStatus]);

  useEffect(() => {
    if (filteredAccounts.length === 0) {
      if (allAccounts.length === 0) setSelectedAccountId(null);
    } else if (!filteredAccounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId(filteredAccounts[0].id);
    }
  }, [filteredAccounts, allAccounts.length, selectedAccountId]);

  const selectedVideo = useMemo(
    () =>
      allVideos.find((v) => v.id === selectedVideoId) ?? filteredVideos[0] ?? null,
    [allVideos, filteredVideos, selectedVideoId],
  );

  const winRates = useMemo(
    () => computeHookAndBenchmarkWinRates(snapshot),
    [snapshot],
  );

  const macOverlay = isMacOverlayRuntime();
  const isTheaterActive = theaterMode && sidebarTab === 'videos' && Boolean(selectedVideo);

  useEffect(() => {
    if (!selectedVideo || sidebarTab !== 'videos' || activeTab !== 'benchmarks') {
      setTheaterMode(false);
    }
  }, [selectedVideo, sidebarTab, activeTab]);

  useLayoutEffect(() => {
    if (isTheaterActive) {
      document.documentElement.dataset.benchmarkTheater = 'true';
    } else {
      delete document.documentElement.dataset.benchmarkTheater;
    }
    return () => {
      delete document.documentElement.dataset.benchmarkTheater;
    };
  }, [isTheaterActive]);

  useEffect(() => {
    if (!theaterMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (
        document.querySelector(
          'dialog[open], .wb-director-popover, .wb-selection-toolbar',
        )
      ) {
        return;
      }
      e.preventDefault();
      setTheaterMode(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [theaterMode]);

  const selectedAccount = useMemo(
    () =>
      allAccounts.find((a) => a.id === selectedAccountId) ??
      filteredAccounts[0] ??
      null,
    [allAccounts, filteredAccounts, selectedAccountId],
  );

  const noteTimestamps = useMemo(
    () => extractBenchmarkTimestamps(notesDraft),
    [notesDraft],
  );

  // Sync draft when selectedVideo changes
  const loadedVideoIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedVideo) {
      loadedVideoIdRef.current = null;
      latestNotesRef.current = { videoId: null, notes: '' };
      setNotesDraft('');
      setSaveStatus('idle');
      setSaveError(null);
      setConfirmDeleteVideo(false);
      dirtyRef.current = false;
      return;
    }
    if (loadedVideoIdRef.current !== selectedVideo.id) {
      loadedVideoIdRef.current = selectedVideo.id;
      const nextNotes = selectedVideo.notes ?? '';
      setNotesDraft(nextNotes);
      setSaveStatus('idle');
      setSaveError(null);
      setConfirmDeleteVideo(false);
      dirtyRef.current = false;
      latestNotesRef.current = { videoId: selectedVideo.id, notes: nextNotes };
    }
  }, [selectedVideo]);

  const saveSeqRef = useRef(0);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);

  const flushNotesSave = useCallback(async (): Promise<boolean> => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (inFlightSaveRef.current) {
      const prevOk = await inFlightSaveRef.current;
      if (!dirtyRef.current) return prevOk;
    }

    const runSerialized = async (): Promise<boolean> => {
      let lastOk = true;
      while (dirtyRef.current && latestNotesRef.current.videoId) {
        const { videoId, notes } = latestNotesRef.current;
        const seq = ++saveSeqRef.current;
        if (mountedRef.current) {
          setSaveStatus('saving');
          setSaveError(null);
        }
        try {
          await updateBenchmarkVideo({ id: videoId, notes });
          lastAutoFlushSigRef.current = null;
          const stillSameVideo = latestNotesRef.current.videoId === videoId;
          const unchangedSinceSave =
            stillSameVideo &&
            latestNotesRef.current.notes === notes &&
            saveSeqRef.current === seq;
          if (unchangedSinceSave) {
            dirtyRef.current = false;
            if (mountedRef.current) {
              setSaveStatus('saved');
            }
          }
          lastOk = true;
        } catch (err) {
          if (mountedRef.current && latestNotesRef.current.videoId === videoId) {
            setSaveStatus('error');
            setSaveError(err instanceof Error ? err.message : String(err));
          }
          return false;
        }
      }
      return lastOk;
    };

    const promise = runSerialized();
    inFlightSaveRef.current = promise;
    try {
      return await promise;
    } finally {
      if (inFlightSaveRef.current === promise) {
        inFlightSaveRef.current = null;
      }
    }
  }, []);

  flushNotesSaveRef.current = flushNotesSave;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (dirtyRef.current && latestNotesRef.current.videoId) {
        void flushNotesSaveRef.current();
      }
    };
  }, []);

  const handleNotesChange = useCallback(
    (next: string) => {
      setNotesDraft(next);
      if (!selectedVideo) return;
      latestNotesRef.current = { videoId: selectedVideo.id, notes: next };
      lastAutoFlushSigRef.current = null;
      dirtyRef.current = true;
      setSaveStatus('typing');
      setSaveError(null);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        void flushNotesSaveRef.current();
      }, 800);
    },
    [selectedVideo],
  );

  const handleSelectVideo = useCallback(
    async (videoId: string) => {
      if (videoId === selectedVideoId) return;
      if (dirtyRef.current || saveStatus === 'error') {
        const ok = await flushNotesSave();
        if (!ok) return;
      }
      setSelectedVideoId(videoId);
    },
    [selectedVideoId, saveStatus, flushNotesSave],
  );

  const handleSidebarTabChange = useCallback(
    async (next: SidebarTab) => {
      if (next === sidebarTab) return;
      if (
        sidebarTab === 'videos' &&
        next !== 'videos' &&
        (dirtyRef.current || saveStatus === 'error')
      ) {
        const ok = await flushNotesSave();
        if (!ok) return;
      }
      setSidebarTab(next);
      writeSidebarTabPref(next);
    },
    [sidebarTab, saveStatus, flushNotesSave],
  );

  // ↑ / ↓ keyboard navigation in active list
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (accountModalOpen || isSetupWizardOpen || isEditableElement(e.target)) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;

      if (sidebarTab === 'videos' && filteredVideos.length > 0) {
        e.preventDefault();
        const idx = filteredVideos.findIndex((v) => v.id === selectedVideo?.id);
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(filteredVideos.length - 1, idx < 0 ? 0 : idx + 1)
            : Math.max(0, idx < 0 ? 0 : idx - 1);
        const target = filteredVideos[nextIdx];
        if (target) void handleSelectVideo(target.id);
      } else if (sidebarTab === 'bloggers' && filteredAccounts.length > 0) {
        e.preventDefault();
        const idx = filteredAccounts.findIndex((a) => a.id === selectedAccount?.id);
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(filteredAccounts.length - 1, idx < 0 ? 0 : idx + 1)
            : Math.max(0, idx < 0 ? 0 : idx - 1);
        const target = filteredAccounts[nextIdx];
        if (target) setSelectedAccountId(target.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    accountModalOpen,
    isSetupWizardOpen,
    sidebarTab,
    filteredVideos,
    filteredAccounts,
    selectedVideo?.id,
    selectedAccount?.id,
    handleSelectVideo,
  ]);

  const handleQuickAddLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (quickAddingRef.current || quickAdding) return;
    const raw = quickLinkInput.trim();
    if (!raw) return;
    quickAddingRef.current = true;
    setQuickAdding(true);
    setQuickStatusError(false);
    setQuickStatusLabel('正在解析链接…');
    try {
      const extracted = extractShareUrl(raw);
      const parsed = await parseBenchmarkVideoLink(extracted ?? raw);
      if (dirtyRef.current || saveStatus === 'error') {
        const ok = await flushNotesSave();
        if (!ok) {
          setQuickStatusError(true);
          setQuickStatusLabel('当前视频笔记保存失败，暂未加入并切换新视频');
          return;
        }
      }
      const normPlatform = normalizePlatformName(parsed.platform);
      const created = await addBenchmarkVideo({
        platform: normPlatform,
        sourceUrl: parsed.url,
        canonicalId: parsed.canonicalId,
      });
      setQuickLinkInput('');
      await handleSidebarTabChange('videos');
      setSelectedVideoId(created.id);
      if (created.downloadState !== 'ready') {
        setQuickStatusLabel(`已加入拉片库（${normPlatform}），正在后台下载…`);
        void downloadBenchmarkVideo(created.id).catch(() => {});
      } else {
        setQuickStatusLabel('已定位到拉片库已有视频');
      }
    } catch (err) {
      setQuickStatusError(true);
      setQuickStatusLabel(err instanceof Error ? err.message : String(err));
    } finally {
      quickAddingRef.current = false;
      setQuickAdding(false);
    }
  };

  const handleRefreshAllBloggers = async () => {
    if (refreshingAllRef.current || refreshingAll) return;
    refreshingAllRef.current = true;
    setRefreshingAll(true);
    setRefreshProgress(null);
    try {
      await refreshBenchmarks(null);
    } catch (err) {
      setQuickStatusError(true);
      setQuickStatusLabel(err instanceof Error ? err.message : String(err));
    } finally {
      refreshingAllRef.current = false;
      setRefreshingAll(false);
    }
  };

  const handleInsertTimestamp = useCallback(
    (seconds: number) => {
      const token = `${formatTimestampToken(seconds)} `;
      const current = latestNotesRef.current.notes;
      const prefix = current.trim() && !current.endsWith('\n') ? '\n' : '';
      const next = `${current}${prefix}${token}`;
      setStudyTab('notes');
      handleNotesChange(next);
      requestAnimationFrame(() => notesTextareaRef.current?.focus());
    },
    [handleNotesChange],
  );

  const handleSeekToSeconds = useCallback(
    (seconds: number) => {
      const el = videoRef.current;
      if (!el) return;
      const duration =
        Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : selectedVideo?.durationSeconds && selectedVideo.durationSeconds > 0
            ? selectedVideo.durationSeconds
            : null;
      const target =
        duration !== null
          ? Math.max(0, Math.min(duration, seconds))
          : Math.max(0, seconds);
      try {
        el.currentTime = target;
        const playRes = el.play();
        if (playRes && typeof playRes.catch === 'function') {
          playRes.catch(() => {});
        }
      } catch {
        // ignore in jsdom
      }
    },
    [selectedVideo?.durationSeconds],
  );

  useEffect(() => {
    if (pendingBenchmarkTimestampSec === null) return;
    if (!selectedVideo) return;
    if (selectedBenchmarkVideoId && selectedVideo.id !== selectedBenchmarkVideoId) return;
    if (selectedVideo.transcript.trim()) {
      setStudyTab('transcript');
    }
    const raf = window.requestAnimationFrame(() => {
      handleSeekToSeconds(pendingBenchmarkTimestampSec);
      clearPendingBenchmarkTimestampSec();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [
    pendingBenchmarkTimestampSec,
    selectedBenchmarkVideoId,
    selectedVideo,
    handleSeekToSeconds,
    clearPendingBenchmarkTimestampSec,
  ]);

  const handleCreateScheduleFromSnippet = useCallback(
    (hookText: string, clockLabel: string | null, clipRange?: [number, number] | null) => {
      if (!selectedVideo) return;
      const cleanHook = hookText.trim();
      if (!cleanHook) return;
      const prefix = clockLabel ? `[${clockLabel}] ` : '';
      setSchedulePrefill({
        title: cleanHook.length > 32 ? `${cleanHook.slice(0, 32)}…` : cleanHook,
        platforms: [normalizePlatformName(selectedVideo.platform)],
        notes: [
          `【开头钩子摘录】${prefix}「${cleanHook}」`,
          `来源对标：${fallbackBenchmarkTitle(selectedVideo)}`,
          selectedVideo.sourceUrl.trim() ? `参考链接：${selectedVideo.sourceUrl.trim()}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        benchmarkVideoId: selectedVideo.id,
        originType: 'benchmarkClip',
        benchmarkClipRange: clipRange ?? null,
        scheduledDay: addDaysToCivilDay(todayDay, 2),
      });
      navigateTo({ tab: 'schedule' });
    },
    [selectedVideo, setSchedulePrefill, todayDay, navigateTo],
  );

  const handleConvertToSchedule = async () => {
    if (!selectedVideo) return;
    if (dirtyRef.current || saveStatus === 'error') {
      const ok = await flushNotesSave();
      if (!ok) return;
    }
    const parts: string[] = [];
    const curNotes = latestNotesRef.current.notes.trim();
    if (curNotes) {
      parts.push(`【拉片笔记】\n${curNotes.slice(0, 800)}`);
    }
    const aiText = selectedVideo.aiBreakdown.trim();
    if (aiText) {
      parts.push(`【AI 结构拆解】\n${aiText.slice(0, 800)}`);
    }
    if (selectedVideo.sourceUrl.trim()) {
      parts.push(`参考对标：${selectedVideo.sourceUrl.trim()}`);
    }

    setSchedulePrefill({
      title: fallbackBenchmarkTitle(selectedVideo),
      platforms: [normalizePlatformName(selectedVideo.platform)],
      notes: parts.join('\n\n'),
      benchmarkVideoId: selectedVideo.id,
      originType: 'benchmarkClip',
      scheduledDay: todayDay,
    });
    navigateTo({ tab: 'schedule' });
  };

  const handleDeleteVideo = async () => {
    if (!selectedVideo || deletingVideoRef.current) return;
    deletingVideoRef.current = true;
    const target = { ...selectedVideo };
    try {
      const deleted = await deleteBenchmarkVideo(target.id, false);
      setConfirmDeleteVideo(false);
      if (deleted) {
        registerUndoAction({
          id: `benchmarkVideo:${target.id}:${Date.now()}`,
          kind: 'benchmarkVideo',
          toastText: `已删除对标视频「${fallbackBenchmarkTitle(target)}」`,
          successMessage: `已恢复对标视频「${fallbackBenchmarkTitle(target)}」。`,
          onUndo: async () => {
            const restored = await undoDeleteBenchmarkVideo(target.id);
            return {
              tab: 'benchmarks',
              selectedBenchmarkVideoId: restored.id,
            };
          },
          onDiscard: () => {
            void finalizeBenchmarkVideoDelete(target.id).catch(() => {});
          },
        });
      }
    } catch (err) {
      setQuickStatusError(true);
      setQuickStatusLabel(err instanceof Error ? err.message : String(err));
    } finally {
      deletingVideoRef.current = false;
    }
  };

  const gatewayConfigured = Boolean(
    snapshot?.credentialsStatus.monid.configured ||
      snapshot?.credentialsStatus.tikhub.configured,
  );
  const aiConfigured = Boolean(snapshot?.credentialsStatus.ai.configured);
  const selectedAiModules = useMemo(
    () => (selectedVideo ? parseAiModules(selectedVideo.aiBreakdown) : []),
    [selectedVideo],
  );

  const renderVideoRowStatus = (v: BenchmarkVideoDto) => {
    const prog = downloadProgressMap[v.id];
    const hasLocalSrc = Boolean(v.localVideoFilename || v.playbackUrl);
    const state =
      v.downloadState === 'ready' && hasLocalSrc
        ? 'ready'
        : (prog?.state ?? v.downloadState);
    if (state === 'downloading') {
      const pct =
        prog && typeof prog.fraction === 'number'
          ? `${Math.round(prog.fraction * 100)}%`
          : '下载中';
      return { dot: 'downloading', text: pct };
    }
    if (state === 'ready' && (v.localVideoFilename || v.playbackUrl)) {
      const studied = Boolean(
        v.notes.trim() || v.transcript.trim() || v.aiBreakdown.trim(),
      );
      return { dot: 'ready', text: studied ? '已拆解' : '可拉片' };
    }
    if (state === 'failed') {
      return { dot: 'failed', text: '下载失败' };
    }
    return { dot: 'pending', text: v.notes.trim() ? '有笔记' : '待下载' };
  };

  const renderMetricBadges = (v: BenchmarkVideoDto) => {
    const items = [
      { label: '播放', val: v.views },
      { label: '赞', val: v.likes },
      { label: '评论', val: v.comments },
      { label: '收藏', val: v.collects },
      { label: '分享', val: v.shares },
    ].filter((x): x is { label: string; val: number } => x.val !== null);
    if (items.length === 0) return null;
    return (
      <div className="wb-meta-line tabular-nums" style={{ gap: '10px', fontSize: '11.5px' }}>
        {items.map((item) => (
          <span key={item.label}>
            {item.label}{' '}
            <strong style={{ color: 'var(--sketch-ink)', fontWeight: 600 }}>
              {formatCompactNumber(item.val)}
            </strong>
          </span>
        ))}
      </div>
    );
  };

  return (
    <section
      className="wb-studio-page wb-split-studio"
      data-focus-mode={focusMode && sidebarTab === 'videos' && Boolean(selectedVideo) ? 'true' : 'false'}
      data-theater-mode={isTheaterActive ? 'true' : 'false'}
      style={{ '--wb-left-pane-width': `${listPane.width}px` } as CSSProperties}
      aria-labelledby="benchmark-page-title"
      data-testid="benchmark-page"
    >
      <h1 id="benchmark-page-title" className="visually-hidden">
        对标拆解
      </h1>

      <aside className="wb-studio-list-pane" aria-label="对标列表">
        <div className="wb-studio-list-head">
          <div className="wb-toolbar-row" style={{ gap: 6 }}>
            <div className="sketch-segmented-group" role="tablist" style={{ flex: '1 1 auto' }}>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'videos'}
                className="sketch-segmented-btn tabular-nums"
                style={{ flex: 1 }}
                onClick={() => void handleSidebarTabChange('videos')}
                data-testid="benchmark-tab-videos"
              >
                拉片库 ({allVideos.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'bloggers'}
                className="sketch-segmented-btn tabular-nums"
                style={{ flex: 1 }}
                onClick={() => void handleSidebarTabChange('bloggers')}
                data-testid="benchmark-tab-bloggers"
              >
                对标博主 ({allAccounts.length})
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleQuickAddLink(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
            data-testid="benchmark-quick-link-form"
          >
            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <input
                type="text"
                className="sketch-input sketch-input--compact"
                style={{ flex: '1 1 0', minWidth: 0, fontSize: 12 }}
                placeholder="粘贴视频链接或分享口令…"
                value={quickLinkInput}
                onChange={(e) => setQuickLinkInput(e.target.value)}
                data-testid="benchmark-quick-link-input"
              />
              <SketchButton
                type="submit"
                variant={sidebarTab === 'videos' && !selectedVideo ? 'primaryInk' : 'quiet'}
                size="sm"
                disabled={quickAdding || !quickLinkInput.trim()}
                data-testid="benchmark-quick-add-btn"
              >
                {quickAdding ? '解析…' : '添加'}
              </SketchButton>
            </div>
            {quickStatusLabel ? (
              <div
                className={
                  quickStatusError
                    ? 'sketch-feedback sketch-feedback--error'
                    : 'sketch-feedback sketch-feedback--ok'
                }
                style={{ padding: '4px 8px', fontSize: '11px' }}
                data-testid="benchmark-quick-status"
              >
                {quickStatusLabel}
              </div>
            ) : null}
          </form>

          <select
            className="sketch-select"
            style={{ fontSize: 11.5 }}
            aria-label="按平台筛选对标内容"
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
            data-testid="benchmark-platform-filter"
          >
            <option value="全部平台">全部平台</option>
            {BENCHMARK_VIDEO_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          {sidebarTab === 'bloggers' ? (
            <div className="wb-toolbar-row">
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => setAccountModalOpen(true)}
                data-testid="benchmark-add-blogger-btn"
              >
                + 添加博主…
              </SketchButton>
              {allAccounts.length > 0 ? (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  disabled={refreshingAll || !gatewayConfigured}
                  onClick={() => void handleRefreshAllBloggers()}
                  data-testid="benchmark-refresh-all-btn"
                >
                  {refreshingAll
                    ? refreshProgress
                      ? `刷新 ${refreshProgress.done}/${refreshProgress.total}`
                      : '刷新中…'
                    : '全部刷新'}
                </SketchButton>
              ) : null}
            </div>
          ) : null}
        </div>

        <div
          className="wb-studio-list-scroll sketch-scrollable"
          data-testid={
            sidebarTab === 'videos' ? 'benchmark-video-list' : 'benchmark-blogger-list'
          }
        >
          {sidebarTab === 'videos' ? (
            filteredVideos.length === 0 ? (
              <div style={{ padding: '16px 8px' }}>
                {allVideos.length > 0 && platformFilter !== '全部平台' ? (
                  <LineArtEmptyState
                    art="works"
                    title={`${platformFilter} 下暂无拉片视频`}
                    subtitle="换个平台筛选，或切回全部平台查看已有拉片记录。"
                    action={{
                      label: '查看全部平台',
                      onClick: () => setPlatformFilter('全部平台'),
                    }}
                  />
                ) : (
                  <LineArtEmptyState
                    art="works"
                    title="拉片库还是空的"
                    subtitle="在上方粘贴视频链接，或先添加对标博主抓取代表作。"
                  />
                )}
              </div>
            ) : (
              filteredVideos.map((v) => {
                const status = renderVideoRowStatus(v);
                const isSel = v.id === selectedVideo?.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    className="wb-list-row"
                    data-selected={isSel ? 'true' : 'false'}
                    data-testid={`benchmark-video-row-${v.id}`}
                    onClick={() => void handleSelectVideo(v.id)}
                  >
                    {v.coverUrl && !failedThumbIds.has(v.id) ? (
                      <span className="wb-list-thumb" aria-hidden="true">
                        <CachedMediaImage
                          src={v.coverUrl}
                          folder="workCovers"
                          cacheKey={`bm_video_${v.id}`}
                          alt=""
                          onError={() =>
                            setFailedThumbIds((prev) => new Set(prev).add(v.id))
                          }
                        />
                      </span>
                    ) : (
                      <PlatformLogo platform={v.platform} size={18} />
                    )}
                    <div className="wb-list-row-body">
                      <span className="wb-list-row-title">
                        {fallbackBenchmarkTitle(v)}
                      </span>
                      <div className="wb-list-row-sub">
                        <span className="tabular-nums">
                          {v.author || normalizePlatformName(v.platform)}
                          {v.durationSeconds ? ` · ${formatClock(v.durationSeconds)}` : ''}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          {winRates.benchmarkWinRates[v.id]?.wins ? (
                            <span
                              className="tabular-nums"
                              style={{ color: 'var(--sketch-delta-up)', fontWeight: 600 }}
                              data-testid={`benchmark-winrate-${v.id}`}
                              title={`关联成片 ${winRates.benchmarkWinRates[v.id].total} 期中有 ${winRates.benchmarkWinRates[v.id].wins} 期进入同号近 10 期 P75+`}
                            >
                              实盘胜率 {Math.round(winRates.benchmarkWinRates[v.id].winRate * 100)}%
                            </span>
                          ) : null}
                          <span className="wb-status-dot" data-state={status.dot} />
                          <span>{status.text}</span>
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )
          ) : filteredAccounts.length === 0 ? (
            <div style={{ padding: '16px 8px' }}>
              {allAccounts.length > 0 && platformFilter !== '全部平台' ? (
                <LineArtEmptyState
                  art="works"
                  title={`${platformFilter} 下暂无对标博主`}
                  subtitle="切回全部平台即可查看其他已关注的创作者。"
                  action={{
                    label: '查看全部平台',
                    onClick: () => setPlatformFilter('全部平台'),
                  }}
                />
              ) : (
                <LineArtEmptyState
                  art="works"
                  title="还没有对标博主"
                  subtitle="添加同赛道优质创作者，持续追踪粉丝增长与爆款作品。"
                  action={{
                    label: '添加对标博主',
                    onClick: () => setAccountModalOpen(true),
                    prominent: true,
                  }}
                />
              )}
            </div>
          ) : (
            filteredAccounts.map((acc) => {
              const isSel = acc.id === selectedAccount?.id;
              const summary = computeBenchmarkAccountSummary(
                acc,
                snapshot?.benchmarkSnapshots?.[acc.id] ?? [],
                snapshot?.benchmarkWorks?.[acc.id],
                snapshot?.accounts ?? [],
                snapshot?.followerWorks ?? {},
                todayDay,
              );
              return (
                <button
                  key={acc.id}
                  type="button"
                  className="wb-list-row"
                  data-selected={isSel ? 'true' : 'false'}
                  data-testid={`benchmark-blogger-row-${acc.id}`}
                  onClick={() => setSelectedAccountId(acc.id)}
                >
                  <PlatformLogo platform={acc.platform} size={18} />
                  <div className="wb-list-row-body">
                    <span className="wb-list-row-title">{acc.name}</span>
                    <div className="wb-list-row-sub tabular-nums">
                      {summary.latestFollowers !== null ? (
                        <span>
                          粉丝 {formatCompactNumber(summary.latestFollowers)}
                          {summary.sevenDayDelta !== null
                            ? ` · 7 天 ${summary.sevenDayDelta >= 0 ? '+' : ''}${formatCompactNumber(summary.sevenDayDelta)}`
                            : ''}
                          {` · ${summary.worksCount} 条作品`}
                        </span>
                      ) : (
                        <span>等待刷新</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {sidebarTab === 'videos' ? (
          <div className="wb-list-watermark tabular-nums" data-testid="benchmark-storage-watermark">
            已存 {allVideos.length} / {BENCHMARK_VIDEO_LIMIT} 条
          </div>
        ) : null}

        <SplitPaneResizer
          width={listPane.width}
          minWidth={listPane.minWidth}
          maxWidth={listPane.maxWidth}
          defaultWidth={listPane.defaultWidth}
          ariaLabel="拖动调整对标列表宽度"
          onChange={listPane.updateWidth}
          onReset={listPane.resetWidth}
        />
      </aside>

      {sidebarTab === 'videos' ? (
        selectedVideo ? (
          <section
            className="wb-benchmark-studio-right"
            data-theater-mode={isTheaterActive ? 'true' : 'false'}
            data-mac-overlay={macOverlay ? 'true' : 'false'}
            aria-label="对标视频拆解台"
            data-testid="benchmark-video-detail"
          >
            {/* Theater Screening Stage (side-by-side left column on wide desktop, top stage on compact viewports) */}
            <div className="wb-benchmark-pinned-stage sketch-scrollable">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="wb-toolbar-row" style={{ alignItems: 'flex-start', gap: 8 }}>
                  <h2
                    className="wb-line-clamp-2"
                    style={{
                      margin: 0,
                      fontSize: '15.5px',
                      fontWeight: 600,
                      lineHeight: 1.35,
                      flex: '1 1 200px',
                    }}
                    data-testid="benchmark-video-title"
                  >
                    {fallbackBenchmarkTitle(selectedVideo)}
                  </h2>
                  <div className="wb-inline-actions">
                    {theaterMode ? (
                      <SketchButton
                        variant="primaryInk"
                        size="sm"
                        onClick={() => setTheaterMode(false)}
                        data-testid="benchmark-theater-exit-btn"
                      >
                        退出放大 (Esc)
                      </SketchButton>
                    ) : focusMode ? (
                      <SketchButton
                        variant="quiet"
                        size="sm"
                        onClick={() => setFocusMode(false)}
                        data-testid="benchmark-expand-list-btn"
                      >
                        ◫ 展开列表
                      </SketchButton>
                    ) : (
                      <SketchButton
                        variant="quiet"
                        size="sm"
                        aria-pressed={focusMode}
                        onClick={() => setFocusMode(true)}
                        data-testid="benchmark-focus-toggle"
                      >
                        专注拉片
                      </SketchButton>
                    )}
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => void handleConvertToSchedule()}
                      data-testid="benchmark-convert-schedule-btn"
                    >
                      转为排期选题
                    </SketchButton>
                    {selectedVideo.sourceUrl && /^https?:\/\//i.test(selectedVideo.sourceUrl) ? (
                      <SketchButton
                        variant="quiet"
                        size="sm"
                        onClick={() =>
                          void openExternalUrl(selectedVideo.sourceUrl).catch(() => {})
                        }
                      >
                        原片 ↗
                      </SketchButton>
                    ) : null}
                    <SketchButton
                      variant="inline"
                      size="sm"
                      style={{ color: 'var(--sketch-ink-muted)' }}
                      onClick={() => setConfirmDeleteVideo(true)}
                      data-testid="benchmark-delete-video-btn"
                    >
                      删除…
                    </SketchButton>
                  </div>
                </div>

                {confirmDeleteVideo ? (
                  <div
                    className="sketch-feedback sketch-feedback--error"
                    data-testid="benchmark-delete-video-confirm"
                  >
                    <div className="wb-toolbar-row">
                      <span>删除该对标视频记录（同时清理本地缓存视频与笔记）？</span>
                      <div className="wb-inline-actions">
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() => void handleDeleteVideo()}
                          data-testid="benchmark-confirm-delete-video-btn"
                        >
                          确认删除
                        </SketchButton>
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() => setConfirmDeleteVideo(false)}
                        >
                          取消
                        </SketchButton>
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="wb-toolbar-row" style={{ gap: 8 }}>
                  <div className="wb-meta-line" style={{ fontSize: 12 }}>
                    <PlatformLogo platform={selectedVideo.platform} size={14} />
                    <span>{normalizePlatformName(selectedVideo.platform)}</span>
                    {selectedVideo.author ? <span>· {selectedVideo.author}</span> : null}
                    {selectedVideo.publishedAt ? (
                      <span className="tabular-nums">
                        · {extractLocalDateKey(selectedVideo.publishedAt) ?? selectedVideo.publishedAt.slice(0, 10)}
                      </span>
                    ) : null}
                    {winRates.benchmarkWinRates[selectedVideo.id]?.wins ? (
                      <span
                        className="sketch-chip tabular-nums"
                        style={{ color: 'var(--sketch-delta-up)', fontWeight: 600 }}
                        data-testid="benchmark-detail-winrate"
                      >
                        实盘验证胜率 {Math.round(winRates.benchmarkWinRates[selectedVideo.id].winRate * 100)}%（{winRates.benchmarkWinRates[selectedVideo.id].wins}/{winRates.benchmarkWinRates[selectedVideo.id].total} 期进 P75）
                      </span>
                    ) : null}
                  </div>
                  {renderMetricBadges(selectedVideo)}
                </div>
              </div>

              <BenchmarkVideoStage
                video={selectedVideo}
                downloadProgress={downloadProgressMap[selectedVideo.id] ?? null}
                ytDlpReady={ytDlpReady}
                videoRef={videoRef}
                timestamps={noteTimestamps}
                aiSegments={selectedAiModules}
                isShortcutActive={
                  activeTab === 'benchmarks' &&
                  sidebarTab === 'videos' &&
                  !accountModalOpen &&
                  !isSetupWizardOpen
                }
                theaterMode={theaterMode}
                onToggleTheaterMode={() => setTheaterMode((v) => !v)}
                onDurationChange={setStageDuration}
                onInsertTimestamp={handleInsertTimestamp}
                onSeekToSeconds={handleSeekToSeconds}
                onTimeChange={setPlaybackTime}
                onPlayingChange={setIsVideoPlaying}
                onClearDownloadProgress={(videoId) => {
                  setDownloadProgressMap((prev) => {
                    if (!(videoId in prev)) return prev;
                    const copy = { ...prev };
                    delete copy[videoId];
                    return copy;
                  });
                }}
                onStageNotice={(msg) => {
                  setQuickStatusError(false);
                  setQuickStatusLabel(msg);
                }}
              />

              {selectedVideo.summaryText ? (
                <p
                  className="wb-line-clamp-3"
                  style={{
                    margin: 0,
                    fontSize: 'var(--text-caption)',
                    color: 'var(--sketch-ink-muted)',
                    lineHeight: 1.5,
                  }}
                >
                  {selectedVideo.summaryText}
                </p>
              ) : null}
            </div>

            {/* Full-Height Study Workspace */}
            <div className="wb-benchmark-study-scroll sketch-scrollable">
              <div className="wb-benchmark-study-inner">
                <BenchmarkStudyWorkspace
                  video={selectedVideo}
                  activeTab={studyTab}
                  onTabChange={setStudyTab}
                  notesDraft={notesDraft}
                  onNotesChange={handleNotesChange}
                  onBlurFlush={() => void flushNotesSave()}
                  saveStatus={saveStatus}
                  saveError={saveError}
                  notesTextareaRef={notesTextareaRef}
                  onSeekToSeconds={handleSeekToSeconds}
                  aiConfigured={aiConfigured}
                  transcribeProgress={transcribeProgressMap[selectedVideo.id] ?? null}
                  currentTime={playbackTime}
                  mediaDuration={stageDuration > 0 ? stageDuration : selectedVideo.durationSeconds}
                  isPlaying={isVideoPlaying}
                  onCreateScheduleFromSnippet={handleCreateScheduleFromSnippet}
                />
              </div>
            </div>
          </section>
        ) : (
          <section className="wb-studio-detail-pane sketch-scrollable">
            <div className="wb-studio-detail-inner">
              <LineArtEmptyState
                art="review"
                title="选一条对标视频开始拉片"
                subtitle="支持倍速播放、快捷键插时间码、本地视频导入、口播转写与 AI 5 模块拆解。"
              />
            </div>
          </section>
        )
      ) : selectedAccount ? (
        <section className="wb-studio-detail-pane sketch-scrollable">
          <div className="wb-studio-detail-inner">
            <BenchmarkBloggerDetail
              account={selectedAccount}
              snapshots={snapshot?.benchmarkSnapshots?.[selectedAccount.id] ?? []}
              worksCache={snapshot?.benchmarkWorks?.[selectedAccount.id]}
              ownAccounts={(() => {
                const allOwn = snapshot?.accounts ?? [];
                if (!globalBrand) return allOwn;
                const matched = allOwn.filter((a) => a.brand.trim() === globalBrand);
                return matched.length > 0 ? matched : allOwn;
              })()}
              ownWorksMap={snapshot?.followerWorks ?? {}}
              benchmarkVideos={allVideos}
              gatewayConfigured={gatewayConfigured}
              onOpenVideo={(videoId) => {
                void handleSidebarTabChange('videos');
                setSelectedVideoId(videoId);
              }}
            />
          </div>
        </section>
      ) : (
        <section className="wb-studio-detail-pane sketch-scrollable">
          <div className="wb-studio-detail-inner">
            <LineArtEmptyState
              art="review"
              title="选一位对标博主查看详情"
              subtitle="对比同平台己方作品中位数，并把爆款作品一键收入拉片库。"
            />
          </div>
        </section>
      )}

      <BenchmarkAccountModal
        open={accountModalOpen}
        onClose={() => setAccountModalOpen(false)}
        existingBenchmarks={allAccounts}
        ownAccounts={snapshot?.accounts ?? []}
        ownBindings={snapshot?.platformBindings ?? {}}
        gatewayConfigured={gatewayConfigured}
        onAdded={(acc) => {
          void handleSidebarTabChange('bloggers');
          setSelectedAccountId(acc.id);
        }}
      />
    </section>
  );
}

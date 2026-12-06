import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  getWorkGrowthHistory,
  saveWorkReview,
  type WorkGrowthSampleDto,
} from '../api';
import { createPreloadableLazy } from '../hooks/usePreloadableLazy';
import { ReviewDetailPanel } from '../components/review/ReviewDetailPanel';
import type { InsightsModalTab } from '../components/review/ReviewInsightsModal';
import { ReviewListPanel } from '../components/review/ReviewListPanel';

const reviewInsightsLazy = createPreloadableLazy(() =>
  import('../components/review/ReviewInsightsModal').then((m) => m.ReviewInsightsModal),
);
const LazyReviewInsightsModal = reviewInsightsLazy.Component;
import type { ReviewSaveStatus } from '../components/review/ReviewNoteEditors';
import { SplitPaneResizer, useResizablePaneWidth } from '../components/sketchbook';
import { getLocalTodayDay } from '../domain/followerTrends';
import {
  buildReviewWorkItems,
  computeReviewPace,
  type ReviewPerformanceFilter,
  type ReviewWorkItem,
} from '../domain/workReview';
import { isEditableElement, useNavigation } from '../state/navigation';
import { useWorkspace } from '../state/workspace';

const ONLY_PENDING_KEY = 'inchwise.ui.reviewOnlyPending';

function readOnlyPendingPref(): boolean {
  try {
    return window.localStorage.getItem(ONLY_PENDING_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeOnlyPendingPref(val: boolean): void {
  try {
    window.localStorage.setItem(ONLY_PENDING_KEY, String(val));
  } catch {
    // ignore
  }
}

export function ReviewPage() {
  const { snapshot } = useWorkspace();
  const {
    globalBrand,
    setGlobalBrand,
    selectedWorkId: navSelectedWorkId,
    selectedAccountId: navSelectedAccountId,
    pendingReviewFocusSection,
    clearPendingReviewFocusSection,
    isSetupWizardOpen,
    navigateTo,
  } = useNavigation();
  const listPane = useResizablePaneWidth('reviewList', 292, 240, 420);

  const todayDay = getLocalTodayDay();
  const allWorks = useMemo(() => buildReviewWorkItems(snapshot), [snapshot]);

  const [onlyPending, setOnlyPending] = useState<boolean>(() => readOnlyPendingPref());
  const brandFilter = globalBrand;
  const [platformFilter, setPlatformFilter] = useState<string | null>(null);
  const [performanceFilter, setPerformanceFilter] = useState<ReviewPerformanceFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedCompositeId, setSelectedCompositeId] = useState<string | null>(null);
  const [stickyVisibleWorkId, setStickyVisibleWorkId] = useState<string | null>(null);

  const [draftShortcomings, setDraftShortcomings] = useState('');
  const [draftImprovements, setDraftImprovements] = useState('');
  const [draftLocalVideoPath, setDraftLocalVideoPath] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<ReviewSaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [recentlyCompletedId, setRecentlyCompletedId] = useState<string | null>(null);
  const [allCompletedNow, setAllCompletedNow] = useState(false);

  const [insightsOpen, setInsightsOpen] = useState(false);
  const [insightsTab, setInsightsTab] = useState<InsightsModalTab>('patterns');

  const [growthCache, setGrowthCache] = useState<
    Record<string, Record<string, WorkGrowthSampleDto[]>>
  >({});

  const shortcomingsRef = useRef<HTMLTextAreaElement | null>(null);
  const improvementsRef = useRef<HTMLTextAreaElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const mountedRef = useRef(true);
  const lastAutoFlushSigRef = useRef<string | null>(null);
  const filterFlushGenRef = useRef(0);
  const persistCurrentDraftRef = useRef<() => Promise<boolean>>(async () => true);
  const latestDraftRef = useRef<{
    work: ReviewWorkItem | null;
    shortcomings: string;
    improvements: string;
    localVideoPath: string | null;
  }>({
    work: null,
    shortcomings: '',
    improvements: '',
    localVideoPath: null,
  });

  const availableBrands = useMemo(() => {
    const set = new Set<string>();
    for (const w of allWorks) {
      if (w.brand.trim()) set.add(w.brand.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allWorks]);

  const brandWorks = useMemo(() => {
    if (!brandFilter || !availableBrands.includes(brandFilter)) return allWorks;
    return allWorks.filter((w) => w.brand === brandFilter);
  }, [allWorks, brandFilter, availableBrands]);

  const availablePlatforms = useMemo(() => {
    const set = new Set<string>();
    for (const w of brandWorks) {
      set.add(w.platform);
    }
    return Array.from(set);
  }, [brandWorks]);

  const filteredWorks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return brandWorks.filter((w) => {
      if (onlyPending && w.hasReview && w.id !== stickyVisibleWorkId) {
        return false;
      }
      if (platformFilter && w.platform !== platformFilter) {
        return false;
      }
      if (performanceFilter !== 'all') {
        const pace = computeReviewPace(w, allWorks);
        if (performanceFilter === 'outperform' && (!pace || pace.tone <= 0)) {
          return false;
        }
        if (performanceFilter === 'underperform' && (!pace || pace.tone >= 0)) {
          return false;
        }
      }
      if (q) {
        const haystack = [
          w.title,
          w.rawTitle,
          w.caption ?? '',
          w.brand,
          w.platform,
          w.accountName,
          w.accountNotes,
          w.accountUrl,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    brandWorks,
    onlyPending,
    stickyVisibleWorkId,
    platformFilter,
    performanceFilter,
    searchQuery,
    allWorks,
  ]);

  // Sync deep-link selection from Today/Schedule/Accounts
  useEffect(() => {
    if (!navSelectedWorkId || allWorks.length === 0) return;
    const matched =
      allWorks.find(
        (w) =>
          (!navSelectedAccountId || w.accountId === navSelectedAccountId) &&
          (w.rawWorkId === navSelectedWorkId || w.reviewKey === navSelectedWorkId),
      ) ??
      allWorks.find(
        (w) => w.rawWorkId === navSelectedWorkId || w.reviewKey === navSelectedWorkId,
      );
    if (matched) {
      setSelectedCompositeId(matched.id);
      setStickyVisibleWorkId(matched.id);
    }
  }, [navSelectedWorkId, navSelectedAccountId, allWorks]);

  useEffect(() => {
    if (pendingReviewFocusSection !== 'comments') return;
    const raf = window.requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(
        '[data-testid="review-comments-section"]',
      );
      if (target) {
        target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        clearPendingReviewFocusSection();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pendingReviewFocusSection, clearPendingReviewFocusSection, selectedCompositeId]);

  // Ensure a valid selected work (flush dirty draft before filter-driven switch)
  useEffect(() => {
    const sig = `${filteredWorks.map((w) => w.id).join(',')}|${selectedCompositeId ?? ''}`;
    if (filteredWorks.length === 0) {
      if (
        dirtyRef.current &&
        latestDraftRef.current.work &&
        lastAutoFlushSigRef.current !== sig
      ) {
        lastAutoFlushSigRef.current = sig;
        void persistCurrentDraftRef.current();
      }
      if (allWorks.length === 0) setSelectedCompositeId(null);
      return;
    }
    const stillVisible = filteredWorks.some((w) => w.id === selectedCompositeId);
    if (stillVisible) {
      lastAutoFlushSigRef.current = null;
      return;
    }
    const next = filteredWorks[0];
    if ((dirtyRef.current || saveStatus === 'error') && latestDraftRef.current.work) {
      if (lastAutoFlushSigRef.current === sig) return;
      lastAutoFlushSigRef.current = sig;
      const gen = ++filterFlushGenRef.current;
      void persistCurrentDraftRef.current().then((ok) => {
        if (!mountedRef.current || gen !== filterFlushGenRef.current) return;
        if (ok) {
          setSelectedCompositeId(next.id);
          setStickyVisibleWorkId(next.id);
        }
      });
    } else {
      lastAutoFlushSigRef.current = null;
      setSelectedCompositeId(next.id);
      setStickyVisibleWorkId(next.id);
    }
  }, [filteredWorks, allWorks.length, selectedCompositeId, saveStatus]);

  const selectedWork = useMemo(
    () =>
      allWorks.find((w) => w.id === selectedCompositeId) ??
      filteredWorks[0] ??
      null,
    [allWorks, filteredWorks, selectedCompositeId],
  );

  // Reset editor draft when switching selected work
  const loadedWorkIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedWork) {
      loadedWorkIdRef.current = null;
      latestDraftRef.current = {
        work: null,
        shortcomings: '',
        improvements: '',
        localVideoPath: null,
      };
      setDraftShortcomings('');
      setDraftImprovements('');
      setDraftLocalVideoPath(null);
      setSaveStatus('idle');
      setSaveError(null);
      dirtyRef.current = false;
      return;
    }

    if (loadedWorkIdRef.current !== selectedWork.id) {
      loadedWorkIdRef.current = selectedWork.id;
      const sc = selectedWork.note?.shortcomings ?? '';
      const imp = selectedWork.note?.improvements ?? '';
      const vp = selectedWork.note?.localVideoPath ?? null;
      setDraftShortcomings(sc);
      setDraftImprovements(imp);
      setDraftLocalVideoPath(vp);
      setSaveStatus('idle');
      setSaveError(null);
      dirtyRef.current = false;
      latestDraftRef.current = {
        work: selectedWork,
        shortcomings: sc,
        improvements: imp,
        localVideoPath: vp,
      };
    } else {
      latestDraftRef.current.work = selectedWork;
    }
  }, [selectedWork]);

  // Fetch growth history for selected account
  useEffect(() => {
    if (!selectedWork) return;
    const accId = selectedWork.accountId;
    let active = true;
    void getWorkGrowthHistory(accId)
      .then((res) => {
        if (active) {
          setGrowthCache((prev) => ({ ...prev, [accId]: res }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedWork?.accountId, snapshot?.revision]);

  const persistCurrentDraft = useCallback(
    async (override?: {
      shortcomings?: string;
      improvements?: string;
      localVideoPath?: string | null;
    }): Promise<boolean> => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const target = latestDraftRef.current.work;
      if (!target) return true;

      const shortcomings = override?.shortcomings ?? latestDraftRef.current.shortcomings;
      const improvements = override?.improvements ?? latestDraftRef.current.improvements;
      const localVideoPath =
        override?.localVideoPath !== undefined
          ? override.localVideoPath
          : latestDraftRef.current.localVideoPath;

      const isClearing =
        !(localVideoPath && localVideoPath.trim()) &&
        !shortcomings.trim() &&
        !improvements.trim();
      const hasLegacyRawEntry = Boolean(snapshot?.workReviews?.[target.rawWorkId]);

      const wasReviewedBefore = target.hasReview;
      if (mountedRef.current) {
        setSaveStatus('saving');
        setSaveError(null);
      }
      try {
        const saved = await saveWorkReview({
          workId: target.reviewKey,
          localVideoPath: localVideoPath ?? null,
          shortcomings,
          improvements,
        });
        if (isClearing && hasLegacyRawEntry && target.rawWorkId !== target.reviewKey) {
          await saveWorkReview({
            workId: target.rawWorkId,
            localVideoPath: null,
            shortcomings: '',
            improvements: '',
          });
        }
        lastAutoFlushSigRef.current = null;
        const stillSameWork = latestDraftRef.current.work?.id === target.id;
        const unchangedSinceSave =
          stillSameWork &&
          latestDraftRef.current.shortcomings === shortcomings &&
          latestDraftRef.current.improvements === improvements &&
          latestDraftRef.current.localVideoPath === (localVideoPath ?? null);
        if (unchangedSinceSave) {
          dirtyRef.current = false;
        }
        if (mountedRef.current && stillSameWork) {
          setSaveStatus('saved');

          const isNowReviewed = Boolean(saved);
          if (!wasReviewedBefore && isNowReviewed) {
            setRecentlyCompletedId(target.id);
            window.setTimeout(() => {
              if (mountedRef.current) setRecentlyCompletedId(null);
            }, 900);
            const remainingOthers = brandWorks.filter(
              (w) => w.id !== target.id && !w.hasReview,
            ).length;
            if (remainingOthers === 0) {
              setAllCompletedNow(true);
              window.setTimeout(() => {
                if (mountedRef.current) setAllCompletedNow(false);
              }, 1800);
            }
          }
        }
        return true;
      } catch (err) {
        if (mountedRef.current && latestDraftRef.current.work?.id === target.id) {
          setSaveStatus('error');
          setSaveError(err instanceof Error ? err.message : String(err));
        }
        return false;
      }
    },
    [brandWorks, snapshot?.workReviews],
  );

  persistCurrentDraftRef.current = persistCurrentDraft;

  const scheduleAutosave = useCallback(
    (patch: {
      shortcomings?: string;
      improvements?: string;
      localVideoPath?: string | null;
    }) => {
      latestDraftRef.current = {
        ...latestDraftRef.current,
        ...patch,
      };
      lastAutoFlushSigRef.current = null;
      dirtyRef.current = true;
      setSaveStatus('typing');
      setSaveError(null);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        void persistCurrentDraftRef.current();
      }, 800);
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (dirtyRef.current && latestDraftRef.current.work) {
        void persistCurrentDraftRef.current();
      }
    };
  }, []);

  const handleSelectWork = useCallback(
    async (nextWork: ReviewWorkItem) => {
      if (nextWork.id === selectedCompositeId) return;
      if (dirtyRef.current || saveStatus === 'error') {
        const ok = await persistCurrentDraft();
        if (!ok) return;
      }
      setSelectedCompositeId(nextWork.id);
      setStickyVisibleWorkId(nextWork.id);
    },
    [selectedCompositeId, saveStatus, persistCurrentDraft],
  );

  // ↑ / ↓ (and J / K) keyboard navigation in filtered list
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (insightsOpen || isSetupWizardOpen || isEditableElement(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const isDown = e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J';
      const isUp = e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K';
      if (!isDown && !isUp) return;
      if (filteredWorks.length === 0) return;
      e.preventDefault();
      const idx = filteredWorks.findIndex((w) => w.id === selectedWork?.id);
      const nextIdx = isDown
        ? Math.min(filteredWorks.length - 1, idx < 0 ? 0 : idx + 1)
        : Math.max(0, idx < 0 ? 0 : idx - 1);
      const nextWork = filteredWorks[nextIdx];
      if (nextWork) {
        void handleSelectWork(nextWork);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [insightsOpen, isSetupWizardOpen, filteredWorks, selectedWork?.id, handleSelectWork]);

  const nextPendingWork = useMemo(() => {
    const pool = filteredWorks.length > 0 ? filteredWorks : brandWorks;
    if (pool.length === 0) return null;
    const curIdx = pool.findIndex((w) => w.id === selectedWork?.id);
    for (let i = curIdx + 1; i < pool.length; i++) {
      if (!pool[i].hasReview) return pool[i];
    }
    for (let i = 0; i < curIdx; i++) {
      if (!pool[i].hasReview) return pool[i];
    }
    return null;
  }, [filteredWorks, brandWorks, selectedWork?.id]);

  const handleToggleOnlyPending = (next: boolean) => {
    setOnlyPending(next);
    writeOnlyPendingPref(next);
    setStickyVisibleWorkId(selectedWork?.id ?? null);
  };

  const handleClearFilters = () => {
    setPlatformFilter(null);
    setPerformanceFilter('all');
    setSearchQuery('');
    setOnlyPending(false);
    writeOnlyPendingPref(false);
  };

  const growthSamplesForAccount = useMemo(() => {
    if (!selectedWork) return {};
    return (
      growthCache[selectedWork.accountId] ??
      snapshot?.workGrowthHistory?.[selectedWork.accountId] ??
      {}
    );
  }, [selectedWork, growthCache, snapshot?.workGrowthHistory]);

  return (
    <section
      className="wb-studio-page wb-split-studio"
      style={{ '--wb-left-pane-width': `${listPane.width}px` } as CSSProperties}
      aria-labelledby="review-page-title"
      data-testid="review-page"
    >
      <h1 id="review-page-title" className="visually-hidden">
        作品复盘
      </h1>

      <ReviewListPanel
        brandWorks={brandWorks}
        filteredWorks={filteredWorks}
        allWorks={allWorks}
        selectedWorkId={selectedWork?.id ?? null}
        todayDay={todayDay}
        onlyPending={onlyPending}
        onToggleOnlyPending={handleToggleOnlyPending}
        availableBrands={availableBrands}
        brandFilter={brandFilter}
        onBrandFilterChange={(b) => {
          setGlobalBrand(b);
          setPlatformFilter(null);
        }}
        availablePlatforms={availablePlatforms}
        platformFilter={platformFilter}
        onPlatformFilterChange={setPlatformFilter}
        performanceFilter={performanceFilter}
        onPerformanceFilterChange={setPerformanceFilter}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        onClearFilters={handleClearFilters}
        onSelectWork={(w) => void handleSelectWork(w)}
        onOpenPatterns={() => {
          setInsightsTab('patterns');
          setInsightsOpen(true);
        }}
        onOpenWeeklyReport={() => {
          setInsightsTab('weekly');
          setInsightsOpen(true);
        }}
        onGotoAccounts={() => navigateTo({ tab: 'accounts' })}
        recentlyCompletedId={recentlyCompletedId}
        allCompletedNow={allCompletedNow}
        resizer={
          <SplitPaneResizer
            width={listPane.width}
            minWidth={listPane.minWidth}
            maxWidth={listPane.maxWidth}
            defaultWidth={listPane.defaultWidth}
            ariaLabel="拖动调整复盘列表宽度"
            onChange={listPane.updateWidth}
            onReset={listPane.resetWidth}
          />
        }
      />

        <ReviewDetailPanel
          work={selectedWork}
          allWorks={allWorks}
          snapshot={snapshot}
          todayDay={todayDay}
          aiConfigured={Boolean(snapshot?.credentialsStatus.ai.configured)}
          growthSamplesByWorkId={growthSamplesForAccount}
          draftShortcomings={draftShortcomings}
          draftImprovements={draftImprovements}
          draftLocalVideoPath={draftLocalVideoPath}
          onChangeShortcomings={(val) => {
            setDraftShortcomings(val);
            scheduleAutosave({ shortcomings: val });
          }}
          onChangeImprovements={(val) => {
            setDraftImprovements(val);
            scheduleAutosave({ improvements: val });
          }}
          onAttachVideoPath={(path) => {
            setDraftLocalVideoPath(path);
            latestDraftRef.current.localVideoPath = path;
            void persistCurrentDraft({ localVideoPath: path });
          }}
          onUnlinkVideoPath={() => {
            setDraftLocalVideoPath(null);
            latestDraftRef.current.localVideoPath = null;
            void persistCurrentDraft({ localVideoPath: null });
          }}
          onBlurFlush={() => {
            if (dirtyRef.current) {
              void persistCurrentDraft();
            }
          }}
          saveStatus={saveStatus}
          saveError={saveError}
          onJumpToWorkId={(workId) => {
            const target = allWorks.find((w) => w.id === workId);
            if (target) {
              setStickyVisibleWorkId(target.id);
              void handleSelectWork(target);
            }
          }}
          onNextPendingWork={
            nextPendingWork ? () => void handleSelectWork(nextPendingWork) : undefined
          }
          shortcomingsRef={shortcomingsRef}
          improvementsRef={improvementsRef}
        />

      <LazyReviewInsightsModal
        open={insightsOpen}
        initialTab={insightsTab}
        onClose={() => setInsightsOpen(false)}
        snapshot={snapshot}
        works={allWorks}
        availableBrands={availableBrands}
        initialBrand={brandFilter}
      />
    </section>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useVirtualList } from '../../hooks/useVirtualList';
import {
  CachedMediaImage,
  formatCompactNumber,
  LineArtEmptyState,
  PlatformLogo,
  SketchButton,
} from '../sketchbook';
import {
  computeReviewPace,
  formatDayGroupTitle,
  formatWorkTimeHHmm,
  type ReviewPerformanceFilter,
  type ReviewWorkItem,
} from '../../domain/workReview';

const VIRTUAL_HEADER_HEIGHT = 28;
const VIRTUAL_WORK_HEIGHT = 82;
const VIRTUAL_ITEM_GAP = 5;

export interface ReviewListPanelProps {
  brandWorks: ReviewWorkItem[];
  filteredWorks: ReviewWorkItem[];
  allWorks: ReviewWorkItem[];
  selectedWorkId: string | null;
  todayDay: string;
  onlyPending: boolean;
  onToggleOnlyPending: (next: boolean) => void;
  availableBrands: string[];
  brandFilter: string | null;
  onBrandFilterChange: (brand: string | null) => void;
  availablePlatforms: string[];
  platformFilter: string | null;
  onPlatformFilterChange: (platform: string | null) => void;
  performanceFilter: ReviewPerformanceFilter;
  onPerformanceFilterChange: (tier: ReviewPerformanceFilter) => void;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  onClearFilters: () => void;
  onSelectWork: (work: ReviewWorkItem) => void;
  onOpenPatterns: () => void;
  onOpenWeeklyReport: () => void;
  onGotoAccounts: () => void;
  recentlyCompletedId: string | null;
  allCompletedNow: boolean;
  resizer?: ReactNode;
}

export function ReviewListPanel({
  brandWorks,
  filteredWorks,
  allWorks,
  selectedWorkId,
  todayDay,
  onlyPending,
  onToggleOnlyPending,
  availableBrands,
  brandFilter,
  onBrandFilterChange,
  availablePlatforms,
  platformFilter,
  onPlatformFilterChange,
  performanceFilter,
  onPerformanceFilterChange,
  searchQuery,
  onSearchQueryChange,
  onClearFilters,
  onSelectWork,
  onOpenPatterns,
  onOpenWeeklyReport,
  onGotoAccounts,
  recentlyCompletedId,
  allCompletedNow,
  resizer,
}: ReviewListPanelProps) {
  const [failedCovers, setFailedCovers] = useState<Set<string>>(() => new Set());
  const reviewedCount = useMemo(
    () => brandWorks.filter((w) => w.hasReview).length,
    [brandWorks],
  );
  const totalCount = brandWorks.length;
  const remainingCount = Math.max(0, totalCount - reviewedCount);
  const fraction = totalCount > 0 ? reviewedCount / totalCount : 0;

  const groupedByDay = useMemo(() => {
    const groups: Array<{ dayKey: string; label: string; items: ReviewWorkItem[] }> = [];
    const indexMap = new Map<string, number>();
    for (const item of filteredWorks) {
      const key = item.publishedDay ?? 'unknown';
      const idx = indexMap.get(key);
      if (idx === undefined) {
        indexMap.set(key, groups.length);
        groups.push({
          dayKey: key,
          label: formatDayGroupTitle(item.publishedDay, todayDay),
          items: [item],
        });
      } else {
        groups[idx].items.push(item);
      }
    }
    return groups;
  }, [filteredWorks, todayDay]);

  type FlatListEntry =
    | { kind: 'header'; key: string; label: string }
    | { kind: 'work'; key: string; work: ReviewWorkItem };

  const shouldVirtualize = filteredWorks.length > 60;

  const flatEntries = useMemo<FlatListEntry[]>(() => {
    if (!shouldVirtualize) return [];
    const entries: FlatListEntry[] = [];
    for (const group of groupedByDay) {
      entries.push({ kind: 'header', key: `hdr:${group.dayKey}`, label: group.label });
      for (const work of group.items) {
        entries.push({ kind: 'work', key: work.id, work });
      }
    }
    return entries;
  }, [groupedByDay, shouldVirtualize]);

  const getFlatItemHeight = useCallback(
    (index: number) =>
      (flatEntries[index]?.kind === 'header' ? VIRTUAL_HEADER_HEIGHT : VIRTUAL_WORK_HEIGHT) +
      VIRTUAL_ITEM_GAP,
    [flatEntries],
  );

  const virtualList = useVirtualList({
    count: flatEntries.length,
    estimateItemHeight: VIRTUAL_WORK_HEIGHT + VIRTUAL_ITEM_GAP,
    getItemHeight: getFlatItemHeight,
    overscan: 12,
    enabled: shouldVirtualize,
  });

  const lastScrolledWorkIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedWorkId) {
      lastScrolledWorkIdRef.current = null;
      return;
    }
    if (lastScrolledWorkIdRef.current === selectedWorkId) return;
    if (virtualList.enabled) {
      const idx = flatEntries.findIndex(
        (entry) => entry.kind === 'work' && entry.work.id === selectedWorkId,
      );
      if (idx >= 0) {
        virtualList.scrollToIndex(idx, 'nearest');
        lastScrolledWorkIdRef.current = selectedWorkId;
      }
      return;
    }
    const container = virtualList.containerRef.current;
    const selectedEl = container?.querySelector('[data-selected="true"]');
    if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
      selectedEl.scrollIntoView({ block: 'nearest' });
      lastScrolledWorkIdRef.current = selectedWorkId;
    }
  }, [selectedWorkId, flatEntries, virtualList.enabled, virtualList.scrollToIndex]);

  const hasActiveFilters =
    Boolean(platformFilter) ||
    performanceFilter !== 'all' ||
    Boolean(searchQuery.trim());

  return (
    <aside className="wb-studio-list-pane" aria-label="作品复盘列表">
      <div className="wb-studio-list-head" style={{ gap: 6 }}>
        <div className="wb-toolbar-row">
          <div style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6 }}>
            <strong
              className="tabular-nums"
              style={{ fontSize: '14.5px', fontWeight: 650 }}
              data-testid="review-progress-title"
            >
              {totalCount > 0 ? `已复盘 ${reviewedCount} / ${totalCount}` : '复盘'}
            </strong>
            {totalCount > 0 ? (
              <span
                className="tabular-nums"
                style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}
              >
                {Math.round(fraction * 100)}%
              </span>
            ) : null}
          </div>
          <div className="wb-inline-actions" style={{ gap: 2 }}>
            <SketchButton
              variant="inline"
              size="sm"
              onClick={onOpenPatterns}
              data-testid="review-open-patterns"
            >
              看规律
            </SketchButton>
            <SketchButton
              variant="inline"
              size="sm"
              onClick={onOpenWeeklyReport}
              data-testid="review-open-weekly"
            >
              周报
            </SketchButton>
          </div>
        </div>

        {totalCount > 0 ? (
          <>
            <div
              className="sketch-progress-track"
              style={{ height: 4 }}
              role="progressbar"
              aria-valuenow={reviewedCount}
              aria-valuemin={0}
              aria-valuemax={totalCount}
            >
              <div
                className="sketch-progress-fill sketch-progress-fill--review"
                style={{ width: `${Math.round(fraction * 100)}%` }}
              />
            </div>
            {allCompletedNow ? (
              <div className="wb-celebrate-banner" data-testid="review-all-complete-banner">
                本批作品全部复盘完成 🎉 下一条继续保持！
              </div>
            ) : null}
          </>
        ) : null}

        <div className="wb-toolbar-row" style={{ gap: 5, flexWrap: 'nowrap' }}>
          <input
            type="search"
            className="sketch-input sketch-input--compact"
            style={{ flex: '1 1 0', minWidth: 0 }}
            placeholder="搜索标题或平台…"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            aria-label="搜索作品"
            data-testid="review-search-input"
          />
          <div
            className="sketch-segmented-group"
            role="group"
            aria-label="复盘状态筛选"
            style={{ flexShrink: 0 }}
          >
            <button
              type="button"
              className="sketch-segmented-btn"
              aria-pressed={!onlyPending}
              onClick={() => onToggleOnlyPending(false)}
              data-testid="review-tab-all"
            >
              全部
            </button>
            <button
              type="button"
              className="sketch-segmented-btn tabular-nums"
              aria-pressed={onlyPending}
              onClick={() => onToggleOnlyPending(true)}
              data-testid="review-tab-pending"
            >
              待复盘 {remainingCount}
            </button>
          </div>
        </div>

        <div className="wb-filter-row" style={{ gap: 5, flexWrap: 'nowrap' }}>
          {availableBrands.length >= 2 ? (
            <select
              className="sketch-select"
              style={{ fontSize: 11.5, height: 26, minHeight: 26 }}
              aria-label="按品牌筛选"
              value={brandFilter ?? ''}
              onChange={(e) => onBrandFilterChange(e.target.value || null)}
              data-testid="review-filter-brand"
            >
              <option value="">全部账号</option>
              {availableBrands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          ) : null}
          <select
            className="sketch-select"
            style={{ fontSize: 11.5, height: 26, minHeight: 26 }}
            aria-label="按平台筛选"
            value={platformFilter ?? ''}
            onChange={(e) => onPlatformFilterChange(e.target.value || null)}
            data-testid="review-filter-platform"
          >
            <option value="">全部平台</option>
            {availablePlatforms.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <select
            className="sketch-select"
            style={{ fontSize: 11.5, height: 26, minHeight: 26 }}
            aria-label="按表现档位筛选"
            value={performanceFilter}
            onChange={(e) =>
              onPerformanceFilterChange(e.target.value as ReviewPerformanceFilter)
            }
            data-testid="review-filter-performance"
          >
            <option value="all">全部表现</option>
            <option value="outperform">跑赢平常 ↑</option>
            <option value="underperform">低迷待诊 ↓</option>
          </select>
        </div>
      </div>

      <div
        ref={virtualList.containerRef}
        onScroll={virtualList.handleScroll}
        className="wb-studio-list-scroll sketch-scrollable"
        data-testid="review-work-list"
        data-virtualized={virtualList.enabled ? 'true' : 'false'}
      >
        {allWorks.length === 0 ? (
          <div style={{ padding: '16px 8px' }}>
            <LineArtEmptyState
              art="works"
              title="还没有可复盘的作品"
              subtitle="连接账号、取一次作品后，发过的视频会列在这里。"
              action={{
                label: '去账号连接平台',
                onClick: onGotoAccounts,
                prominent: true,
              }}
            />
          </div>
        ) : filteredWorks.length === 0 ? (
          onlyPending && remainingCount === 0 && !hasActiveFilters ? (
            <div style={{ padding: '16px 8px' }}>
              <LineArtEmptyState
                art="allDone"
                title="全部复盘完成"
                subtitle="这些视频都复盘过了。下一条发出来，记得回来写两句。"
              />
            </div>
          ) : (
            <div
              style={{
                padding: '16px 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                alignItems: 'center',
              }}
            >
              <LineArtEmptyState
                art="review"
                title="没有符合筛选的作品"
                subtitle="换个关键词或清空筛选试试。"
              />
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={onClearFilters}
                data-testid="review-clear-filters"
              >
                清除筛选
              </SketchButton>
            </div>
          )
        ) : virtualList.enabled ? (
          <div style={{ display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
            {virtualList.paddingTop > 0 ? (
              <div style={{ height: virtualList.paddingTop, flexShrink: 0 }} aria-hidden="true" />
            ) : null}
            {flatEntries
              .slice(virtualList.startIndex, virtualList.endIndex + 1)
              .map((entry) => {
                if (entry.kind === 'header') {
                  return (
                    <div
                      key={entry.key}
                      className="wb-day-group-label"
                      style={{
                        height: VIRTUAL_HEADER_HEIGHT,
                        marginBottom: VIRTUAL_ITEM_GAP,
                        boxSizing: 'border-box',
                        flexShrink: 0,
                      }}
                    >
                      {entry.label}
                    </div>
                  );
                }
                const work = entry.work;
                const isSelected = work.id === selectedWorkId;
                const pace = computeReviewPace(work, allWorks);
                const hhmm = formatWorkTimeHHmm(work.publishedAt);
                const isCelebrating = recentlyCompletedId === work.id;
                const metricText =
                  work.basisValue !== null
                    ? `${work.basis === '播放' ? '▶' : '♥'} ${formatCompactNumber(work.basisValue)}`
                    : '';

                return (
                  <button
                    key={work.id}
                    type="button"
                    className="wb-list-row"
                    style={{
                      height: VIRTUAL_WORK_HEIGHT,
                      marginBottom: VIRTUAL_ITEM_GAP,
                      boxSizing: 'border-box',
                      flexShrink: 0,
                    }}
                    data-selected={isSelected ? 'true' : 'false'}
                    data-testid={`review-row-${work.rawWorkId}`}
                    onClick={() => onSelectWork(work)}
                  >
                    <span
                      className="wb-review-mark"
                      data-done={work.hasReview ? 'true' : 'false'}
                      data-celebrate={isCelebrating ? 'true' : 'false'}
                      aria-label={work.hasReview ? '已复盘' : '待复盘'}
                    >
                      {work.hasReview ? '✓' : ''}
                    </span>

                    {work.coverUrl &&
                    !work.coverUrl.startsWith('data:image/svg+xml') &&
                    !failedCovers.has(work.id) ? (
                      <span className="wb-list-thumb" aria-hidden="true">
                        <CachedMediaImage
                          src={work.coverUrl}
                          folder="workCovers"
                          cacheKey={`${work.accountId}_${work.rawWorkId}`}
                          alt=""
                          onError={() =>
                            setFailedCovers((prev) => new Set(prev).add(work.id))
                          }
                        />
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          backgroundColor: 'var(--sketch-subtle-paper)',
                          flexShrink: 0,
                          marginTop: 1,
                        }}
                      >
                        <PlatformLogo platform={work.platform} size={15} />
                      </span>
                    )}

                    <div className="wb-list-row-body">
                      <span className="wb-list-row-title">{work.title}</span>
                      <div className="wb-list-row-sub">
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            minWidth: 0,
                          }}
                        >
                          <PlatformLogo platform={work.platform} size={13} />
                          <span className="tabular-nums">
                            {metricText || work.platform}
                            {hhmm ? ` · ${hhmm}` : ''}
                          </span>
                        </span>
                        {pace ? (
                          <span
                            className="wb-pace-pill tabular-nums"
                            data-tone={pace.tone > 0 ? 'up' : 'down'}
                          >
                            {pace.label}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            {virtualList.paddingBottom > 0 ? (
              <div style={{ height: virtualList.paddingBottom, flexShrink: 0 }} aria-hidden="true" />
            ) : null}
          </div>
        ) : (
          groupedByDay.map((group) => (
            <div key={group.dayKey} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div className="wb-day-group-label">{group.label}</div>
              {group.items.map((work) => {
                const isSelected = work.id === selectedWorkId;
                const pace = computeReviewPace(work, allWorks);
                const hhmm = formatWorkTimeHHmm(work.publishedAt);
                const isCelebrating = recentlyCompletedId === work.id;
                const metricText =
                  work.basisValue !== null
                    ? `${work.basis === '播放' ? '▶' : '♥'} ${formatCompactNumber(work.basisValue)}`
                    : '';

                return (
                  <button
                    key={work.id}
                    type="button"
                    className="wb-list-row"
                    data-selected={isSelected ? 'true' : 'false'}
                    data-testid={`review-row-${work.rawWorkId}`}
                    onClick={() => onSelectWork(work)}
                  >
                    <span
                      className="wb-review-mark"
                      data-done={work.hasReview ? 'true' : 'false'}
                      data-celebrate={isCelebrating ? 'true' : 'false'}
                      aria-label={work.hasReview ? '已复盘' : '待复盘'}
                    >
                      {work.hasReview ? '✓' : ''}
                    </span>

                    {work.coverUrl &&
                    !work.coverUrl.startsWith('data:image/svg+xml') &&
                    !failedCovers.has(work.id) ? (
                      <span className="wb-list-thumb" aria-hidden="true">
                        <CachedMediaImage
                          src={work.coverUrl}
                          folder="workCovers"
                          cacheKey={`${work.accountId}_${work.rawWorkId}`}
                          alt=""
                          onError={() =>
                            setFailedCovers((prev) => new Set(prev).add(work.id))
                          }
                        />
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          backgroundColor: 'var(--sketch-subtle-paper)',
                          flexShrink: 0,
                          marginTop: 1,
                        }}
                      >
                        <PlatformLogo platform={work.platform} size={15} />
                      </span>
                    )}

                    <div className="wb-list-row-body">
                      <span className="wb-list-row-title">{work.title}</span>
                      <div className="wb-list-row-sub">
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            minWidth: 0,
                          }}
                        >
                          <PlatformLogo platform={work.platform} size={13} />
                          <span className="tabular-nums">
                            {metricText || work.platform}
                            {hhmm ? ` · ${hhmm}` : ''}
                          </span>
                        </span>
                        {pace ? (
                          <span
                            className="wb-pace-pill tabular-nums"
                            data-tone={pace.tone > 0 ? 'up' : 'down'}
                          >
                            {pace.label}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
      {resizer}
    </aside>
  );
}

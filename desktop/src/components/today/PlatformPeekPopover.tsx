import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  openExternalUrl,
  refreshAccountData,
  type PlatformBindingDto,
} from '../../api';
import {
  formatMonthDay,
  type AccountTrendSummary,
  type PlatformTrendSeries,
  type PublishedWorkItem,
} from '../../domain/followerTrends';
import type { NavigationTarget } from '../../state/navigation';
import {
  CachedMediaImage,
  DeltaBadge,
  PlatformLogo,
  SketchButton,
  TabularNumber,
  formatCompactNumber,
  formatIntegerZh,
  getPlatformChartColor,
} from '../sketchbook';

export interface PlatformPeekPopoverProps {
  series: PlatformTrendSeries;
  works: PublishedWorkItem[];
  bindings: Record<string, PlatformBindingDto>;
  anchorElement?: HTMLElement | null;
  onClose: () => void;
  onHidePlatform: (platform: string) => void;
  onNavigate: (target: NavigationTarget) => void;
  onAfterRefresh?: () => Promise<void>;
}

function MiniSparkline({
  accountId,
  points,
  dailyDeltas,
  dates,
  color,
}: {
  accountId: string;
  points: Array<number | null>;
  dailyDeltas: Array<number | null>;
  dates?: string[];
  color: string;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const valid = points.filter((v): v is number => v !== null);
  const validIndices: number[] = [];
  for (let i = 0; i < points.length; i++) {
    if (points[i] !== null || (dailyDeltas[i] !== null && dailyDeltas[i] !== undefined)) {
      validIndices.push(i);
    }
  }

  if (valid.length < 2) {
    return (
      <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)', padding: '6px 0' }}>
        近 30 天暂无足够快照绘制曲线
      </div>
    );
  }

  const w = 240;
  const lineTop = 5;
  const lineBottom = 36;
  const barTop = 43;
  const barHeight = 16;
  const h = barTop + barHeight + 2;
  const padX = 5;
  const plotW = w - padX * 2;
  const totalSlots = Math.max(1, points.length - 1);
  const xFor = (idx: number) => padX + (idx / totalSlots) * plotW;

  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const span = Math.max(1, max - min);
  const yFor = (v: number) =>
    lineBottom - ((v - min) / span) * (lineBottom - lineTop);

  const coords: Array<{ idx: number; x: number; y: number; val: number }> = [];
  for (let i = 0; i < points.length; i++) {
    const v = points[i];
    if (v !== null) {
      coords.push({ idx: i, x: xFor(i), y: yFor(v), val: v });
    }
  }

  const polylinePts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaD =
    coords.length >= 2
      ? `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)} ` +
        coords
          .slice(1)
          .map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
          .join(' ') +
        ` L ${coords[coords.length - 1].x.toFixed(1)} ${lineBottom} L ${coords[0].x.toFixed(1)} ${lineBottom} Z`
      : '';

  const maxAbsDelta = Math.max(
    1,
    ...dailyDeltas.map((d) => (d !== null && d !== undefined ? Math.abs(d) : 0)),
  );
  const hasAnyDelta = dailyDeltas.some((d) => d !== null && d !== undefined);
  const barWidth = Math.max(2, Math.min(5.5, (plotW / Math.max(1, points.length)) * 0.65));

  const findNearestValid = (rawIdx: number): number | null => {
    if (validIndices.length === 0) return null;
    let best = validIndices[0];
    let bestDist = Math.abs(best - rawIdx);
    for (let i = 1; i < validIndices.length; i++) {
      const dist = Math.abs(validIndices[i] - rawIdx);
      if (dist < bestDist) {
        best = validIndices[i];
        bestDist = dist;
      }
    }
    return best;
  };

  const handleMouseMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || points.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * w;
    const ratio = (svgX - padX) / plotW;
    const rawIdx = Math.max(0, Math.min(points.length - 1, Math.round(ratio * totalSlots)));
    setHoverIdx(findNearestValid(rawIdx));
  };

  const handleKeyDown = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    if (validIndices.length === 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHoverIdx((prev) => {
        if (prev === null) return validIndices[validIndices.length - 1];
        const pos = validIndices.indexOf(prev);
        return pos > 0 ? validIndices[pos - 1] : validIndices[0];
      });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHoverIdx((prev) => {
        if (prev === null) return validIndices[0];
        const pos = validIndices.indexOf(prev);
        return pos >= 0 && pos < validIndices.length - 1
          ? validIndices[pos + 1]
          : validIndices[validIndices.length - 1];
      });
    } else if (e.key === 'Escape' && hoverIdx !== null) {
      e.preventDefault();
      e.stopPropagation();
      setHoverIdx(null);
    }
  };

  const activeVal = hoverIdx !== null ? points[hoverIdx] ?? null : null;
  const activeDelta = hoverIdx !== null ? dailyDeltas[hoverIdx] ?? null : null;
  const activeDateStr =
    hoverIdx !== null
      ? dates?.[hoverIdx]
        ? hoverIdx === points.length - 1
          ? `${formatMonthDay(dates[hoverIdx])}（今天）`
          : formatMonthDay(dates[hoverIdx])
        : `第 ${hoverIdx + 1} 天`
      : null;
  const activeX = hoverIdx !== null ? xFor(hoverIdx) : null;
  const activeY = activeVal !== null ? yFor(activeVal) : null;

  const activeDeltaColor =
    activeDelta !== null
      ? activeDelta > 0
        ? 'var(--sketch-delta-up)'
        : activeDelta < 0
          ? 'var(--sketch-delta-down)'
          : 'var(--sketch-ink-muted)'
      : 'var(--sketch-ink-muted)';

  return (
    <div
      className="sketch-peek-spark-wrap"
      onMouseLeave={() => setHoverIdx(null)}
      data-testid={`peek-sparkline-${accountId}`}
    >
      <div
        className="sketch-peek-spark-readout tabular-nums"
        data-testid={`peek-spark-readout-${accountId}`}
      >
        {hoverIdx !== null && activeDateStr ? (
          <>
            <span className="sketch-peek-spark-date">{activeDateStr}</span>
            <span className="sketch-peek-spark-followers">
              {activeVal !== null ? `${formatIntegerZh(activeVal)} 粉` : '—'}
            </span>
            <span className="sketch-peek-spark-delta" style={{ color: activeDeltaColor }}>
              {activeDelta !== null
                ? `日增 ${activeDelta > 0 ? `+${formatIntegerZh(activeDelta)}` : formatIntegerZh(activeDelta)}`
                : '无日增'}
            </span>
          </>
        ) : (
          <span className="sketch-peek-spark-hint">
            近 {points.length} 天趋势与日净增 · 悬停查看每日
          </span>
        )}
      </div>

      <svg
        ref={svgRef}
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        tabIndex={0}
        role="img"
        aria-label="近 30 天粉丝曲线与每日增量，悬停或用左右方向键查看每日数据"
        className="sketch-peek-spark-svg"
        onMouseMove={handleMouseMove}
        onKeyDown={handleKeyDown}
        data-testid={`peek-spark-svg-${accountId}`}
      >
        {areaD ? <path d={areaD} fill={color} fillOpacity="0.08" /> : null}
        <polyline
          fill="none"
          stroke={color}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polylinePts}
        />

        {/* Daily delta sub-track */}
        <line
          x1={padX}
          y1={barTop + barHeight}
          x2={w - padX}
          y2={barTop + barHeight}
          stroke="var(--sketch-ink-faint)"
          strokeWidth="1"
        />
        {hasAnyDelta
          ? dailyDeltas.map((delta, idx) => {
              if (delta === null || delta === undefined) return null;
              const bx = xFor(idx) - barWidth / 2;
              const bh = Math.max(1.5, (Math.abs(delta) / maxAbsDelta) * (barHeight - 2));
              const by = barTop + barHeight - bh;
              const fill =
                delta > 0
                  ? 'var(--sketch-delta-up)'
                  : delta < 0
                    ? 'var(--sketch-delta-down)'
                    : 'var(--sketch-ink-muted)';
              const opacity = hoverIdx !== null && hoverIdx !== idx ? 0.3 : 0.88;
              return (
                <rect
                  key={`delta-bar-${idx}`}
                  x={bx}
                  y={by}
                  width={barWidth}
                  height={bh}
                  rx="1"
                  fill={fill}
                  opacity={opacity}
                  data-testid={`peek-delta-bar-${accountId}-${idx}`}
                />
              );
            })
          : null}

        {/* Hover guide + active point */}
        {activeX !== null ? (
          <line
            x1={activeX}
            y1={lineTop}
            x2={activeX}
            y2={barTop + barHeight}
            stroke="var(--sketch-ink-strong-border)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        ) : null}
        {activeX !== null && activeY !== null ? (
          <circle
            cx={activeX}
            cy={activeY}
            r="3.2"
            fill="var(--sketch-card-paper)"
            stroke={color}
            strokeWidth="2"
          />
        ) : null}
      </svg>
    </div>
  );
}

function computeSpanDelta(points: Array<number | null>): { days: number; delta: number } | null {
  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 0; i < points.length; i++) {
    if (points[i] !== null) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }
  if (firstIdx === -1 || lastIdx <= firstIdx) return null;
  const firstVal = points[firstIdx]!;
  const lastVal = points[lastIdx]!;
  return { days: lastIdx - firstIdx, delta: lastVal - firstVal };
}

interface PopoverGeometry {
  left: number;
  top: number;
  width: number;
  arrowX: number;
  placement: 'bottom' | 'top';
}

function computePopoverGeometry(
  anchorElement: HTMLElement | null | undefined,
  desiredWidth: number,
  popEl: HTMLElement | null,
): PopoverGeometry {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const margin = 16;
  const mainEl =
    anchorElement?.closest('.sketch-main-viewport') ??
    (typeof document !== 'undefined'
      ? document.querySelector('.sketch-main-viewport')
      : null);
  const mainRect = mainEl?.getBoundingClientRect() ?? null;
  const minLeft =
    mainRect && mainRect.width >= 320
      ? Math.max(margin, mainRect.left + 12)
      : margin;
  const availW = Math.max(296, vw - minLeft - margin);
  const targetW = Math.min(desiredWidth, availW);
  const popRect = popEl?.getBoundingClientRect();
  const maxAllowedH = Math.max(200, Math.min(480, vh - margin * 2));
  const popH =
    popRect && popRect.height > 0
      ? Math.min(popRect.height, maxAllowedH)
      : Math.min(320, maxAllowedH);

  const anchorRect = anchorElement?.getBoundingClientRect();
  if (anchorRect && (anchorRect.width > 0 || anchorRect.height > 0)) {
    const anchorCenterX = anchorRect.left + anchorRect.width / 2;
    const idealLeft = anchorCenterX - targetW / 2;
    const left = Math.max(minLeft, Math.min(vw - targetW - margin, idealLeft));
    const arrowX = Math.max(22, Math.min(targetW - 22, anchorCenterX - left));

    const gap = 10;
    const spaceBelow = vh - anchorRect.bottom - margin;
    const spaceAbove = anchorRect.top - margin;
    let top: number;
    let placement: 'bottom' | 'top' = 'bottom';

    if (spaceBelow >= popH + gap || spaceBelow >= spaceAbove) {
      placement = 'bottom';
      top = Math.min(vh - popH - margin, anchorRect.bottom + gap);
    } else {
      placement = 'top';
      top = Math.max(margin, anchorRect.top - popH - gap);
    }

    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(targetW),
      arrowX: Math.round(arrowX),
      placement,
    };
  }

  const left = Math.max(
    minLeft,
    Math.round(minLeft + Math.max(0, (availW - targetW) / 2)),
  );
  const top = Math.max(margin, Math.min(vh - popH - margin, 110));
  return {
    left,
    top,
    width: Math.round(targetW),
    arrowX: Math.round(targetW / 2),
    placement: 'bottom',
  };
}

export function PlatformPeekPopover({
  series,
  works,
  bindings,
  anchorElement,
  onClose,
  onHidePlatform,
  onNavigate,
  onAfterRefresh,
}: PlatformPeekPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [failedAvatars, setFailedAvatars] = useState<Set<string>>(() => new Set());
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [refreshErr, setRefreshErr] = useState<string | null>(null);
  const [linkErr, setLinkErr] = useState<string | null>(null);

  const visibleAccounts = series.accounts.slice(0, 4);
  const isMultiCol = visibleAccounts.length >= 2;
  const desiredWidth = isMultiCol ? 616 : 352;

  const [geometry, setGeometry] = useState<PopoverGeometry>(() =>
    computePopoverGeometry(anchorElement, desiredWidth, null),
  );

  const updatePosition = useCallback(() => {
    setGeometry(computePopoverGeometry(anchorElement, desiredWidth, popoverRef.current));
  }, [anchorElement, desiredWidth]);

  useLayoutEffect(() => {
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    let ro: ResizeObserver | undefined;
    if (popoverRef.current && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updatePosition);
      ro.observe(popoverRef.current);
    }
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      ro?.disconnect();
    };
  }, [updatePosition, series.platform]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const anchorElementRef = useRef<HTMLElement | null>(anchorElement ?? null);
  anchorElementRef.current = anchorElement ?? null;

  // Apple HIG semitransient NSPopover behavior (matching macOS PlatformPeekCard.swift:126-140):
  // - Clicking inside the popover stays open.
  // - Clicking ANY platform card lets the card toggle or immediately switch the popover in 1 click.
  // - Clicking anywhere else or pressing Escape closes cleanly and restores focus to the active anchor.
  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    popoverRef.current?.focus({ preventScroll: true });

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-platform-card]')) {
        return;
      }
      onCloseRef.current();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      const currentAnchor = anchorElementRef.current;
      const anchorTrigger =
        currentAnchor && currentAnchor.isConnected
          ? currentAnchor.querySelector<HTMLElement>('button[data-testid^="platform-card-"]') ??
            currentAnchor.querySelector<HTMLElement>('button')
          : null;
      if (anchorTrigger && anchorTrigger.isConnected) {
        anchorTrigger.focus({ preventScroll: true });
      } else if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
      } else {
        const fallback = document.querySelector<HTMLElement>(
          '[data-testid="today-platform-grid"] button[data-testid^="platform-card-"]',
        );
        fallback?.focus({ preventScroll: true });
      }
    };
  }, []);

  const overflowCount = Math.max(0, series.accounts.length - 4);
  const platColor = getPlatformChartColor(series.platform);

  const handlePullAccount = async (summary: AccountTrendSummary) => {
    setRefreshErr(null);
    setRefreshingId(summary.account.id);
    try {
      await refreshAccountData(summary.account.id);
      if (onAfterRefresh) await onAfterRefresh();
    } catch (err) {
      setRefreshErr(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingId(null);
    }
  };

  const handleOpenProfile = async (url: string) => {
    setLinkErr(null);
    try {
      await openExternalUrl(url);
    } catch (err) {
      setLinkErr(err instanceof Error ? err.message : String(err));
    }
  };

  const popoverStyle: CSSProperties = {
    left: geometry.left,
    top: geometry.top,
    width: geometry.width,
    '--arrow-x': `${geometry.arrowX}px`,
  } as CSSProperties;

  const popoverNode = (
    <div
      ref={popoverRef}
      tabIndex={-1}
      className="sketch-peek-popover"
      style={popoverStyle}
      role="dialog"
      aria-label={`${series.platform} 平台详情`}
      data-placement={geometry.placement}
      data-testid={`platform-peek-${series.platform}`}
    >
      <div className="sketch-peek-arrow" aria-hidden="true" />

      <div key={series.platform} className="sketch-peek-body sketch-scrollable">
        <div className="sketch-peek-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <PlatformLogo platform={series.platform} size={18} />
            <span style={{ fontWeight: 600, fontSize: '13.5px' }}>{series.platform}</span>
            <span
              className="tabular-nums"
              style={{ fontSize: '11.5px', color: 'var(--sketch-ink-muted)', whiteSpace: 'nowrap' }}
            >
              · {series.accounts.length} 个账号 · 共{' '}
              <strong style={{ color: 'var(--sketch-ink)', fontWeight: 600 }}>
                <TabularNumber value={series.currentFollowers} format="integer" />
              </strong>{' '}
              粉丝
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
            <button
              type="button"
              className="sketch-peek-quiet-link"
              onClick={() => {
                onHidePlatform(series.platform);
                onClose();
              }}
              data-testid={`peek-hide-${series.platform}`}
            >
              隐藏
            </button>
            <button
              type="button"
              className="sketch-peek-close-icon"
              aria-label="收起"
              onClick={onClose}
              data-testid="peek-close-btn"
            >
              ×
            </button>
          </div>
        </div>

        {refreshErr ? (
          <div className="sketch-feedback sketch-feedback--error" role="alert">
            {refreshErr}
          </div>
        ) : null}
        {linkErr ? (
          <div className="sketch-feedback sketch-feedback--error" role="alert">
            {linkErr}
          </div>
        ) : null}

        <div className="sketch-peek-cols" data-cols={isMultiCol ? '2' : '1'}>
          {visibleAccounts.map((summary) => {
            const acc = summary.account;
            const accWorks = works
              .filter((w) => w.accountId === acc.id)
              .slice(0, isMultiCol ? 2 : 3);
            const sharePct =
              series.accounts.length > 1 &&
              series.currentFollowers &&
              series.currentFollowers > 0 &&
              summary.latestFollowers !== null
                ? Math.round((summary.latestFollowers / series.currentFollowers) * 100)
                : null;
            const isBound = Boolean(bindings[acc.id]);
            const showAvatar = Boolean(acc.avatarUrl) && !failedAvatars.has(acc.id);
            const spanFallback =
              summary.periodDelta === null ? computeSpanDelta(summary.sparkline30) : null;

            return (
              <div key={acc.id} className="sketch-peek-account-col">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                    <div className="sketch-avatar-badge" aria-hidden="true">
                      {showAvatar ? (
                        <CachedMediaImage
                          src={acc.avatarUrl}
                          folder="avatars"
                          cacheKey={acc.id}
                          alt={acc.displayName}
                          onError={() =>
                            setFailedAvatars((prev) => new Set(prev).add(acc.id))
                          }
                        />
                      ) : (
                        <span>{acc.displayName.slice(0, 1).toUpperCase()}</span>
                      )}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: '13px',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {acc.displayName}
                        {sharePct !== null ? (
                          <span
                            style={{
                              marginLeft: '5px',
                              fontSize: '11px',
                              fontWeight: 400,
                              color: 'var(--sketch-ink-muted)',
                            }}
                          >
                            {sharePct}%
                          </span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                        {acc.brand}
                        {summary.isLagging && summary.latestDate
                          ? ` · 数至 ${formatMonthDay(summary.latestDate)}`
                          : ''}
                      </div>
                    </div>
                  </div>

                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontSize: '18px', fontWeight: 650, lineHeight: 1.15 }}>
                      <TabularNumber value={summary.latestFollowers} format="integer" />
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                  {summary.todayDelta !== null ? (
                    <DeltaBadge delta={summary.todayDelta} prefix="今天 " variant="pill" />
                  ) : null}
                  {summary.periodDelta !== null ? (
                    <DeltaBadge delta={summary.periodDelta} prefix="区间 " variant="pill" />
                  ) : spanFallback ? (
                    <DeltaBadge
                      delta={spanFallback.delta}
                      prefix={`近 ${spanFallback.days} 天 `}
                      variant="pill"
                    />
                  ) : null}
                </div>

                <MiniSparkline
                  accountId={acc.id}
                  points={summary.sparkline30}
                  dailyDeltas={summary.dailyDeltas30}
                  dates={summary.sparkDates30}
                  color={platColor}
                />

                {accWorks.length > 0 ? (
                  <div className="sketch-peek-works-list">
                    {accWorks.map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        className="sketch-peek-work-row"
                        onClick={() =>
                          onNavigate({
                            tab: 'review',
                            selectedAccountId: acc.id,
                            selectedWorkId: w.id,
                          })
                        }
                      >
                        <span className="sketch-peek-work-title">{w.title}</span>
                        <span className="sketch-peek-work-metric tabular-nums">
                          {w.views !== null
                            ? `${formatCompactNumber(w.views)} 播`
                            : w.likes !== null
                              ? `${formatCompactNumber(w.likes)} 赞`
                              : '—'}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : isBound ? (
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => void handlePullAccount(summary)}
                    disabled={refreshingId === acc.id}
                  >
                    {refreshingId === acc.id ? '拉取中…' : '拉取作品数据'}
                  </SketchButton>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    marginTop: 'auto',
                    paddingTop: '4px',
                  }}
                >
                  <SketchButton
                    variant="inline"
                    size="sm"
                    onClick={() =>
                      onNavigate({
                        tab: 'accounts',
                        selectedBrand: acc.brand,
                        selectedAccountId: acc.id,
                      })
                    }
                    data-testid={`peek-goto-account-${acc.id}`}
                  >
                    在账号页查看 →
                  </SketchButton>
                  {acc.url ? (
                    <button
                      type="button"
                      className="sketch-peek-quiet-link"
                      onClick={() => void handleOpenProfile(acc.url)}
                    >
                      打开主页 ↗
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {overflowCount > 0 ? (
          <div style={{ fontSize: '11.5px', color: 'var(--sketch-ink-muted)' }}>
            还有 {overflowCount} 个账号，可在「账号」页查看全部。
          </div>
        ) : null}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(popoverNode, document.body) : popoverNode;
}

import { useMemo, useRef, useState, type RefObject } from 'react';
import {
  openExternalUrl,
  type WorkGrowthSampleDto,
  type WorkspaceSnapshotDto,
} from '../../api';
import { createPreloadableLazy } from '../../hooks/usePreloadableLazy';
import {
  formatCompactNumber,
  LineArtEmptyState,
  PlatformLogo,
  SketchButton,
  SketchCard,
} from '../sketchbook';
import { formatUpdateTimeLabel } from '../../domain/followerTrends';
import {
  buildReviewChecklist,
  computeWorkComparison,
  computeWorkGrowthComparison,
  findCrossPlatformSiblings,
  findPreviousCallout,
  type PeerDotPoint,
  type ReviewWorkItem,
} from '../../domain/workReview';
import { ReviewCommentsSection } from './ReviewCommentsSection';
import { ReviewGrowthChart } from './ReviewGrowthChart';
import { ReviewNoteEditors, type ReviewSaveStatus } from './ReviewNoteEditors';
import { ReviewVideoStage, type ReviewVideoStageHandle } from './ReviewVideoStage';

const reviewShareCardLazy = createPreloadableLazy(() =>
  import('./ReviewShareCardModal').then((m) => m.ReviewShareCardModal),
);
const LazyReviewShareCardModal = reviewShareCardLazy.Component;

export interface ReviewDetailPanelProps {
  work: ReviewWorkItem | null;
  allWorks: ReviewWorkItem[];
  snapshot?: WorkspaceSnapshotDto | null;
  todayDay: string;
  aiConfigured: boolean;
  growthSamplesByWorkId: Record<string, WorkGrowthSampleDto[]>;
  draftShortcomings: string;
  draftImprovements: string;
  draftLocalVideoPath: string | null;
  onChangeShortcomings: (val: string) => void;
  onChangeImprovements: (val: string) => void;
  onAttachVideoPath: (path: string) => void;
  onUnlinkVideoPath: () => void;
  onBlurFlush: () => void;
  saveStatus: ReviewSaveStatus;
  saveError: string | null;
  onJumpToWorkId: (workId: string) => void;
  onNextPendingWork?: () => void;
  shortcomingsRef: RefObject<HTMLTextAreaElement | null>;
  improvementsRef: RefObject<HTMLTextAreaElement | null>;
}

function formatRate(numerator: number | null, denom: number | null): string | null {
  if (numerator === null || denom === null || denom <= 0) return null;
  return `${((numerator / denom) * 100).toFixed(1)}%`;
}

/**
 * Deterministic vertical micro-beeswarm offset so 50+ densely clustered peer works remain
 * individually legible & clickable instead of overlapping into a single line smear.
 */
function computeBeeswarmOffsets(
  dots: PeerDotPoint[],
  toX: (val: number) => number,
): Map<string, number> {
  const offsets = new Map<string, number>();
  const pattern = [0, -4.2, 4.2, -7.8, 7.8];
  let clusterIdx = 0;
  let prevX: number | null = null;
  for (const dot of dots) {
    if (dot.isCurrent) {
      offsets.set(dot.workId, 0);
      continue;
    }
    const cx = toX(dot.value);
    if (prevX !== null && Math.abs(cx - prevX) < 6.8) {
      clusterIdx += 1;
      offsets.set(dot.workId, pattern[clusterIdx % pattern.length]);
    } else {
      clusterIdx = 0;
      offsets.set(dot.workId, 0);
    }
    prevX = cx;
  }
  return offsets;
}

export function ReviewDetailPanel({
  work,
  allWorks,
  snapshot = null,
  todayDay,
  aiConfigured,
  growthSamplesByWorkId,
  draftShortcomings,
  draftImprovements,
  draftLocalVideoPath,
  onChangeShortcomings,
  onChangeImprovements,
  onAttachVideoPath,
  onUnlinkVideoPath,
  onBlurFlush,
  saveStatus,
  saveError,
  onJumpToWorkId,
  onNextPendingWork,
  shortcomingsRef,
  improvementsRef,
}: ReviewDetailPanelProps) {
  const [hoveredPeerId, setHoveredPeerId] = useState<string | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const videoStageRef = useRef<ReviewVideoStageHandle | null>(null);

  const comparison = useMemo(
    () => (work ? computeWorkComparison(work, allWorks, todayDay) : null),
    [work, allWorks, todayDay],
  );

  const growth = useMemo(
    () =>
      work
        ? computeWorkGrowthComparison(work, growthSamplesByWorkId, allWorks)
        : null,
    [work, growthSamplesByWorkId, allWorks],
  );

  const previousCallout = useMemo(
    () => (work ? findPreviousCallout(work, allWorks) : null),
    [work, allWorks],
  );

  const crossPlatformSiblings = useMemo(
    () => (work ? findCrossPlatformSiblings(work, allWorks, snapshot) : []),
    [work, allWorks, snapshot],
  );

  if (!work || !comparison || !growth) {
    return (
      <section className="wb-studio-detail-pane sketch-scrollable" aria-label="作品复盘详情">
        <div className="wb-studio-detail-inner">
          <LineArtEmptyState
            art="review"
            title="选一条视频开始复盘"
            subtitle="在左侧选一条视频，核对中位数表现、同龄增长并记下复盘结论。"
          />
        </div>
      </section>
    );
  }

  const checklist = buildReviewChecklist(
    draftLocalVideoPath,
    draftShortcomings,
    draftImprovements,
  );

  const isRampUp48h = comparison.isRampUp48h;
  const isSmallSample = comparison.sampleTier === 'small';
  const hasAttachedVideo = Boolean(draftLocalVideoPath && draftLocalVideoPath.trim());

  const handleOpenExternal = () => {
    if (!work.url) return;
    void openExternalUrl(work.url).catch(() => {});
  };

  const handleStep3Focus = () => {
    if (!draftShortcomings.trim()) {
      shortcomingsRef.current?.focus();
    } else {
      improvementsRef.current?.focus();
    }
  };

  const handleFillAiImprovement = (snippet: string) => {
    const next = draftImprovements.trim()
      ? `${snippet}\n${draftImprovements}`
      : snippet;
    onChangeImprovements(next);
    requestAnimationFrame(() => improvementsRef.current?.focus());
  };

  // Plan 1: 3-zone diagnostic spectrum + deterministic beeswarm + top-layer current beacon
  const stripWidth = 640;
  const stripHeight = 68;
  const stripPad = 24;
  const trackY = 38;

  const minPeerVal = Math.max(
    1,
    ...(comparison.peerDots.length > 0
      ? [Math.min(...comparison.peerDots.map((d) => d.value))]
      : [1]),
  );
  const maxPeerVal = Math.max(
    minPeerVal + 1,
    ...(comparison.peerDots.length > 0
      ? comparison.peerDots.map((d) => d.value)
      : [10]),
  );
  const logMin = Math.log10(minPeerVal);
  const logMax = Math.log10(maxPeerVal);
  const logSpan = Math.max(0.1, logMax - logMin);
  const toStripX = (val: number) => {
    const lv = Math.log10(Math.max(1, val));
    const ratio = Math.max(0, Math.min(1, (lv - logMin) / logSpan));
    return stripPad + ratio * (stripWidth - stripPad * 2);
  };

  const beeswarmOffsets = computeBeeswarmOffsets(comparison.peerDots, toStripX);
  const otherPeerDots = comparison.peerDots.filter((d) => !d.isCurrent);
  const currentPeerDot = comparison.peerDots.find((d) => d.isCurrent) ?? null;

  const verdictTone: -1 | 0 | 1 = comparison.versus?.tone ?? 0;
  const verdictAccent =
    verdictTone === 1
      ? 'var(--sketch-delta-up)'
      : verdictTone === -1
        ? 'var(--sketch-warning-amber)'
        : 'var(--sketch-brand-blue)';

  const medianX =
    comparison.basisMedian !== null ? toStripX(comparison.basisMedian) : null;
  const p25X =
    comparison.p25Value !== null ? toStripX(comparison.p25Value) : null;
  const p75X =
    comparison.p75Value !== null ? toStripX(comparison.p75Value) : null;
  const lowZoneX =
    comparison.basisMedian !== null
      ? toStripX(Math.max(1, comparison.basisMedian * 0.8))
      : null;
  const highZoneX =
    comparison.basisMedian !== null
      ? toStripX(comparison.basisMedian * 1.2)
      : null;

  const currentShortPlace =
    comparison.rank === 1
      ? '最高'
      : comparison.rank !== null && comparison.rank === comparison.totalWithOwn
        ? `第${comparison.rank}`
        : comparison.rank !== null
          ? `第${comparison.rank}`
          : '当前';

  const hoveredPeer =
    hoveredPeerId !== null
      ? comparison.peerDots.find((d) => d.workId === hoveredPeerId) ?? null
      : null;

  const viewsDelta =
    work.views !== null &&
    work.previousValues &&
    typeof work.previousValues.views === 'number'
      ? work.views - work.previousValues.views
      : null;

  const denomForRates = work.basis === '播放' ? work.views : work.likes;

  const metricTiles: Array<{
    key: string;
    label: string;
    value: string;
    deltaText?: string | null;
    subText?: string | null;
  }> = [];

  if (work.views !== null || work.basis === '播放') {
    metricTiles.push({
      key: 'views',
      label: '播放',
      value: work.views !== null ? formatCompactNumber(work.views) : '—',
      deltaText:
        viewsDelta !== null && viewsDelta !== 0
          ? `${viewsDelta > 0 ? '+' : ''}${formatCompactNumber(viewsDelta)}`
          : null,
      subText:
        work.basis === '播放' && comparison.basisMedian !== null
          ? `平常 ${formatCompactNumber(comparison.basisMedian)}`
          : null,
    });
  }
  if (work.likes !== null) {
    const rate = work.basis === '播放' ? formatRate(work.likes, denomForRates) : null;
    const medRate =
      comparison.medianRates.likeRate !== null
        ? `平常 ${(comparison.medianRates.likeRate * 100).toFixed(1)}%`
        : null;
    metricTiles.push({
      key: 'likes',
      label: '赞',
      value: formatCompactNumber(work.likes),
      subText:
        work.basis === '赞' && comparison.basisMedian !== null
          ? `平常 ${formatCompactNumber(comparison.basisMedian)}`
          : rate
            ? [`赞播比 ${rate}`, medRate].filter(Boolean).join(' · ')
            : null,
    });
  }
  const isLikesDenom = comparison.rateDenominatorLabel === '赞';
  if (work.comments !== null) {
    const rate = formatRate(work.comments, denomForRates);
    const medRate =
      comparison.medianRates.commentRate !== null
        ? `平常 ${(comparison.medianRates.commentRate * 100).toFixed(1)}%`
        : null;
    metricTiles.push({
      key: 'comments',
      label: '评论',
      value: formatCompactNumber(work.comments),
      subText: rate
        ? [`${isLikesDenom ? '评赞比' : '评论率'} ${rate}`, medRate].filter(Boolean).join(' · ')
        : null,
    });
  }
  if (work.shares !== null) {
    const rate = formatRate(work.shares, denomForRates);
    const medRate =
      comparison.medianRates.shareRate !== null
        ? `平常 ${(comparison.medianRates.shareRate * 100).toFixed(1)}%`
        : null;
    metricTiles.push({
      key: 'shares',
      label: '分享',
      value: formatCompactNumber(work.shares),
      subText: rate
        ? [`${isLikesDenom ? '转赞比' : '分享率'} ${rate}`, medRate].filter(Boolean).join(' · ')
        : null,
    });
  }
  if (work.collects !== null) {
    const rate = formatRate(work.collects, denomForRates);
    const medRate =
      comparison.medianRates.collectRate !== null
        ? `平常 ${(comparison.medianRates.collectRate * 100).toFixed(1)}%`
        : null;
    metricTiles.push({
      key: 'collects',
      label: '收藏',
      value: formatCompactNumber(work.collects),
      subText: rate
        ? [`${isLikesDenom ? '藏赞比' : '收藏率'} ${rate}`, medRate].filter(Boolean).join(' · ')
        : null,
    });
  }

  return (
    <section
      className="wb-studio-detail-pane sketch-scrollable"
      aria-label="作品复盘详情"
      data-testid="review-detail-panel"
    >
      <div className="wb-studio-detail-inner">
        {/* Clean Borderless Studio Header */}
        <header className="wb-review-header">
          <div className="wb-toolbar-row" style={{ alignItems: 'flex-start' }}>
            <h2
              className="wb-line-clamp-2"
              style={{
                margin: 0,
                fontSize: '18px',
                fontWeight: 600,
                lineHeight: 1.35,
                flex: '1 1 280px',
              }}
              data-testid="review-detail-title"
            >
              {work.title}
            </h2>
            <div className="wb-inline-actions">
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => setShareModalOpen(true)}
                data-testid="review-share-card-btn"
              >
                生成复盘卡
              </SketchButton>
              {work.url && /^https?:\/\//i.test(work.url) ? (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={handleOpenExternal}
                  data-testid="review-open-external-btn"
                >
                  在平台打开 ↗
                </SketchButton>
              ) : null}
            </div>
          </div>

          <div className="wb-meta-line">
            <PlatformLogo platform={work.platform} size={15} />
            <span>{work.platform}</span>
            <span>· {work.brand}</span>
            <span>· {work.accountName}</span>
            {work.publishedAt ? (
              <span className="tabular-nums">· {work.publishedAt.slice(0, 16).replace('T', ' ')} 发布</span>
            ) : null}
            {work.fetchedAt ? (
              <span>· 数据 {formatUpdateTimeLabel(work.fetchedAt, todayDay)}</span>
            ) : null}
          </div>

          {work.caption ? (
            <p
              className="wb-line-clamp-2"
              style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}
              data-testid="review-detail-caption"
            >
              {work.caption}
            </p>
          ) : null}

          <div className="wb-checklist-row" data-testid="review-checklist">
            <span className="wb-check-step" data-status={checklist.step1Compare}>
              <span>✓</span>
              <span>1. 对照数据</span>
            </span>
            <button
              type="button"
              className="wb-check-step"
              data-status={checklist.step2Watch}
              onClick={() => videoStageRef.current?.focusOrPick()}
            >
              <span>{checklist.step2Watch === 'done' ? '✓' : '2'}</span>
              <span>2. 回看成片（可选）</span>
            </button>
            <button
              type="button"
              className="wb-check-step"
              data-status={checklist.step3Notes}
              onClick={handleStep3Focus}
            >
              <span>
                {checklist.step3Notes === 'done'
                  ? '✓'
                  : checklist.step3Notes === 'partial'
                    ? '◐'
                    : '3'}
              </span>
              <span>3. 写下不足和改法</span>
            </button>
          </div>

          {crossPlatformSiblings.length > 0 ? (
            <div
              className="wb-sibling-strip"
              data-testid="review-cross-platform-strip"
            >
              <span className="wb-sibling-strip-label">同源跨平台对照</span>
              <div className="wb-sibling-strip-pills">
                {crossPlatformSiblings.map((sib) => (
                  <button
                    key={sib.workId}
                    type="button"
                    className="wb-sibling-pill tabular-nums"
                    title={`切换查看 ${sib.platform} 同源作品「${sib.title}」`}
                    onClick={() => onJumpToWorkId(sib.workId)}
                    data-testid={`review-sibling-${sib.rawWorkId}`}
                  >
                    <PlatformLogo platform={sib.platform} size={13} />
                    <span>{sib.platform}</span>
                    <span className="wb-sibling-pill-val">
                      {sib.basisValue !== null
                        ? `${formatCompactNumber(sib.basisValue)} ${sib.basis === '播放' ? '播' : '赞'}`
                        : '暂无'}
                    </span>
                    {sib.paceLabel ? (
                      <span
                        className="wb-sibling-pill-pace"
                        data-tone={
                          sib.paceTone === 1 ? 'up' : sib.paceTone === -1 ? 'down' : 'flat'
                        }
                      >
                        {sib.paceLabel}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </header>

        {/* 1 → 2 Co-Screen: Verdict + Metrics (left) paired with Video Stage (right when attached, compact bar above Notes when unattached) */}
        <div
          className={hasAttachedVideo ? 'wb-review-coscreen' : 'wb-review-stack'}
          data-testid="review-coscreen-section"
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            {/* Diagnostic Verdict Card (Plan 1: 3-zone beeswarm spectrum + top-layer colored beacon) */}
            <SketchCard variant="raised" data-testid="review-verdict-card">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="wb-toolbar-row">
                  <div className="wb-inline-actions" style={{ gap: 6 }}>
                    <span
                      className="sketch-badge"
                      style={{
                        color: verdictAccent,
                        borderColor: `color-mix(in srgb, ${verdictAccent} 55%, transparent)`,
                        backgroundColor: `color-mix(in srgb, ${verdictAccent} 12%, transparent)`,
                      }}
                      data-testid="review-verdict-badge"
                    >
                      {comparison.verdictBadge}
                    </span>
                    {isRampUp48h ? (
                      <span
                        className="sketch-badge"
                        style={{
                          color: 'var(--status-warn)',
                          borderColor: 'color-mix(in srgb, var(--status-warn) 45%, transparent)',
                          backgroundColor: 'color-mix(in srgb, var(--status-warn) 10%, transparent)',
                        }}
                        data-testid="review-rampup-pill"
                      >
                        ⏱ 首日爬坡中（同龄对比）
                      </span>
                    ) : null}
                    {isSmallSample ? (
                      <span
                        className="sketch-badge tabular-nums"
                        style={{
                          color: 'var(--sketch-ink-muted)',
                          borderColor: 'var(--sketch-ink-border)',
                          backgroundColor: 'var(--sketch-subtle-paper)',
                        }}
                        data-testid="review-small-sample-pill"
                      >
                        同账号第 {comparison.totalWithOwn} 条作品
                      </span>
                    ) : null}
                    {comparison.is30DayHigh ? (
                      <span
                        className="sketch-badge"
                        style={{
                          color: 'var(--sketch-warning-amber)',
                          borderColor:
                            'color-mix(in srgb, var(--sketch-warning-amber) 45%, transparent)',
                          backgroundColor:
                            'color-mix(in srgb, var(--sketch-warning-amber) 12%, transparent)',
                        }}
                        data-testid="review-30d-high-badge"
                      >
                        ★ 近 30 天最佳代表作
                      </span>
                    ) : null}
                  </div>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 'var(--text-caption)',
                      color: hoveredPeer ? 'var(--sketch-ink)' : 'var(--sketch-ink-muted)',
                    }}
                  >
                    {hoveredPeer
                      ? `「${hoveredPeer.title}」 · ${work.basis} ${formatCompactNumber(hoveredPeer.value)}`
                      : comparison.peerDots.length > 0
                        ? `同账号 ${comparison.totalWithOwn} 条可比作品（滑过查看，点击切换）`
                        : ''}
                  </span>
                </div>

            <div style={{ fontSize: '14.5px', fontWeight: 600 }} data-testid="review-verdict-headline">
              {comparison.verdictHeadline}
            </div>
            <div style={{ fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
              {comparison.verdictAdvice}
            </div>

            {comparison.peerDots.length >= 2 ? (
              <svg
                className="wb-peer-strip"
                viewBox={`0 0 ${stripWidth} ${stripHeight}`}
                role="img"
                aria-label="同账号作品分布对比条"
                data-testid="review-peer-strip"
              >
                {/* 3-zone subtle diagnostic track */}
                {lowZoneX !== null && highZoneX !== null ? (
                  <>
                    <line
                      x1={stripPad}
                      y1={trackY}
                      x2={Math.max(stripPad, lowZoneX)}
                      y2={trackY}
                      stroke="color-mix(in srgb, var(--sketch-warning-amber) 38%, transparent)"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                    <line
                      x1={Math.max(stripPad, lowZoneX)}
                      y1={trackY}
                      x2={Math.min(stripWidth - stripPad, highZoneX)}
                      y2={trackY}
                      stroke="var(--sketch-ink-border)"
                      strokeWidth="2.5"
                    />
                    <line
                      x1={Math.min(stripWidth - stripPad, highZoneX)}
                      y1={trackY}
                      x2={stripWidth - stripPad}
                      y2={trackY}
                      stroke="color-mix(in srgb, var(--sketch-delta-up) 38%, transparent)"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                  </>
                ) : (
                  <line
                    x1={stripPad}
                    y1={trackY}
                    x2={stripWidth - stripPad}
                    y2={trackY}
                    stroke="var(--sketch-ink-border)"
                    strokeWidth="2"
                  />
                )}

                {/* Logarithmic scale endpoints so min/max range is clear at a glance */}
                <text
                  x={stripPad}
                  y={stripHeight - 4}
                  textAnchor="start"
                  fontSize="9.5"
                  fill="var(--sketch-ink-muted)"
                  opacity="0.72"
                  className="tabular-nums"
                >
                  {formatCompactNumber(minPeerVal)}
                </text>
                <text
                  x={stripWidth - stripPad}
                  y={stripHeight - 4}
                  textAnchor="end"
                  fontSize="9.5"
                  fill="var(--sketch-ink-muted)"
                  opacity="0.72"
                  className="tabular-nums"
                >
                  {formatCompactNumber(maxPeerVal)}
                </text>

                {/* P25–P75 interquartile box (shown only when >= 6 comparable works) */}
                {p25X !== null && p75X !== null && p75X >= p25X ? (
                  <rect
                    x={p25X}
                    y={trackY - 5}
                    width={Math.max(6, p75X - p25X)}
                    height={10}
                    rx={5}
                    fill="var(--sketch-ink-wash)"
                    stroke="var(--sketch-ink-faint)"
                    strokeWidth="0.75"
                    data-testid="review-p25-p75-box"
                  >
                    <title>{`常态区间 P25–P75：${formatCompactNumber(comparison.p25Value!)} ~ ${formatCompactNumber(comparison.p75Value!)}`}</title>
                  </rect>
                ) : null}

                {/* Median reference tick */}
                {medianX !== null && comparison.basisMedian !== null ? (
                  <g>
                    <line
                      x1={medianX}
                      y1={trackY - 12}
                      x2={medianX}
                      y2={trackY + 12}
                      stroke="var(--sketch-ink-strong-border)"
                      strokeDasharray="3 2"
                      strokeWidth="1.4"
                    />
                    <text
                      x={Math.max(38, Math.min(stripWidth - 38, medianX))}
                      y={stripHeight - 4}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontWeight="600"
                      fill="var(--sketch-ink-muted)"
                      className="tabular-nums"
                    >
                      平常 {formatCompactNumber(comparison.basisMedian)}
                    </text>
                  </g>
                ) : null}

                {/* Other peer works (borderless translucent beeswarm dots, drawn BEFORE current beacon) */}
                {otherPeerDots.map((dot) => {
                  const cx = toStripX(dot.value);
                  const cy = trackY + (beeswarmOffsets.get(dot.workId) ?? 0);
                  const isHovered = hoveredPeerId === dot.workId;
                  const ratio =
                    comparison.basisMedian && comparison.basisMedian > 0
                      ? dot.value / comparison.basisMedian
                      : 1;
                  const fill =
                    ratio <= 0.8
                      ? 'color-mix(in srgb, var(--sketch-warning-amber) 38%, transparent)'
                      : ratio >= 1.2
                        ? 'color-mix(in srgb, var(--sketch-delta-up) 42%, transparent)'
                        : 'color-mix(in srgb, var(--sketch-ink) 22%, transparent)';

                  return (
                    <circle
                      key={dot.workId}
                      cx={cx}
                      cy={cy}
                      r={isHovered ? 4.8 : 2.6}
                      fill={isHovered ? 'var(--sketch-ink)' : fill}
                      tabIndex={0}
                      role="button"
                      aria-label={`切换到「${dot.title}」(${work.basis} ${formatCompactNumber(dot.value)})`}
                      style={{ cursor: 'pointer', transition: 'r 120ms ease', outline: 'none' }}
                      onMouseEnter={() => setHoveredPeerId(dot.workId)}
                      onMouseLeave={() => setHoveredPeerId(null)}
                      onFocus={() => setHoveredPeerId(dot.workId)}
                      onBlur={() => setHoveredPeerId(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onJumpToWorkId(dot.workId);
                        }
                      }}
                      onClick={() => onJumpToWorkId(dot.workId)}
                      data-testid={`review-peer-dot-${dot.rawWorkId}`}
                    >
                      <title>{`${dot.title} (${formatCompactNumber(dot.value)})`}</title>
                    </circle>
                  );
                })}

                {/* Current work beacon — ALWAYS drawn LAST on top with semantic glow & callout pill */}
                {currentPeerDot ? (() => {
                  const curX = toStripX(currentPeerDot.value);
                  const pillX = Math.max(46, Math.min(stripWidth - 46, curX));
                  return (
                    <g
                      tabIndex={0}
                      role="img"
                      aria-label={`当前作品：${currentPeerDot.title}，${work.basis} ${formatCompactNumber(currentPeerDot.value)}，${currentShortPlace}`}
                      onMouseEnter={() => setHoveredPeerId(currentPeerDot.workId)}
                      onMouseLeave={() => setHoveredPeerId(null)}
                      onFocus={() => setHoveredPeerId(currentPeerDot.workId)}
                      onBlur={() => setHoveredPeerId(null)}
                      data-testid={`review-peer-dot-${currentPeerDot.rawWorkId}`}
                    >
                      <title>{`${currentPeerDot.title}（这一条 · ${formatCompactNumber(currentPeerDot.value)}）`}</title>
                      <circle
                        cx={curX}
                        cy={trackY}
                        r="10.5"
                        fill={`color-mix(in srgb, ${verdictAccent} 22%, transparent)`}
                      />
                      <circle
                        cx={curX}
                        cy={trackY}
                        r="7"
                        fill="var(--sketch-card-paper)"
                      />
                      <circle
                        cx={curX}
                        cy={trackY}
                        r="5.2"
                        fill={verdictAccent}
                      />
                      <rect
                        x={pillX - 38}
                        y={4}
                        width={76}
                        height={18}
                        rx={9}
                        fill={`color-mix(in srgb, ${verdictAccent} 16%, var(--sketch-card-paper))`}
                        stroke={verdictAccent}
                        strokeWidth="1"
                      />
                      <text
                        x={pillX}
                        y={16.5}
                        textAnchor="middle"
                        fontSize="10"
                        fontWeight="600"
                        fill={verdictAccent}
                      >
                        当前 · {currentShortPlace}
                      </text>
                    </g>
                  );
                })() : null}
              </svg>
            ) : null}

            {comparison.rootCauseHint ? (
              <div
                className="wb-root-cause-callout"
                data-testid="review-root-cause-hint"
              >
                <span>{comparison.rootCauseHint}</span>
                {comparison.is30DayHigh ? (
                  <SketchButton
                    variant="inline"
                    size="sm"
                    onClick={() =>
                      handleFillAiImprovement(
                        `【近 30 天代表作复用】保留这次「${work.title.slice(0, 18)}」的前 3 秒钩子与选题切入，下条继续沿用。`,
                      )
                    }
                    data-testid="review-fill-highlight-template-btn"
                  >
                    写入可复用模板
                  </SketchButton>
                ) : null}
              </div>
            ) : null}
          </div>
        </SketchCard>

            {/* Compact Metric Strip */}
            {metricTiles.length > 0 ? (
              <div className="wb-metric-grid" data-testid="review-metric-grid">
                {metricTiles.map((tile) => (
                  <div key={tile.key} className="wb-metric-tile">
                    <span className="wb-metric-label">{tile.label}</span>
                    <span className="wb-metric-value tabular-nums">
                      {tile.value}
                      {tile.deltaText ? (
                        <span
                          style={{
                            fontSize: 'var(--text-caption)',
                            marginLeft: 6,
                            color: 'var(--sketch-delta-up)',
                          }}
                        >
                          {tile.deltaText}
                        </span>
                      ) : null}
                    </span>
                    {tile.subText ? (
                      <span className="wb-metric-sub tabular-nums">{tile.subText}</span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {/* 4-Dimension Rate Diagnostics Strip (shown when sampleTier === 'full' >= 6 works) */}
            {comparison.rateDiagnostics.length > 0 ? (
              <div
                className="wb-rate-diag-strip"
                data-testid="review-rate-diagnostics"
              >
                <div className="wb-rate-diag-head">
                  <span>互动率病因雷达（以{comparison.rateDenominatorLabel}为分母 · 对比平常中位数）</span>
                </div>
                <div className="wb-rate-diag-grid">
                  {comparison.rateDiagnostics.map((item) => {
                    const clampedRatio = Math.max(0, Math.min(2, item.ratioToMedian));
                    const barLeftPct =
                      clampedRatio >= 1 ? 50 : Math.max(4, clampedRatio * 50);
                    const barWidthPct = Math.max(4, Math.abs(clampedRatio - 1) * 50);
                    const toneAttr =
                      item.tone === 1 ? 'strong' : item.tone === -1 ? 'weak' : 'neutral';
                    return (
                      <div
                        key={item.key}
                        className="wb-rate-diag-item"
                        data-tone={toneAttr}
                      >
                        <div className="wb-rate-diag-row tabular-nums">
                          <span className="wb-rate-diag-label">{item.label}</span>
                          <span className="wb-rate-diag-val">
                            {(item.currentRate * 100).toFixed(1)}% ·{' '}
                            {item.ratioToMedian.toFixed(1)}×
                          </span>
                        </div>
                        <div className="wb-rate-diag-track" aria-hidden="true">
                          <div className="wb-rate-diag-midline" />
                          <div
                            className="wb-rate-diag-fill"
                            data-tone={toneAttr}
                            style={{
                              left: `${barLeftPct.toFixed(1)}%`,
                              width: `${barWidthPct.toFixed(1)}%`,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* Step 2: Video Stage (side-by-side when attached, quiet 1-line strip above Notes when unattached) */}
          <ReviewVideoStage
            ref={videoStageRef}
            localVideoPath={draftLocalVideoPath}
            onAttachPath={onAttachVideoPath}
            onUnlinkVideo={onUnlinkVideoPath}
          />
        </div>

        {/* Step 3: Side-by-side Notes directly below 1 → 2 co-screen */}
        <ReviewNoteEditors
          shortcomings={draftShortcomings}
          improvements={draftImprovements}
          onChangeShortcomings={onChangeShortcomings}
          onChangeImprovements={onChangeImprovements}
          onBlurFlush={onBlurFlush}
          saveStatus={saveStatus}
          saveError={saveError}
          previousCallout={previousCallout}
          onJumpToCallout={onJumpToWorkId}
          onNextPendingWork={onNextPendingWork}
          shortcomingsRef={shortcomingsRef}
          improvementsRef={improvementsRef}
        />

        {/* Linked Growth Comparison Curve */}
        <ReviewGrowthChart growth={growth} verdictTone={verdictTone} />

        {/* Comments & AI Insight */}
        <ReviewCommentsSection
          key={work.id}
          work={work}
          aiConfigured={aiConfigured}
          onFillImprovement={handleFillAiImprovement}
        />

        <LazyReviewShareCardModal
          open={shareModalOpen}
          onClose={() => setShareModalOpen(false)}
          work={work}
          comparison={comparison}
          shortcomings={draftShortcomings}
          improvements={draftImprovements}
        />
      </div>
    </section>
  );
}

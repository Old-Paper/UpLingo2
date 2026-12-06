import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  formatMonthDay,
  type FollowerTrendResult,
  type PublishedWorkItem,
} from '../../domain/followerTrends';
import {
  formatCompactNumber,
  formatIntegerZh,
  getPlatformChartColor,
  normalizePlatformName,
} from '../sketchbook';

export interface FollowerGrowthChartProps {
  trend: FollowerTrendResult;
  mode: 'gain' | 'percent' | 'total';
  works: PublishedWorkItem[];
  highlightedPlatform: string | null;
  onSelectWork: (work: PublishedWorkItem) => void;
  onSwitchMode?: (mode: 'gain' | 'percent' | 'total') => void;
}

const DEFAULT_SVG_WIDTH = 760;
const SVG_HEIGHT = 188;
const PLOT_TOP = 10;
const PLOT_BOTTOM = 132;
const BAR_TOP = 144;
const BAR_HEIGHT = 20;
const AXIS_BOTTOM = 181;

let cachedChartWidth = DEFAULT_SVG_WIDTH;
let lastAnimatedChartSig: string | null = null;

function computeNiceTicks(minVal: number, maxVal: number): { ticks: number[]; step: number } {
  const span = Math.max(10, maxVal - minVal);
  const rawStep = span / 3;
  const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const candidates = [1, 2, 2.5, 5, 10];
  let step = pow;
  for (const c of candidates) {
    if (c * pow >= rawStep) {
      step = c * pow;
      break;
    }
  }
  const start = Math.ceil(minVal / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= maxVal; v += step) {
    ticks.push(Math.round(v));
    if (ticks.length >= 4) break;
  }
  return { ticks, step: Math.max(1, Math.round(step)) };
}

function formatAxisTick(
  value: number,
  step: number,
  signed = false,
  isPercent = false,
): string {
  const prefix = signed && value > 0 ? '+' : '';
  if (isPercent) {
    return `${prefix}${Math.abs(value) < 10 ? value.toFixed(1) : Math.round(value)}%`;
  }
  if (Math.abs(value) < 10_000) {
    return `${prefix}${formatIntegerZh(value)}`;
  }
  const decimals = step % 1_000 === 0 ? 1 : step % 100 === 0 ? 2 : 3;
  const raw = (value / 10_000).toFixed(decimals);
  return `${prefix}${raw}万`;
}

function buildContiguousRuns(
  coords: Array<{ x: number; y: number } | null>,
): Array<Array<{ x: number; y: number }>> {
  const runs: Array<Array<{ x: number; y: number }>> = [];
  let current: Array<{ x: number; y: number }> = [];
  for (const pt of coords) {
    if (pt) {
      current.push(pt);
    } else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    runs.push(current);
  }
  return runs;
}

export function FollowerGrowthChart({
  trend,
  mode,
  works,
  highlightedPlatform,
  onSelectWork,
  onSwitchMode,
}: FollowerGrowthChartProps) {
  const gradPrefix = useId();
  const plotWrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [hoveredSidePlatform, setHoveredSidePlatform] = useState<string | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(cachedChartWidth);

  const effectiveHighlight = hoveredSidePlatform ?? highlightedPlatform;

  useEffect(() => {
    const el = plotWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w >= 260) {
        cachedChartWidth = w;
        setMeasuredWidth(w);
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const svgWidth = measuredWidth;
  const dates = trend.displayedDates;
  const numDays = dates.length;
  const leftMargin = mode === 'total' ? 54 : 46;
  const rightMargin = 16;
  const plotWidth = Math.max(120, svgWidth - leftMargin - rightMargin);
  const plotMaxX = leftMargin + plotWidth;

  const xForIndex = (idx: number) => {
    if (numDays <= 1) return leftMargin + plotWidth / 2;
    return leftMargin + (idx / (numDays - 1)) * plotWidth;
  };

  const chartModel = useMemo(() => {
    if (mode === 'gain' || mode === 'percent') {
      const isPercent = mode === 'percent';
      const seriesList = trend.platformSeries.map((s) => {
        const anchor =
          s.baselineFollowers ??
          s.points.find((v): v is number => v !== null) ??
          null;
        const plotPoints = s.points.map((v) => {
          if (v === null || anchor === null) return null;
          if (isPercent) {
            return anchor > 0 ? ((v - anchor) / anchor) * 100 : 0;
          }
          return v - anchor;
        });
        const pctDelta =
          isPercent && anchor !== null && anchor > 0 && s.currentFollowers !== null
            ? ((s.currentFollowers - anchor) / anchor) * 100
            : null;
        return {
          platform: s.platform,
          color: getPlatformChartColor(s.platform),
          points: plotPoints,
          rawPoints: s.points,
          currentFollowers: s.currentFollowers,
          periodDelta: s.periodDelta ?? s.rangeGain?.value ?? null,
          pctDelta,
        };
      });

      const allVals: number[] = [0];
      for (const s of seriesList) {
        for (const v of s.points) {
          if (v !== null) allVals.push(v);
        }
      }
      const rawMin = Math.min(...allVals);
      const rawMax = Math.max(...allVals);
      const spread = Math.max(isPercent ? 1 : 10, rawMax - rawMin);
      const pad = Math.max(isPercent ? 0.2 : 2, spread * 0.12);
      const yMin = rawMin < 0 ? rawMin - pad : 0;
      const yMax = rawMax + pad;
      const yForVal = (v: number) =>
        PLOT_BOTTOM - ((v - yMin) / Math.max(0.1, yMax - yMin)) * (PLOT_BOTTOM - PLOT_TOP);
      const { ticks, step } = isPercent
        ? (() => {
            const hi = Math.max(1, Math.ceil(yMax));
            const lo = yMin < 0 ? Math.floor(yMin) : 0;
            const mid = Math.round(((hi + lo) / 2) * 10) / 10;
            const list = Array.from(new Set([lo, 0, mid, hi])).sort((a, b) => a - b);
            return { ticks: list.slice(0, 4), step: 1 };
          })()
        : computeNiceTicks(yMin, yMax);
      const gainTicks = ticks.includes(0)
        ? ticks
        : [0, ...ticks.filter((t) => Math.abs(t) >= step * 0.5)].slice(0, 4);

      return {
        kind: 'gain' as const,
        isPercent,
        seriesList,
        yForVal,
        zeroY: yForVal(0),
        ticks: gainTicks,
        tickStep: step,
      };
    }

    const activeSeries = effectiveHighlight
      ? trend.platformSeries.find(
          (s) => s.platform === normalizePlatformName(effectiveHighlight),
        ) ?? null
      : null;

    const totalPoints = activeSeries ? activeSeries.points : trend.continuousTotals;
    const totalColor = activeSeries
      ? getPlatformChartColor(activeSeries.platform)
      : 'var(--sketch-ink)';
    const labelName = activeSeries ? activeSeries.platform : '全平台';
    const nonNull = totalPoints.filter((v): v is number => v !== null);
    const low = nonNull.length > 0 ? Math.min(...nonNull) : 0;
    const high = nonNull.length > 0 ? Math.max(...nonNull) : 100;
    const spread = Math.max(high - low, Math.max(10, Math.floor(high / 50)));
    const pad = Math.max(1, Math.floor(spread / 8));
    const yMin = Math.max(0, low - pad);
    const yMax = high + pad;
    const yForVal = (v: number) =>
      PLOT_BOTTOM - ((v - yMin) / Math.max(1, yMax - yMin)) * (PLOT_BOTTOM - PLOT_TOP);
    const { ticks, step } = computeNiceTicks(yMin, yMax);
    const firstVal = nonNull[0] ?? null;
    const lastVal = nonNull[nonNull.length - 1] ?? null;
    const lastValidIdx = totalPoints.reduce<number>((acc, v, idx) => (v !== null ? idx : acc), -1);
    const tailIsEstimated =
      !activeSeries &&
      lastValidIdx >= 1 &&
      (trend.continuousDayMeta[lastValidIdx]?.carriedPlatforms.length ?? 0) > 0;

    return {
      kind: 'total' as const,
      labelName,
      totalPoints,
      totalColor,
      yForVal,
      ticks,
      tickStep: step,
      validCount: nonNull.length,
      endDelta: firstVal !== null && lastVal !== null && nonNull.length >= 2 ? lastVal - firstVal : null,
      lastVal,
      tailIsEstimated,
      lateStartNote: null as string | null,
    };
  }, [mode, trend, effectiveHighlight, svgWidth, numDays]);

  const sidePanelRows = useMemo(() => {
    const rows = trend.platformSeries.map((s) => {
      const anchor =
        s.baselineFollowers ??
        s.points.find((v): v is number => v !== null) ??
        null;
      const periodDelta = s.periodDelta ?? s.rangeGain?.value ?? null;
      const pctDelta =
        anchor !== null && anchor > 0 && s.currentFollowers !== null
          ? ((s.currentFollowers - anchor) / anchor) * 100
          : null;
      return {
        platform: s.platform,
        color: getPlatformChartColor(s.platform),
        currentFollowers: s.currentFollowers,
        periodDelta,
        pctDelta,
      };
    });
    return rows.sort((a, b) => {
      if (mode === 'percent') {
        return (b.pctDelta ?? -Infinity) - (a.pctDelta ?? -Infinity);
      }
      if (mode === 'gain') {
        const dDiff = (b.periodDelta ?? -Infinity) - (a.periodDelta ?? -Infinity);
        if (dDiff !== 0) return dDiff;
      }
      return (b.currentFollowers ?? -1) - (a.currentFollowers ?? -1);
    });
  }, [mode, trend.platformSeries]);

  const barModel = useMemo(() => {
    const activeSeries = effectiveHighlight
      ? trend.platformSeries.find(
          (s) => s.platform === normalizePlatformName(effectiveHighlight),
        ) ?? null
      : null;

    const bars = dates.map((_, idx) => {
      if (activeSeries) {
        return {
          delta: activeSeries.dailyDeltas[idx] ?? null,
          missing: activeSeries.dailyDeltas[idx] === null ? [activeSeries.platform] : [],
        };
      }
      if (mode === 'total') {
        const d = trend.allDailyDeltas[idx] ?? trend.continuousDailyDeltas[idx] ?? null;
        const meta = trend.continuousDayMeta[idx];
        const missing = meta ? meta.carriedPlatforms : [];
        return { delta: d, missing };
      }
      let sum = 0;
      let hasAny = false;
      const missing: string[] = [];
      for (const s of trend.platformSeries) {
        const d = s.dailyDeltas[idx];
        if (d !== null) {
          sum += d;
          hasAny = true;
        } else {
          missing.push(s.platform);
        }
      }
      return { delta: hasAny ? sum : null, missing };
    });

    const maxAbs = Math.max(
      1,
      ...bars.map((b) => (b.delta !== null ? Math.abs(b.delta) : 0)),
    );
    const spacing = numDays > 1 ? plotWidth / (numDays - 1) : plotWidth;
    const barWidth = Math.max(2, Math.min(6.5, spacing * 0.68));

    return { bars, maxAbs, barWidth };
  }, [dates, highlightedPlatform, mode, numDays, plotWidth, trend]);

  const workDots = useMemo(() => {
    const dateIdxMap = new Map<string, number>();
    dates.forEach((d, idx) => dateIdxMap.set(d, idx));

    const scopedIds = new Set(trend.filteredAccounts.map((a) => a.id));
    const normH = effectiveHighlight ? normalizePlatformName(effectiveHighlight) : null;
    const dots: Array<{
      work: PublishedWorkItem;
      dayIdx: number;
      x: number;
      y: number;
      color: string;
    }> = [];

    for (const work of works) {
      if (!scopedIds.has(work.accountId) || !work.publishedDay) continue;
      const dayIdx = dateIdxMap.get(work.publishedDay);
      if (dayIdx === undefined) continue;

      let yVal: number | null = null;
      if (chartModel.kind === 'gain') {
        const s = chartModel.seriesList.find((item) => item.platform === work.platform);
        if (!s) continue;
        for (let i = dayIdx; i >= 0; i--) {
          if (s.points[i] !== null) {
            yVal = chartModel.yForVal(s.points[i]!);
            break;
          }
        }
        if (yVal === null) continue;
      } else {
        if (normH !== null && work.platform !== normH) continue;
        if (chartModel.validCount < 2) continue;
        for (let i = dayIdx; i >= 0; i--) {
          if (chartModel.totalPoints[i] !== null) {
            yVal = chartModel.yForVal(chartModel.totalPoints[i]!);
            break;
          }
        }
        if (yVal === null) continue;
      }

      dots.push({
        work,
        dayIdx,
        x: xForIndex(dayIdx),
        y: yVal,
        color: getPlatformChartColor(work.platform),
      });
    }
    return dots;
  }, [chartModel, dates, effectiveHighlight, trend.filteredAccounts, works, svgWidth]);

  const handlePointerMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (numDays === 0 || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const scaleX = svgWidth / rect.width;
    const svgX = (e.clientX - rect.left) * scaleX;
    const ratio = numDays <= 1 ? 0 : (svgX - leftMargin) / plotWidth;
    const idx = Math.max(0, Math.min(numDays - 1, Math.round(ratio * (numDays - 1))));
    setActiveIndex(idx);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    if (numDays === 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev === null ? numDays - 1 : Math.max(0, prev - 1),
      );
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveIndex((prev) => (prev === null ? 0 : Math.min(numDays - 1, prev + 1)));
    } else if (e.key === 'Escape') {
      setActiveIndex(null);
    }
  };

  const hasAnyPlotData =
    chartModel.kind === 'gain'
      ? chartModel.seriesList.some((s) => s.points.some((p) => p !== null))
      : chartModel.totalPoints.some((p) => p !== null);

  const drawKey = `${mode}-${trend.days}-${dates[0] ?? ''}-${dates[dates.length - 1] ?? ''}-${trend.platformSeries.map((s) => s.platform).join(',')}`;
  const shouldPlayDrawIn =
    hasAnyPlotData &&
    lastAnimatedChartSig !== null &&
    lastAnimatedChartSig !== drawKey;

  useEffect(() => {
    if (hasAnyPlotData) {
      lastAnimatedChartSig = drawKey;
    }
  }, [hasAnyPlotData, drawKey]);

  if (!hasAnyPlotData) {
    return (
      <div
        className="sketch-card sketch-card--subtle"
        style={{ textAlign: 'center', padding: '20px' }}
        data-testid="today-chart-empty"
      >
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
          近 {trend.days} 天暂无可绘制的生效快照，刷新或手动录入数据后将自动生成趋势曲线。
        </p>
      </div>
    );
  }

  const totalHasInsufficientLine = chartModel.kind === 'total' && chartModel.validCount < 2;

  const activeDate = activeIndex !== null ? dates[activeIndex] : null;
  const activeDayWorks =
    activeDate !== null
      ? works.filter(
          (w) =>
            w.publishedDay === activeDate &&
            trend.filteredAccounts.some((a) => a.id === w.accountId),
        )
      : [];

  const activeSvgX = activeIndex !== null ? xForIndex(activeIndex) : 0;
  const tooltipWidth = 236;
  const tooltipLeft =
    activeSvgX + 12 + tooltipWidth > svgWidth
      ? Math.max(0, activeSvgX - 12 - tooltipWidth)
      : activeSvgX + 12;

  const earliestRecordedIdx = (() => {
    let earliest = numDays;
    if (chartModel.kind === 'gain') {
      for (const s of chartModel.seriesList) {
        const idx = s.points.findIndex((p) => p !== null);
        if (idx >= 0 && idx < earliest) earliest = idx;
      }
    } else {
      const idx = chartModel.totalPoints.findIndex((p) => p !== null);
      if (idx >= 0) earliest = idx;
    }
    return earliest < numDays ? earliest : 0;
  })();

  const chartAriaSummary = `近 ${trend.days} 天粉丝${mode === 'gain' ? '增量' : mode === 'percent' ? '相对增速' : '总量'}趋势图，涵盖 ${trend.platformSeries.map((s) => s.platform).join('、')}。使用左右方向键查看每日详情。`;

  const activeBar = activeIndex !== null ? barModel.bars[activeIndex] : null;
  const normEffectiveHighlight = effectiveHighlight
    ? normalizePlatformName(effectiveHighlight)
    : null;

  return (
    <div
      className="sketch-chart-layout"
      data-testid="today-growth-chart"
      onMouseLeave={() => {
        setActiveIndex(null);
        setHoveredSidePlatform(null);
      }}
    >
      <div
        ref={plotWrapRef}
        className="sketch-chart-container sketch-chart-plot-col"
        onMouseLeave={() => setActiveIndex(null)}
      >
      {totalHasInsufficientLine ? (
        <div className="sketch-chart-insufficient" data-testid="today-chart-total-insufficient">
          <div className="sketch-chart-insufficient-copy">
            <strong>
              {chartModel.kind === 'total' && chartModel.lateStartNote
                ? chartModel.lateStartNote
                : `${chartModel.kind === 'total' ? chartModel.labelName : '全平台'}总量还只有 1 天有效数据`}
            </strong>
            <span>再记录一天即可连成总量曲线；现在可直接切到「增量」查看各平台走势。</span>
          </div>
          {onSwitchMode ? (
            <button
              type="button"
              className="sketch-btn sketch-btn--quiet sketch-btn--sm"
              onClick={() => onSwitchMode('gain')}
              data-testid="chart-switch-to-gain-btn"
            >
              切到增量视图
            </button>
          ) : null}
        </div>
      ) : null}

      <svg
        ref={svgRef}
        className="sketch-chart-svg"
        viewBox={`0 0 ${svgWidth} ${SVG_HEIGHT}`}
        style={{ height: `${SVG_HEIGHT}px` }}
        tabIndex={0}
        role="img"
        aria-label={chartAriaSummary}
        onMouseMove={handlePointerMove}
        onKeyDown={handleKeyDown}
        data-testid="today-growth-chart-svg"
      >
        <defs>
          <linearGradient id={`${gradPrefix}-total-fill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--sketch-ink)" stopOpacity="0.10" />
            <stop offset="100%" stopColor="var(--sketch-ink)" stopOpacity="0.01" />
          </linearGradient>
          <pattern
            id={`${gradPrefix}-unrecorded-hatch`}
            width="8"
            height="8"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="8"
              stroke="var(--sketch-ink)"
              strokeOpacity="0.065"
              strokeWidth="2"
            />
          </pattern>
        </defs>

        {/* Honest Unrecorded Leading Band: never fake a leading slope before first recorded day */}
        {earliestRecordedIdx > 0 && dates[earliestRecordedIdx] ? (
          <g data-testid="chart-unrecorded-band">
            <rect
              x={leftMargin}
              y={PLOT_TOP}
              width={Math.max(0, xForIndex(earliestRecordedIdx) - leftMargin)}
              height={PLOT_BOTTOM - PLOT_TOP}
              fill={`url(#${gradPrefix}-unrecorded-hatch)`}
              rx="3"
            />
            <line
              x1={xForIndex(earliestRecordedIdx)}
              y1={PLOT_TOP}
              x2={xForIndex(earliestRecordedIdx)}
              y2={PLOT_BOTTOM}
              stroke="var(--sketch-ink-border)"
              strokeDasharray="2 3"
              strokeWidth="1"
            />
            {xForIndex(earliestRecordedIdx) - leftMargin >= 56 ? (
              <text
                x={leftMargin + (xForIndex(earliestRecordedIdx) - leftMargin) / 2}
                y={(PLOT_TOP + PLOT_BOTTOM) / 2 + 3}
                textAnchor="middle"
                fontSize="10"
                fill="var(--sketch-ink-muted)"
                opacity="0.82"
              >
                {formatMonthDay(dates[earliestRecordedIdx])} 起记录
              </text>
            ) : null}
          </g>
        ) : null}

        {chartModel.kind === 'gain' ? (
          <g key={drawKey} className={shouldPlayDrawIn ? 'sketch-chart-draw' : undefined}>
            {/* Subtle Y-axis gain reference lines + 0 baseline */}
            {chartModel.ticks.map((tick) => {
              const y = chartModel.yForVal(tick);
              const isZero = tick === 0;
              return (
                <g key={`gain-tick-${tick}`}>
                  <line
                    x1={leftMargin}
                    y1={y}
                    x2={plotMaxX}
                    y2={y}
                    stroke={isZero ? 'var(--sketch-ink-border)' : 'var(--sketch-ink-faint)'}
                    strokeDasharray={isZero ? '3 3' : '2 4'}
                    strokeWidth="1"
                  />
                  <text
                    x={leftMargin - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--sketch-ink-muted)"
                    className="tabular-nums"
                  >
                    {tick === 0
                      ? chartModel.isPercent
                        ? '0%'
                        : '0'
                      : formatAxisTick(tick, chartModel.tickStep, true, chartModel.isPercent)}
                  </text>
                </g>
              );
            })}

            {/* Platform lines: contiguous runs ONLY (never ramp area across unrecorded leading gaps) */}
            {[...chartModel.seriesList]
              .sort((a, b) => {
                if (a.platform === normEffectiveHighlight) return 1;
                if (b.platform === normEffectiveHighlight) return -1;
                return 0;
              })
              .map((s) => {
                const dimmed = normEffectiveHighlight !== null && s.platform !== normEffectiveHighlight;
                const coords = s.points.map((v, idx) =>
                  v !== null ? { x: xForIndex(idx), y: chartModel.yForVal(v) } : null,
                );
                const runs = buildContiguousRuns(coords);

                let lastIdx = -1;
                for (let i = coords.length - 1; i >= 0; i--) {
                  if (coords[i]) {
                    lastIdx = i;
                    break;
                  }
                }
                const lastCoord = lastIdx >= 0 ? coords[lastIdx] : null;

                return (
                  <g
                    key={s.platform}
                    className="sketch-chart-series"
                    opacity={dimmed ? 0.2 : 1}
                    data-platform-line={s.platform}
                  >
                    {runs.map((run, runIdx) => {
                      if (run.length < 2) return null;
                      const lineD = run
                        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                        .join(' ');
                      const areaD = `${lineD} L ${run[run.length - 1].x.toFixed(1)} ${chartModel.zeroY.toFixed(1)} L ${run[0].x.toFixed(1)} ${chartModel.zeroY.toFixed(1)} Z`;
                      return (
                        <g key={`run-${runIdx}`}>
                          <path d={areaD} fill={s.color} fillOpacity={normEffectiveHighlight === s.platform ? 0.09 : 0.045} />
                          <path
                            d={lineD}
                            fill="none"
                            stroke={s.color}
                            strokeWidth={normEffectiveHighlight === s.platform ? '2.4' : '2'}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </g>
                      );
                    })}
                    {/* Bridge dashed connector between non-contiguous runs so sparse sampling still shows trajectory */}
                    {runs.length >= 2
                      ? runs.slice(0, -1).map((run, idx) => {
                          const fromPt = run[run.length - 1];
                          const toPt = runs[idx + 1][0];
                          return (
                            <line
                              key={`bridge-${idx}`}
                              x1={fromPt.x}
                              y1={fromPt.y}
                              x2={toPt.x}
                              y2={toPt.y}
                              stroke={s.color}
                              strokeWidth="1.4"
                              strokeDasharray="2.5 3"
                              opacity="0.5"
                            />
                          );
                        })
                      : null}
                    {lastCoord && lastIdx < numDays - 1 ? (
                      <line
                        x1={lastCoord.x}
                        y1={lastCoord.y}
                        x2={plotMaxX}
                        y2={lastCoord.y}
                        stroke={s.color}
                        strokeWidth="1.4"
                        strokeDasharray="2 3.5"
                        opacity="0.55"
                      />
                    ) : null}
                    {lastCoord ? (
                      <circle cx={lastCoord.x} cy={lastCoord.y} r="3.2" fill={s.color} />
                    ) : null}
                  </g>
                );
              })}
          </g>
        ) : !totalHasInsufficientLine ? (
          <g key={drawKey} className={shouldPlayDrawIn ? 'sketch-chart-draw' : undefined}>
            {chartModel.ticks.map((tick) => {
              const y = chartModel.yForVal(tick);
              return (
                <g key={tick}>
                  <line
                    x1={leftMargin}
                    y1={y}
                    x2={plotMaxX}
                    y2={y}
                    stroke="var(--sketch-ink-faint)"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text
                    x={leftMargin - 7}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--sketch-ink-muted)"
                    className="tabular-nums"
                  >
                    {formatAxisTick(tick, chartModel.tickStep)}
                  </text>
                </g>
              );
            })}

            {(() => {
              const coords = chartModel.totalPoints.map((v, idx) =>
                v !== null ? { x: xForIndex(idx), y: chartModel.yForVal(v) } : null,
              );
              const valid = coords.filter((c): c is { x: number; y: number } => c !== null);
              const lastCoord = valid[valid.length - 1] ?? null;
              const prevCoord = valid.length >= 2 ? valid[valid.length - 2] : null;
              const lastIdx = coords.reduce((acc, c, idx) => (c ? idx : acc), -1);
              const solidCoords =
                chartModel.tailIsEstimated && lastIdx >= 1
                  ? coords.map((c, idx) => (idx === lastIdx ? null : c))
                  : coords;
              const solidRuns = buildContiguousRuns(solidCoords);
              const fullRuns = buildContiguousRuns(coords);

              return (
                <g>
                  {fullRuns.map((run, i) => {
                    if (run.length < 2) return null;
                    const d = `${run.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')} L ${run[run.length - 1].x.toFixed(1)} ${PLOT_BOTTOM} L ${run[0].x.toFixed(1)} ${PLOT_BOTTOM} Z`;
                    return <path key={`area-${i}`} d={d} fill={`url(#${gradPrefix}-total-fill)`} />;
                  })}
                  {solidRuns.map((run, i) => {
                    if (run.length < 2) return null;
                    const d = run
                      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                      .join(' ');
                    return (
                      <path
                        key={i}
                        d={d}
                        fill="none"
                        stroke={chartModel.totalColor}
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    );
                  })}
                  {chartModel.tailIsEstimated && prevCoord && lastCoord ? (
                    <line
                      x1={prevCoord.x}
                      y1={prevCoord.y}
                      x2={lastCoord.x}
                      y2={lastCoord.y}
                      stroke={chartModel.totalColor}
                      strokeWidth="2"
                      strokeDasharray="4 3"
                      strokeLinecap="round"
                    />
                  ) : null}
                  {lastCoord && lastIdx >= 0 && lastIdx < numDays - 1 ? (
                    <line
                      x1={lastCoord.x}
                      y1={lastCoord.y}
                      x2={plotMaxX}
                      y2={lastCoord.y}
                      stroke={chartModel.totalColor}
                      strokeWidth="1.5"
                      strokeDasharray="2 4"
                      opacity="0.55"
                    />
                  ) : null}
                  {lastCoord ? (
                    <circle cx={lastCoord.x} cy={lastCoord.y} r="3.5" fill={chartModel.totalColor} />
                  ) : null}
                </g>
              );
            })()}
          </g>
        ) : null}

        {/* Daily delta bars (bottom sub-track with clear label) */}
        <text
          x={leftMargin - 6}
          y={BAR_TOP + BAR_HEIGHT - 4}
          textAnchor="end"
          fontSize="9.5"
          fill="var(--sketch-ink-muted)"
        >
          日净增
        </text>
        <line
          x1={leftMargin}
          y1={BAR_TOP + BAR_HEIGHT}
          x2={plotMaxX}
          y2={BAR_TOP + BAR_HEIGHT}
          stroke="var(--sketch-ink-faint)"
          strokeWidth="1"
        />
        {barModel.bars.map((bar, idx) => {
          if (bar.delta === null) return null;
          const x = xForIndex(idx) - barModel.barWidth / 2;
          const h = Math.max(1.5, (Math.abs(bar.delta) / barModel.maxAbs) * (BAR_HEIGHT - 2));
          const y = BAR_TOP + BAR_HEIGHT - h;
          const fill =
            bar.delta > 0
              ? 'var(--sketch-delta-up)'
              : bar.delta < 0
                ? 'var(--sketch-delta-down)'
                : 'var(--sketch-ink-muted)';
          const opacity = activeIndex !== null && activeIndex !== idx ? 0.3 : 0.85;
          return (
            <rect
              key={dates[idx]}
              className="sketch-chart-bar"
              x={x}
              y={y}
              width={barModel.barWidth}
              height={h}
              rx="1.5"
              fill={fill}
              opacity={opacity}
              data-testid={`chart-bar-${dates[idx]}`}
            />
          );
        })}

        {/* Published work dots */}
        {(() => {
          const denseDots = workDots.length > 12;
          const visibleDots = denseDots
            ? activeIndex !== null
              ? workDots.filter((dot) => dot.dayIdx === activeIndex)
              : []
            : workDots;
          return visibleDots.map((dot) => {
            const dimmed =
              normEffectiveHighlight !== null && dot.work.platform !== normEffectiveHighlight;
            return (
              <g
                key={`${dot.work.accountId}-${dot.work.id}`}
                className="sketch-chart-work-dot"
                role="button"
                tabIndex={0}
                aria-label={`作品「${dot.work.title}」(${dot.work.platform} ${dot.work.publishedDay})，点击前往复盘`}
                data-testid={`work-dot-${dot.work.id}`}
                style={{ cursor: 'pointer' }}
                opacity={dimmed ? 0.22 : 1}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectWork(dot.work);
                }}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    onSelectWork(dot.work);
                  }
                }}
              >
                <circle cx={dot.x} cy={dot.y} r="14" fill="transparent" />
                <circle
                  className="sketch-chart-dot-ring"
                  cx={dot.x}
                  cy={dot.y}
                  r="4"
                  fill="var(--sketch-card-paper)"
                  stroke={dot.color}
                  strokeWidth="1.75"
                />
              </g>
            );
          });
        })()}

        {/* Hover/Focus Vertical Guide */}
        {activeIndex !== null ? (
          <line
            className="sketch-chart-guide"
            x1={activeSvgX}
            y1={PLOT_TOP}
            x2={activeSvgX}
            y2={BAR_TOP + BAR_HEIGHT}
            stroke="var(--sketch-ink-strong-border)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        ) : null}

        {/* X Axis start / mid / end dates */}
        {numDays > 0 ? (
          <>
            <text
              x={leftMargin}
              y={AXIS_BOTTOM}
              fontSize="10"
              fill="var(--sketch-ink-muted)"
              textAnchor="start"
            >
              {formatMonthDay(dates[0])}
            </text>
            {numDays >= 5 ? (
              <text
                x={xForIndex(Math.floor((numDays - 1) / 2))}
                y={AXIS_BOTTOM}
                fontSize="10"
                fill="var(--sketch-ink-muted)"
                textAnchor="middle"
              >
                {formatMonthDay(dates[Math.floor((numDays - 1) / 2)])}
              </text>
            ) : null}
            <text
              x={plotMaxX}
              y={AXIS_BOTTOM}
              fontSize="10"
              fill="var(--sketch-ink-muted)"
              textAnchor="end"
            >
              {numDays > 1 ? '今天' : formatMonthDay(dates[numDays - 1])}
            </text>
          </>
        ) : null}
      </svg>

      {chartModel.kind === 'total' && !totalHasInsufficientLine && chartModel.lateStartNote ? (
        <div className="sketch-chart-footnote" data-testid="today-chart-late-note">
          {chartModel.lateStartNote}
        </div>
      ) : null}

      <div className="visually-hidden" aria-live="polite" data-testid="chart-aria-live">
        {activeIndex !== null && activeDate
          ? `${formatMonthDay(activeDate)} 净变化 ${
              activeBar?.delta !== null && activeBar?.delta !== undefined
                ? activeBar.delta >= 0
                  ? `+${activeBar.delta}`
                  : `${activeBar.delta}`
                : '无数据'
            }`
          : ''}
      </div>

      {activeIndex !== null && activeDate ? (
        <div
          className="sketch-chart-tooltip"
          style={{ transform: `translate3d(${Math.round(tooltipLeft)}px, 0, 0)` }}
          data-testid="today-chart-tooltip"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>{formatMonthDay(activeDate)}</span>
            <span className="tabular-nums">
              {activeBar?.delta !== null && activeBar?.delta !== undefined
                ? `净变化 ${activeBar.delta >= 0 ? `+${activeBar.delta}` : activeBar.delta}`
                : '暂无日增数据'}
            </span>
          </div>
          {(() => {
            const dayMeta = trend.continuousDayMeta[activeIndex];
            if (mode === 'total' && !highlightedPlatform && dayMeta) {
              const notes: string[] = [];
              if (dayMeta.carriedPlatforms.length > 0) {
                notes.push(`延用最近值：${dayMeta.carriedPlatforms.join('、')}`);
              }
              if (dayMeta.anchoredPlatforms.length > 0) {
                notes.push(`含首日基线：${dayMeta.anchoredPlatforms.join('、')}`);
              }
              if (notes.length > 0) {
                return (
                  <div style={{ color: 'var(--sketch-ink-muted)', fontSize: '11px' }}>
                    {notes.join(' · ')}
                  </div>
                );
              }
            } else if (activeBar && activeBar.missing.length > 0) {
              return (
                <div style={{ color: 'var(--sketch-warning-amber)' }}>
                  当日缺数：{activeBar.missing.join('、')}
                </div>
              );
            }
            return null;
          })()}
          {trend.platformSeries.map((s) => {
            const val = s.points[activeIndex];
            const d = s.dailyDeltas[activeIndex];
            const anchor =
              s.baselineFollowers ?? s.points.find((v): v is number => v !== null) ?? null;
            const pctStr =
              mode === 'percent' && val !== null && anchor !== null && anchor > 0
                ? ` (${(((val - anchor) / anchor) * 100) >= 0 ? '+' : ''}${(((val - anchor) / anchor) * 100).toFixed(1)}%)`
                : null;
            return (
              <div
                key={s.platform}
                style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}
              >
                <span style={{ color: 'var(--sketch-ink-muted)' }}>{s.platform}</span>
                <span className="tabular-nums">
                  {val !== null ? formatCompactNumber(val) : '—'}
                  {pctStr ?? (d !== null ? ` (${d >= 0 ? `+${d}` : d})` : '')}
                </span>
              </div>
            );
          })}
          {activeDayWorks.length > 0 ? (
            <div
              style={{
                borderTop: '1px dashed var(--sketch-ink-faint)',
                paddingTop: '4px',
                marginTop: '2px',
              }}
            >
              {activeDayWorks.slice(0, 3).map((w) => (
                <div
                  key={`${w.accountId}-${w.id}`}
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    color: 'var(--sketch-ink-muted)',
                  }}
                >
                  ▶ {w.title}
                </div>
              ))}
              {activeDayWorks.length > 3 ? (
                <div style={{ color: 'var(--sketch-ink-muted)' }}>
                  等 {activeDayWorks.length} 条作品
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      </div>

      {sidePanelRows.length > 0 ? (
        <aside
          className="sketch-chart-side-panel"
          aria-label="各平台粉丝与区间变化"
          data-testid="today-chart-side-panel"
          onMouseLeave={() => setHoveredSidePlatform(null)}
        >
          <div className="sketch-chart-side-header">
            <span>各平台</span>
            <span>{mode === 'percent' ? '粉丝 / 增速' : '粉丝 / 区间'}</span>
          </div>
          <div className="sketch-chart-side-list">
            {sidePanelRows.map((row) => {
              const isHighlighted = normEffectiveHighlight === row.platform;
              const isDimmed = normEffectiveHighlight !== null && !isHighlighted;
              const deltaVal = mode === 'percent' ? row.pctDelta : row.periodDelta;
              const deltaText =
                mode === 'percent'
                  ? row.pctDelta !== null
                    ? `${row.pctDelta >= 0 ? '+' : ''}${row.pctDelta.toFixed(1)}%`
                    : '—'
                  : row.periodDelta !== null
                    ? row.periodDelta > 0
                      ? `+${formatCompactNumber(row.periodDelta)}`
                      : row.periodDelta < 0
                        ? `-${formatCompactNumber(Math.abs(row.periodDelta))}`
                        : '+0'
                    : '—';
              const deltaColor =
                deltaVal !== null
                  ? deltaVal > 0
                    ? 'var(--sketch-delta-up)'
                    : deltaVal < 0
                      ? 'var(--sketch-delta-down)'
                      : 'var(--sketch-ink-muted)'
                  : 'var(--sketch-ink-muted)';

              return (
                <div
                  key={row.platform}
                  className={`sketch-chart-side-row${isHighlighted ? ' is-active' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                  onMouseEnter={() => setHoveredSidePlatform(row.platform)}
                  data-testid={`chart-side-platform-${row.platform}`}
                >
                  <span className="sketch-chart-side-name">
                    <span
                      className="sketch-chart-side-dot"
                      style={{ backgroundColor: row.color }}
                      aria-hidden="true"
                    />
                    <span style={{ color: row.color, fontWeight: 600 }}>{row.platform}</span>
                  </span>
                  <span className="sketch-chart-side-stats tabular-nums">
                    <span className="sketch-chart-side-count">
                      {row.currentFollowers !== null
                        ? formatCompactNumber(row.currentFollowers)
                        : '—'}
                    </span>
                    <span className="sketch-chart-side-delta" style={{ color: deltaColor }}>
                      {deltaText}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </aside>
      ) : null}
    </div>
  );
}

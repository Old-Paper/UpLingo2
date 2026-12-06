import { useId, useState } from 'react';
import { formatCompactNumber, SketchCard } from '../sketchbook';
import type { WorkGrowthComparisonResult } from '../../domain/workReview';

export interface ReviewGrowthChartProps {
  growth: WorkGrowthComparisonResult;
  verdictTone?: -1 | 0 | 1;
}

export function ReviewGrowthChart({ growth, verdictTone = 0 }: ReviewGrowthChartProps) {
  const titleId = useId();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const lineColor =
    verdictTone === 1
      ? 'var(--sketch-delta-up)'
      : verdictTone === -1
        ? 'var(--sketch-warning-amber)'
        : 'var(--sketch-brand-blue)';

  if (growth.hiddenOlderNoSamples) {
    return null;
  }

  if (growth.waitingHint) {
    return (
      <SketchCard variant="subtle" data-testid="review-growth-waiting">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <strong style={{ fontSize: 'var(--text-section-title)' }}>同龄成长对比</strong>
          <p style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
            {growth.waitingHint}
          </p>
        </div>
      </SketchCard>
    );
  }

  const width = 560;
  const height = 160;
  const padL = 44;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const allValues = [
    ...growth.points.map((p) => p.value),
    ...growth.medianCurve.map((p) => p.value),
  ];
  const maxVal = Math.max(1, ...allValues);
  const maxAge = Math.max(1, ...growth.points.map((p) => p.ageHours));

  const toX = (age: number) => padL + (age / maxAge) * innerW;
  const toY = (val: number) => padT + innerH - (val / maxVal) * innerH;

  const ownPolyline = growth.points
    .map((p) => `${toX(p.ageHours).toFixed(1)},${toY(p.value).toFixed(1)}`)
    .join(' ');

  const medianPolyline = growth.medianCurve
    .map((p) => `${toX(p.ageHours).toFixed(1)},${toY(p.value).toFixed(1)}`)
    .join(' ');

  const hoveredPoint =
    hoverIndex !== null ? growth.points[hoverIndex] ?? null : null;

  return (
    <SketchCard variant="raised" data-testid="review-growth-section">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="wb-toolbar-row">
          <strong id={titleId} style={{ fontSize: 'var(--text-section-title)' }}>
            同龄成长对比
          </strong>
          <span
            className="tabular-nums"
            style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}
          >
            {hoveredPoint
              ? `${Math.round(hoveredPoint.ageHours)}h · ${growth.basis} ${formatCompactNumber(hoveredPoint.value)}`
              : '实线：本条作品 · 虚线：同龄中位数'}
          </span>
        </div>

        <p
          className="tabular-nums"
          style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink)' }}
          data-testid="review-growth-summary"
        >
          {growth.summaryLine}
        </p>

        {growth.points.length >= 2 ? (
          <svg
            className="wb-growth-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-labelledby={titleId}
            data-testid="review-growth-svg"
          >
            <line
              x1={padL}
              y1={padT + innerH}
              x2={width - padR}
              y2={padT + innerH}
              stroke="var(--sketch-ink-faint)"
              strokeWidth="1"
            />
            <line
              x1={padL}
              y1={padT}
              x2={width - padR}
              y2={padT}
              stroke="var(--sketch-ink-faint)"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <text
              x={padL - 6}
              y={padT + 4}
              textAnchor="end"
              fontSize="10"
              fill="var(--sketch-ink-muted)"
            >
              {formatCompactNumber(maxVal)}
            </text>
            <text
              x={padL - 6}
              y={padT + innerH}
              textAnchor="end"
              fontSize="10"
              fill="var(--sketch-ink-muted)"
            >
              0
            </text>
            <text
              x={padL}
              y={height - 6}
              textAnchor="start"
              fontSize="10"
              fill="var(--sketch-ink-muted)"
            >
              0h
            </text>
            <text
              x={width - padR}
              y={height - 6}
              textAnchor="end"
              fontSize="10"
              fill="var(--sketch-ink-muted)"
            >
              {maxAge >= 48 ? `${Math.round(maxAge / 24)}天` : `${Math.round(maxAge)}h`}
            </text>

            {growth.medianCurve.length >= 2 ? (
              <polyline
                fill="none"
                stroke="var(--sketch-ink-muted)"
                strokeWidth="1.75"
                strokeDasharray="5 4"
                points={medianPolyline}
                data-testid="review-growth-median-line"
              />
            ) : null}

            <polyline
              fill="none"
              stroke={lineColor}
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={ownPolyline}
              data-testid="review-growth-own-line"
            />

            {hoveredPoint ? (
              <line
                x1={toX(hoveredPoint.ageHours)}
                y1={padT}
                x2={toX(hoveredPoint.ageHours)}
                y2={padT + innerH}
                stroke={lineColor}
                strokeOpacity="0.4"
                strokeDasharray="3 3"
                strokeWidth="1.2"
              />
            ) : null}

            {growth.points.map((pt, idx) => {
              const cx = toX(pt.ageHours);
              const cy = toY(pt.value);
              const isHovered = hoverIndex === idx;
              const isTerminal = hoverIndex === null && idx === growth.points.length - 1;
              return (
                <g
                  key={`${pt.ageHours}-${idx}`}
                  tabIndex={0}
                  role="button"
                  aria-label={`${Math.round(pt.ageHours)} 小时，${growth.basis} ${formatCompactNumber(pt.value)}`}
                  onMouseEnter={() => setHoverIndex(idx)}
                  onMouseLeave={() => setHoverIndex(null)}
                  onFocus={() => setHoverIndex(idx)}
                  onBlur={() => setHoverIndex(null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setHoverIndex((cur) => (cur === idx ? null : idx));
                    }
                  }}
                  style={{ cursor: 'pointer', outline: 'none' }}
                >
                  <circle cx={cx} cy={cy} r="18" fill="transparent" />
                  {isHovered || isTerminal ? (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isHovered ? 4.5 : 3.5}
                      fill={lineColor}
                      stroke="var(--sketch-paper)"
                      strokeWidth="2"
                    />
                  ) : null}
                </g>
              );
            })}
          </svg>
        ) : null}
      </div>
    </SketchCard>
  );
}

import { useId, useMemo, useState } from 'react';
import type { AccountSnapshotDto } from '../../api';
import { formatMonthDay } from '../../domain/followerTrends';
import {
  SketchCard,
  TabularNumber,
  formatCompactNumber,
  formatIntegerZh,
  getPlatformChartColor,
} from '../sketchbook';

export interface AccountFollowerChartProps {
  platform: string;
  snapshots: AccountSnapshotDto[];
}

export function AccountFollowerChart({
  platform,
  snapshots,
}: AccountFollowerChartProps) {
  const gradId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const ordered = useMemo(() => {
    const map = new Map<string, AccountSnapshotDto>();
    for (const snap of snapshots) {
      if (snap.status !== 'active') continue;
      const existing = map.get(snap.date);
      if (
        !existing ||
        snap.capturedAt > existing.capturedAt ||
        (snap.capturedAt === existing.capturedAt && snap.id > existing.id)
      ) {
        map.set(snap.date, snap);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [snapshots]);

  if (ordered.length === 0) {
    return (
      <SketchCard variant="raised" data-testid="account-chart-empty">
        <h3 style={{ margin: '0 0 6px', fontSize: '14px', fontWeight: 600 }}>粉丝趋势</h3>
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
          暂无生效快照，绑定后刷新或手工录入即可生成趋势。
        </p>
      </SketchCard>
    );
  }

  if (ordered.length === 1) {
    const only = ordered[0];
    return (
      <SketchCard variant="raised" data-testid="account-chart-single">
        <h3 style={{ margin: '0 0 6px', fontSize: '14px', fontWeight: 600 }}>粉丝趋势</h3>
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
          当前仅有 1 天记录（{only.date}：
          <strong style={{ color: 'var(--sketch-ink)' }}>
            <TabularNumber value={only.followers} format="integer" />
          </strong>{' '}
          粉），再录入 1 个日期即可连成趋势折线。
        </p>
      </SketchCard>
    );
  }

  const w = 640;
  const h = 136;
  const left = 48;
  const right = 16;
  const top = 12;
  const bottom = 108;

  const vals = ordered.map((s) => s.followers);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const spread = Math.max(10, maxVal - minVal);
  const pad = Math.max(2, Math.floor(spread / 8));
  const yMin = Math.max(0, minVal - pad);
  const yMax = maxVal + pad;

  const xFor = (idx: number) =>
    left + (idx / Math.max(1, ordered.length - 1)) * (w - left - right);
  const yFor = (val: number) =>
    bottom - ((val - yMin) / Math.max(1, yMax - yMin)) * (bottom - top);

  const points = ordered.map((s, idx) => ({
    snap: s,
    x: xFor(idx),
    y: yFor(s.followers),
    deltaFromPrev: idx > 0 ? s.followers - ordered[idx - 1].followers : null,
  }));

  const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')} L ${points[points.length - 1].x.toFixed(1)} ${bottom} L ${points[0].x.toFixed(1)} ${bottom} Z`;
  const color = getPlatformChartColor(platform);
  const midIdx = Math.floor((ordered.length - 1) / 2);
  const hovered = hoveredIdx !== null ? points[hoveredIdx] ?? null : null;

  return (
    <SketchCard variant="raised" data-testid="account-chart-line">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          marginBottom: '8px',
        }}
      >
        <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>
          粉丝趋势（{ordered.length} 天记录）
        </h3>
        {hovered ? (
          <span style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }} className="tabular-nums">
            {hovered.snap.date} ·{' '}
            <strong style={{ color: 'var(--sketch-ink)' }}>
              {formatIntegerZh(hovered.snap.followers)}
            </strong>{' '}
            粉
            {hovered.deltaFromPrev !== null
              ? ` (${hovered.deltaFromPrev >= 0 ? `+${hovered.deltaFromPrev}` : hovered.deltaFromPrev})`
              : ''}
          </span>
        ) : null}
      </div>

      <svg
        viewBox={`0 0 ${w} ${h}`}
        style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
        role="img"
        aria-label={`${platform} 单账号粉丝趋势折线图`}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.18" />
            <stop offset="100%" stopColor={color} stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[yMin, Math.round((yMin + yMax) / 2), yMax].map((tick) => {
          const y = yFor(tick);
          return (
            <g key={tick}>
              <line
                x1={left}
                y1={y}
                x2={w - right}
                y2={y}
                stroke="var(--sketch-ink-faint)"
                strokeDasharray="3 3"
              />
              <text
                x={left - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="var(--sketch-ink-muted)"
                className="tabular-nums"
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

        <path d={areaPath} fill={`url(#${gradId})`} />
        <polyline
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polyline}
        />

        {hovered ? (
          <line
            x1={hovered.x}
            y1={top}
            x2={hovered.x}
            y2={bottom}
            stroke={color}
            strokeOpacity="0.4"
            strokeDasharray="3 3"
            strokeWidth="1.2"
          />
        ) : null}

        {points.map((pt, idx) => {
          const isHovered = hoveredIdx === idx;
          const isTerminal = hoveredIdx === null && idx === points.length - 1;
          return (
            <g
              key={pt.snap.id}
              tabIndex={0}
              role="button"
              aria-label={`${pt.snap.date} 粉丝 ${pt.snap.followers}`}
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx(null)}
              style={{ cursor: 'pointer', outline: 'none' }}
            >
              <circle cx={pt.x} cy={pt.y} r="25" fill="transparent" />
              {isHovered || isTerminal ? (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isHovered ? 4.5 : 3.5}
                  fill={color}
                  stroke="var(--sketch-card-paper)"
                  strokeWidth="2"
                />
              ) : null}
            </g>
          );
        })}

        <text x={left} y={h - 6} fontSize="10" fill="var(--sketch-ink-muted)">
          {formatMonthDay(ordered[0].date)}
        </text>
        {ordered.length >= 3 ? (
          <text
            x={points[midIdx].x}
            y={h - 6}
            fontSize="10"
            textAnchor="middle"
            fill="var(--sketch-ink-muted)"
          >
            {formatMonthDay(ordered[midIdx].date)}
          </text>
        ) : null}
        <text
          x={w - right}
          y={h - 6}
          fontSize="10"
          textAnchor="end"
          fill="var(--sketch-ink-muted)"
        >
          {formatMonthDay(ordered[ordered.length - 1].date)}
        </text>
      </svg>
    </SketchCard>
  );
}

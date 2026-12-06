export interface TraySparklineProps {
  points: Array<number | null>;
  color: string;
  width?: number;
  height?: number;
}

/**
 * Relative-baseline damped Y projection (P0-06): prevents tiny fluctuations (e.g. +20 on 5,000)
 * from being stretched to the same full-height 45° slope as major surges (e.g. +4,198),
 * while remaining strictly bounded in `[top, bottom]` and strictly monotonic in `val`.
 */
export function computeSparklineY(
  val: number,
  minVal: number,
  maxVal: number,
  top: number,
  bottom: number,
): number {
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) return 0;
  const midY = (top + bottom) / 2;
  if (!Number.isFinite(val) || !Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return midY;
  }
  const spread = maxVal - minVal;
  if (!(spread > 0) || !Number.isFinite(spread)) return midY;
  const magnitude = Math.max(Math.abs(minVal), Math.abs(maxVal));
  const effectiveSpread = Math.max(spread, magnitude * 0.03, 50);
  const midVal = minVal + spread / 2;
  const y = midY - ((val - midVal) / effectiveSpread) * (bottom - top);
  return Math.max(top, Math.min(bottom, y));
}

export function TraySparkline({
  points,
  color,
  width = 72,
  height = 20,
}: TraySparklineProps) {
  const left = 3;
  const right = width - 4;
  const top = 3.5;
  const bottom = height - 3.5;
  const midY = (top + bottom) / 2;

  const present = points.filter(
    (v): v is number => v !== null && Number.isFinite(v),
  );

  if (present.length < 2) {
    let singlePoint: { x: number; y: number } | null = null;
    if (present.length === 1 && points.length > 0) {
      const idx = points.findIndex((v) => v !== null && Number.isFinite(v));
      if (idx !== -1) {
        const denom = Math.max(1, points.length - 1);
        const x =
          points.length === 1
            ? (left + right) / 2
            : left + (idx / denom) * (right - left);
        singlePoint = { x, y: midY };
      }
    }

    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
        data-testid="tray-sparkline-svg"
        style={{ display: 'block', flexShrink: 0 }}
      >
        <line
          x1={left}
          y1={midY}
          x2={right}
          y2={midY}
          stroke="var(--sketch-ink-faint)"
          strokeWidth="1"
          strokeDasharray="2.5 2.5"
        />
        {singlePoint ? (
          <circle
            cx={singlePoint.x.toFixed(2)}
            cy={singlePoint.y.toFixed(2)}
            r="2.2"
            fill="var(--sketch-paper)"
            stroke={color}
            strokeWidth="1.4"
          />
        ) : null}
      </svg>
    );
  }

  const minVal = Math.min(...present);
  const maxVal = Math.max(...present);
  const denom = Math.max(1, points.length - 1);

  type Coord = { x: number; y: number };
  const segments: Coord[][] = [];
  let currentSegment: Coord[] = [];
  let lastValidPoint: Coord | null = null;

  points.forEach((val, idx) => {
    if (val === null || !Number.isFinite(val)) {
      if (currentSegment.length > 0) {
        segments.push(currentSegment);
        currentSegment = [];
      }
      return;
    }
    const x =
      points.length === 1
        ? (left + right) / 2
        : left + (idx / denom) * (right - left);
    const y = computeSparklineY(val, minVal, maxVal, top, bottom);
    const coord = { x, y };
    currentSegment.push(coord);
    lastValidPoint = coord;
  });

  if (currentSegment.length > 0) {
    segments.push(currentSegment);
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      data-testid="tray-sparkline-svg"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {/* Subtle dashed trend bridges across unrecorded days so intermittent snapshots never look like broken scatter dots */}
      {segments.length >= 2
        ? segments.slice(0, -1).map((seg, idx) => {
            const fromPt = seg[seg.length - 1];
            const toPt = segments[idx + 1][0];
            return (
              <line
                key={`bridge-${idx}`}
                x1={fromPt.x.toFixed(2)}
                y1={fromPt.y.toFixed(2)}
                x2={toPt.x.toFixed(2)}
                y2={toPt.y.toFixed(2)}
                stroke={color}
                strokeOpacity={0.45}
                strokeWidth="1.25"
                strokeDasharray="1.8 2"
                strokeLinecap="round"
              />
            );
          })
        : null}

      {segments.map((seg, idx) => {
        if (seg.length === 1) {
          const pt = seg[0];
          const isLastOverall =
            lastValidPoint !== null &&
            pt.x === lastValidPoint.x &&
            pt.y === lastValidPoint.y;
          if (isLastOverall) {
            return null;
          }
          return (
            <circle
              key={`dot-${idx}`}
              cx={pt.x.toFixed(2)}
              cy={pt.y.toFixed(2)}
              r="1.3"
              fill={color}
              fillOpacity={0.92}
            />
          );
        }
        const d = seg
          .map(
            (pt, i) =>
              `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`,
          )
          .join(' ');
        return (
          <path
            key={`seg-${idx}`}
            d={d}
            fill="none"
            stroke={color}
            strokeOpacity={0.92}
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      })}
      {lastValidPoint !== null ? (
        <circle
          cx={(lastValidPoint as Coord).x.toFixed(2)}
          cy={(lastValidPoint as Coord).y.toFixed(2)}
          r="2.2"
          fill="var(--sketch-paper)"
          stroke={color}
          strokeWidth="1.4"
        />
      ) : null}
    </svg>
  );
}

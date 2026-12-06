import { useId } from 'react';
import { SketchButton } from './SketchButton';

export type LineArtKind = 'review' | 'works' | 'day' | 'fetching' | 'allDone';

export interface LineArtAction {
  label: string;
  onClick: () => void;
  prominent?: boolean;
  testId?: string;
}

export interface LineArtEmptyStateProps {
  art: LineArtKind;
  title: string;
  subtitle: string;
  tint?: string;
  width?: number;
  height?: number;
  action?: LineArtAction;
  secondaryAction?: LineArtAction;
  className?: string;
}

const COLOR_INK = 'color-mix(in srgb, var(--sketch-ink) 85%, transparent)';
const COLOR_FAINT = 'var(--sketch-ink-border)';
const COLOR_TINT = 'var(--sketch-ink)';

function renderArtSvg(art: LineArtKind, seedColor: string, clipId: string) {
  switch (art) {
    case 'review':
      return (
        <>
          <rect
            x="22"
            y="14"
            width="78"
            height="56"
            rx="9"
            stroke={COLOR_INK}
            strokeWidth="2"
          />
          <polygon
            points="55,34 55,50 68,42"
            stroke={COLOR_FAINT}
            strokeWidth="2"
          />
          <polyline
            points="30,60 46,53 58,57 80,38"
            stroke={COLOR_TINT}
            strokeWidth="2.4"
          />
          <circle cx="80" cy="38" r="3.4" fill={seedColor} stroke="none" data-seed-dot="true" />
          <polyline
            points="22,82 34,79 46,84 58,80 70,83"
            stroke={COLOR_FAINT}
            strokeWidth="2"
          />
          <g className="sketch-art-pencil">
            <polyline
              points="92,80 96,70 118,48 124,54 102,76 92,80"
              stroke={COLOR_INK}
              strokeWidth="2"
            />
            <line x1="96" y1="70" x2="102" y2="76" stroke={COLOR_INK} strokeWidth="2" />
            <line x1="113" y1="53" x2="119" y2="59" stroke={COLOR_TINT} strokeWidth="2" />
          </g>
        </>
      );

    case 'works':
      return (
        <>
          <g transform="rotate(9.17 58 74)">
            <rect
              x="36"
              y="22"
              width="44"
              height="52"
              rx="7"
              stroke={COLOR_FAINT}
              strokeWidth="2"
            />
          </g>
          <g transform="rotate(-5.73 74 70)">
            <rect
              x="52"
              y="18"
              width="44"
              height="52"
              rx="7"
              stroke={COLOR_FAINT}
              strokeWidth="2"
            />
          </g>
          <g className="sketch-art-bob">
            <rect
              x="46"
              y="20"
              width="48"
              height="58"
              rx="8"
              fill="var(--sketch-card-paper)"
              stroke={COLOR_INK}
              strokeWidth="2"
            />
            <polygon
              points="64,40 64,58 79,49"
              stroke={COLOR_TINT}
              strokeWidth="2.4"
            />
            <line x1="54" y1="70" x2="74" y2="70" stroke={COLOR_FAINT} strokeWidth="2" />
            <circle cx="86" cy="28" r="3.2" fill={seedColor} stroke="none" data-seed-dot="true" />
          </g>
        </>
      );

    case 'day':
      return (
        <>
          <rect
            x="34"
            y="22"
            width="72"
            height="64"
            rx="9"
            stroke={COLOR_INK}
            strokeWidth="2"
          />
          <line x1="34" y1="38" x2="106" y2="38" stroke={COLOR_FAINT} strokeWidth="2" />
          <line x1="52" y1="16" x2="52" y2="30" stroke={COLOR_INK} strokeWidth="2" />
          <line x1="88" y1="16" x2="88" y2="30" stroke={COLOR_INK} strokeWidth="2" />
          <line x1="52" y1="74" x2="88" y2="74" stroke={COLOR_FAINT} strokeWidth="2" />
          <g className="sketch-art-sprout">
            <path d="M70,74 C66,66 73,58 70,50" stroke={COLOR_TINT} strokeWidth="2.4" />
            <path
              d="M70,58 Q60,62 56,52 Q64,48 70,58"
              stroke={COLOR_TINT}
              strokeWidth="2"
            />
            <path
              d="M70,52 Q80,56 84,46 Q76,42 70,52"
              stroke={COLOR_TINT}
              strokeWidth="2"
            />
          </g>
          <circle cx="70" cy="74" r="3" fill={seedColor} stroke="none" data-seed-dot="true" />
        </>
      );

    case 'fetching':
      return (
        <>
          <defs>
            <clipPath id={clipId}>
              <rect x="14" y="34" width="112" height="32" />
            </clipPath>
          </defs>
          <line x1="14" y1="34" x2="126" y2="34" stroke={COLOR_INK} strokeWidth="2" />
          <line x1="14" y1="66" x2="126" y2="66" stroke={COLOR_INK} strokeWidth="2" />
          <g clipPath={`url(#${clipId})`}>
            <g className="sketch-art-filmstrip">
              {[0, 1, 2, 3, 4, 5].map((idx) => {
                const x = 14 + idx * 28;
                const frameColor = idx === 2 ? COLOR_TINT : COLOR_FAINT;
                return (
                  <g key={idx}>
                    <rect
                      x={x + 6}
                      y="43"
                      width="16"
                      height="14"
                      rx="3"
                      stroke={frameColor}
                      strokeWidth="2"
                    />
                    <circle cx={x + 4} cy="38" r="1.4" fill={COLOR_FAINT} stroke="none" />
                    <circle cx={x + 18} cy="38" r="1.4" fill={COLOR_FAINT} stroke="none" />
                    <circle cx={x + 4} cy="62" r="1.4" fill={COLOR_FAINT} stroke="none" />
                    <circle cx={x + 18} cy="62" r="1.4" fill={COLOR_FAINT} stroke="none" />
                  </g>
                );
              })}
            </g>
          </g>
          <circle cx="116" cy="24" r="3.2" fill={seedColor} stroke="none" data-seed-dot="true" />
          <line x1="108" y1="18" x2="104" y2="14" stroke={COLOR_TINT} strokeWidth="2" />
          <line x1="124" y1="18" x2="128" y2="14" stroke={COLOR_TINT} strokeWidth="2" />
        </>
      );

    case 'allDone':
      return (
        <>
          <circle cx="70" cy="50" r="28" stroke={COLOR_TINT} strokeWidth="2.4" />
          <polyline points="57,50 66,59 84,40" stroke={COLOR_TINT} strokeWidth="3" />
          <line
            x1="95.46"
            y1="75.46"
            x2="101.11"
            y2="81.11"
            stroke={COLOR_INK}
            strokeWidth="2"
          />
          <line
            x1="44.54"
            y1="75.46"
            x2="38.89"
            y2="81.11"
            stroke={COLOR_FAINT}
            strokeWidth="2"
          />
          <line
            x1="44.54"
            y1="24.54"
            x2="38.89"
            y2="18.89"
            stroke={COLOR_INK}
            strokeWidth="2"
          />
          <line
            x1="95.46"
            y1="24.54"
            x2="101.11"
            y2="18.89"
            stroke={COLOR_FAINT}
            strokeWidth="2"
          />
          <circle
            className="sketch-art-pulse-dot"
            cx="104"
            cy="24"
            r="3.2"
            fill={seedColor}
            stroke="none"
            data-seed-dot="true"
          />
          <circle cx="36" cy="76" r="2.4" fill={COLOR_TINT} stroke="none" />
        </>
      );
  }
}

export function LineArtEmptyState({
  art,
  title,
  subtitle,
  tint = 'var(--sketch-seed-vermilion)',
  width = 140,
  height = 100,
  action,
  secondaryAction,
  className,
}: LineArtEmptyStateProps) {
  const clipId = useId();
  return (
    <div
      className={className ? `sketch-empty-state ${className}` : 'sketch-empty-state'}
      data-art={art}
      data-empty-art={art}
      aria-label={title}
    >
      <svg
        width={width}
        height={height}
        viewBox="0 0 140 100"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {renderArtSvg(art, tint, clipId)}
      </svg>
      <h2 className="sketch-empty-title">{title}</h2>
      <p className="sketch-empty-subtitle">{subtitle}</p>
      {action || secondaryAction ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '8px' }}>
          {action ? (
            <SketchButton
              variant={action.prominent ? 'primaryInk' : 'quiet'}
              onClick={action.onClick}
              data-testid={action.testId}
            >
              {action.label}
            </SketchButton>
          ) : null}
          {secondaryAction ? (
            <SketchButton
              variant={secondaryAction.prominent ? 'primaryInk' : 'quiet'}
              onClick={secondaryAction.onClick}
              data-testid={secondaryAction.testId}
            >
              {secondaryAction.label}
            </SketchButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

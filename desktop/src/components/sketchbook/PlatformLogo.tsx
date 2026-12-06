import { useId } from 'react';
import type { CanonicalPlatformName } from '../../api';

export type SupportedPlatform = CanonicalPlatformName;

export const ALL_SUPPORTED_PLATFORMS: readonly SupportedPlatform[] = [
  'B站',
  '小红书',
  '抖音',
  '视频号',
  'YouTube',
  'X',
  'Instagram',
  'TikTok',
] as const;

export const API_SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set([
  'B站',
  '小红书',
  '抖音',
  '视频号',
  'YouTube',
  'TikTok',
]);

export const NO_PUBLIC_VIEWS_PLATFORMS: ReadonlySet<string> = new Set([
  '抖音',
  '小红书',
  '视频号',
]);

export const PLATFORM_CHART_COLORS: Record<SupportedPlatform, string> = {
  B站: '#00AEEC',
  小红书: '#FF2442',
  抖音: '#161823',
  视频号: '#FA9D3B',
  YouTube: '#FF0000',
  X: '#5856D6',
  Instagram: '#AF52DE',
  TikTok: '#00B8C4',
};

export const PLATFORM_CSS_COLOR_VARS: Record<SupportedPlatform, string> = {
  B站: 'var(--sketch-platform-bilibili)',
  小红书: 'var(--sketch-platform-xhs)',
  抖音: 'var(--sketch-platform-douyin)',
  视频号: 'var(--sketch-platform-wechat)',
  YouTube: 'var(--sketch-platform-youtube)',
  X: 'var(--sketch-platform-x)',
  Instagram: 'var(--sketch-platform-instagram)',
  TikTok: 'var(--sketch-platform-tiktok)',
};

export function getPlatformChartColor(platform: string | null | undefined): string {
  const normalized = normalizePlatformName(platform);
  if (normalized in PLATFORM_CSS_COLOR_VARS) {
    return PLATFORM_CSS_COLOR_VARS[normalized as SupportedPlatform];
  }
  return 'var(--sketch-ink-muted)';
}

export function normalizePlatformName(platform: string | null | undefined): string {
  const raw = (platform ?? '').trim();
  if (!raw) return '未知';
  const lower = raw.toLowerCase();
  if (lower === 'bilibili' || lower === 'b站' || lower === 'b') return 'B站';
  if (lower === 'xiaohongshu' || lower === 'xhs' || lower === '小红书') return '小红书';
  if (lower === 'douyin' || lower === '抖音') return '抖音';
  if (
    lower === 'shipinhao' ||
    lower === 'wechatchannels' ||
    lower === 'wechat_channels' ||
    lower === 'channels' ||
    lower === '视频号'
  ) {
    return '视频号';
  }
  if (lower === 'youtube' || lower === 'yt') return 'YouTube';
  if (lower === 'x' || lower === 'twitter') return 'X';
  if (lower === 'instagram' || lower === 'ig') return 'Instagram';
  if (lower === 'tiktok') return 'TikTok';
  return raw;
}

export interface PlatformLogoProps {
  platform: string | null | undefined;
  size?: number;
  className?: string;
}

function renderMusicTriplet(strokeWidth: number, offsetX = 0, offsetY = 0) {
  const layers: Array<{ dx: number; color: string }> = [
    { dx: -3, color: '#25F4EE' },
    { dx: 3, color: '#FE2C55' },
    { dx: 0, color: '#FFFFFF' },
  ];
  return layers.map(({ dx, color }) => {
    const x = offsetX + dx;
    const y = offsetY + dx;
    return (
      <g
        key={color}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      >
        <line x1={56 + x} y1={19 + y} x2={56 + x} y2={62 + y} />
        <path
          d={`M ${56 + x},${19 + y} C ${60 + x},${31 + y} ${68 + x},${37 + y} ${76 + x},${38 + y}`}
        />
        <circle cx={44 + x} cy={63 + y} r="12" />
      </g>
    );
  });
}

export function PlatformLogo({ platform, size = 16, className }: PlatformLogoProps) {
  const gradId = useId();
  const normalized = normalizePlatformName(platform);
  const strokeOpacity = size >= 18 ? 1.5 : 1;

  const renderTileFrame = (fill: string, stroke = 'rgba(20,20,20,0.28)') => (
    <>
      <rect x="0" y="0" width="100" height="100" rx="24" fill={fill} />
      <rect
        x="0.5"
        y="0.5"
        width="99"
        height="99"
        rx="23.5"
        fill="none"
        stroke={stroke}
        strokeWidth={strokeOpacity}
      />
    </>
  );

  const renderContent = () => {
    switch (normalized) {
      case 'B站':
        return (
          <>
            {renderTileFrame('#00AEEC')}
            <g stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" fill="none">
              <rect x="17" y="34" width="66" height="46" rx="11" strokeWidth="8" />
              <line x1="38" y1="33" x2="28" y2="20" strokeWidth="8" />
              <line x1="62" y1="33" x2="72" y2="20" strokeWidth="8" />
              <line x1="33" y1="52" x2="43" y2="56" strokeWidth="7.5" />
              <line x1="67" y1="52" x2="57" y2="56" strokeWidth="7.5" />
            </g>
          </>
        );

      case '小红书':
        return (
          <>
            {renderTileFrame('#FF2442')}
            <text
              x="50"
              y="52"
              fill="#FFFFFF"
              fontSize="27"
              fontWeight="800"
              letterSpacing="-1"
              textAnchor="middle"
              dominantBaseline="central"
            >
              小红书
            </text>
          </>
        );

      case '抖音':
        return (
          <>
            {renderTileFrame('#161823', 'rgba(255,255,255,0.28)')}
            {renderMusicTriplet(10)}
          </>
        );

      case '视频号':
        return (
          <>
            {renderTileFrame('#FA9D3B')}
            <path
              d="M 50,54 C 40,30 17,28 17,48 C 17,70 42,70 50,54 C 58,38 83,28 83,48 C 83,70 60,72 50,54"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="8.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        );

      case 'YouTube':
        return (
          <>
            {renderTileFrame('#FF0000')}
            <polygon points="40,31 71,50 40,69" fill="#FFFFFF" />
          </>
        );

      case 'X':
        return (
          <>
            {renderTileFrame('#000000', 'rgba(255,255,255,0.28)')}
            <line x1="73" y1="24" x2="27" y2="76" stroke="#FFFFFF" strokeWidth="6" strokeLinecap="butt" />
            <line x1="29" y1="24" x2="71" y2="76" stroke="#FFFFFF" strokeWidth="14" strokeLinecap="butt" />
          </>
        );

      case 'Instagram':
        return (
          <>
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#FEDA75" />
                <stop offset="25%" stopColor="#FA7E1E" />
                <stop offset="50%" stopColor="#D62976" />
                <stop offset="75%" stopColor="#962FBF" />
                <stop offset="100%" stopColor="#4F5BD5" />
              </linearGradient>
            </defs>
            {renderTileFrame(`url(#${gradId})`)}
            <g stroke="#FFFFFF" strokeWidth="7" fill="none">
              <rect x="22" y="22" width="56" height="56" rx="16" />
              <circle cx="50" cy="50" r="13" />
            </g>
            <circle cx="65.5" cy="34.5" r="4" fill="#FFFFFF" />
          </>
        );

      case 'TikTok':
        return (
          <>
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0D1B1E" />
                <stop offset="100%" stopColor="#161823" />
              </linearGradient>
            </defs>
            <rect x="0" y="0" width="100" height="100" rx="24" fill={`url(#${gradId})`} />
            <rect
              x={size >= 18 ? 2 : 1}
              y={size >= 18 ? 2 : 1}
              width={size >= 18 ? 96 : 98}
              height={size >= 18 ? 96 : 98}
              rx={size >= 18 ? 22 : 23}
              fill="none"
              stroke="rgba(37, 244, 238, 0.92)"
              strokeWidth={size >= 18 ? 4 : 2}
            />
            {size >= 18 ? (
              <>
                {renderMusicTriplet(9.5, -5, 4)}
                <rect x="58" y="8" width="34" height="22" rx="7" fill="#25F4EE" />
                <text
                  x="75"
                  y="19"
                  fill="#0D1B1E"
                  fontSize="13.5"
                  fontWeight="800"
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  TK
                </text>
              </>
            ) : (
              <>
                {renderMusicTriplet(9.5, -2, 2)}
                <circle cx="79" cy="21" r="13" fill="#25F4EE" stroke="#0D1B1E" strokeWidth="5" />
              </>
            )}
          </>
        );

      default:
        return (
          <>
            {renderTileFrame('#8E8E93')}
            <text
              x="50"
              y="52"
              fill="#FFFFFF"
              fontSize="44"
              fontWeight="700"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {normalized.slice(0, 1).toUpperCase()}
            </text>
          </>
        );
    }
  };

  return (
    <svg
      role="img"
      aria-label={normalized}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={className}
      data-platform={normalized}
      style={{ display: 'inline-block', flexShrink: 0 }}
    >
      <title>{normalized}</title>
      {renderContent()}
    </svg>
  );
}

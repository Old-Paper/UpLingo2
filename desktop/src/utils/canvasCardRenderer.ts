import { exportPngToDownloads, isDemoBridgeActive, isTauriRuntime } from '../api';
import {
  PLATFORM_CHART_COLORS,
  normalizePlatformName,
  type SupportedPlatform,
} from '../components/sketchbook/PlatformLogo';

export interface SampledCardTheme {
  isDark: boolean;
  paper: string;
  cardPaper: string;
  subtlePaper: string;
  ink: string;
  inkMuted: string;
  inkBorder: string;
  inkFaint: string;
  brandBlue: string;
  deltaUp: string;
  deltaDown: string;
  positiveGreen: string;
  warningAmber: string;
  negativeRed: string;
  fontSans: string;
  fontMono: string;
}

const DEFAULT_FONT_SANS =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';
const DEFAULT_FONT_MONO =
  'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function readCssToken(
  styles: CSSStyleDeclaration | null,
  varName: string,
  fallback: string,
  depth = 0,
): string {
  const val = styles?.getPropertyValue(varName)?.trim();
  if (!val) return fallback;
  const varMatch = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*(.+))?\)$/.exec(val);
  if (varMatch && depth < 4) {
    const innerFallback = varMatch[2]?.trim() || fallback;
    return readCssToken(styles, varMatch[1], innerFallback, depth + 1);
  }
  return val;
}

export function detectDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  const explicit = document.documentElement.getAttribute('data-theme');
  if (explicit === 'dark') return true;
  if (explicit === 'light') return false;
  if (document.documentElement.getAttribute('data-system-theme') === 'dark') {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return true;
  }
  return false;
}

/**
 * Samples live CSS custom properties from :root so exported Canvas PNGs
 * always match active light/dark theme and user trendColorScheme preferences.
 */
export function sampleThemeTokens(): SampledCardTheme {
  const isDark = detectDarkTheme();
  const styles =
    typeof window !== 'undefined' && typeof document !== 'undefined'
      ? window.getComputedStyle(document.documentElement)
      : null;
  const isGreenUp =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-delta-scheme') === 'green-up';
  const redFallback = isDark ? '#FF695C' : '#D93829';
  const greenFallback = isDark ? '#32D583' : '#16794B';

  return {
    isDark,
    paper: readCssToken(styles, '--sketch-paper', isDark ? '#141418' : '#FAF9F6'),
    cardPaper: readCssToken(
      styles,
      '--sketch-card-paper',
      isDark ? '#1D1D24' : '#FFFFFF',
    ),
    subtlePaper: readCssToken(
      styles,
      '--sketch-subtle-paper',
      isDark ? '#25252E' : '#F3F2EE',
    ),
    ink: readCssToken(styles, '--sketch-ink', isDark ? '#F3F3F6' : '#18181C'),
    inkMuted: readCssToken(
      styles,
      '--sketch-ink-muted',
      isDark ? '#9A9AA6' : '#686873',
    ),
    inkBorder: readCssToken(
      styles,
      '--sketch-ink-border',
      isDark ? 'rgba(255,255,255,0.10)' : 'rgba(24,24,28,0.10)',
    ),
    inkFaint: readCssToken(
      styles,
      '--sketch-ink-faint',
      isDark ? 'rgba(255,255,255,0.07)' : 'rgba(24,24,28,0.07)',
    ),
    brandBlue: readCssToken(
      styles,
      '--sketch-brand-blue',
      isDark ? '#4DB8FF' : '#298FFA',
    ),
    deltaUp: readCssToken(
      styles,
      '--sketch-delta-up',
      isGreenUp ? greenFallback : redFallback,
    ),
    deltaDown: readCssToken(
      styles,
      '--sketch-delta-down',
      isGreenUp ? redFallback : greenFallback,
    ),
    positiveGreen: readCssToken(styles, '--sketch-positive-green', greenFallback),
    warningAmber: readCssToken(
      styles,
      '--sketch-warning-amber',
      isDark ? '#FFB340' : '#C87800',
    ),
    negativeRed: readCssToken(styles, '--sketch-negative-red', redFallback),
    fontSans: readCssToken(styles, '--font-sans', DEFAULT_FONT_SANS),
    fontMono: readCssToken(styles, '--font-mono', DEFAULT_FONT_MONO),
  };
}

export function resolvePlatformHexColor(
  platform: string | null | undefined,
  isDark = false,
): string {
  const normalized = normalizePlatformName(platform);
  if (normalized === '抖音') {
    return isDark ? '#E5E7EB' : '#161823';
  }
  if (normalized in PLATFORM_CHART_COLORS) {
    return PLATFORM_CHART_COLORS[normalized as SupportedPlatform];
  }
  return isDark ? '#9A9AA6' : '#686873';
}

const NO_LINE_START_PUNCT = new Set([
  '，',
  '。',
  '！',
  '？',
  '；',
  '：',
  '、',
  '」',
  '』',
  '）',
  '》',
  '】',
  '”',
  '’',
  '…',
  ',',
  '.',
  '!',
  '?',
  ';',
  ':',
  ')',
  ']',
  '}',
  '%',
]);

function tokenizeForWrap(text: string): string[] {
  const tokens: string[] = [];
  let asciiBuf = '';
  const flushAscii = () => {
    if (asciiBuf) {
      tokens.push(asciiBuf);
      asciiBuf = '';
    }
  };
  for (const ch of Array.from(text)) {
    if (/[A-Za-z0-9._/@#+-]/.test(ch)) {
      asciiBuf += ch;
    } else {
      flushAscii();
      tokens.push(ch);
    }
  }
  flushAscii();
  return tokens;
}

/**
 * CJK-aware line wrapper with kinsoku protection (forbids closing punctuation
 * at the start of a wrapped line) and graceful ellipsis truncation.
 */
export function wrapCjkText(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
  rawText: string,
  maxWidth: number,
  maxLines = 4,
): string[] {
  const cleanParagraphs = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean);

  if (cleanParagraphs.length === 0 || maxLines <= 0) return [];
  const safeMaxWidth = Math.max(24, maxWidth);
  const lines: string[] = [];
  let truncated = false;

  const measure = (s: string) => {
    try {
      const m = ctx.measureText(s);
      return Number.isFinite(m?.width) ? m.width : s.length * 12;
    } catch {
      return s.length * 12;
    }
  };

  for (let pIdx = 0; pIdx < cleanParagraphs.length; pIdx++) {
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    const tokens = tokenizeForWrap(cleanParagraphs[pIdx]);
    let current = '';

    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const tok = tokens[tIdx];
      const nextCandidate = current ? `${current}${tok}` : tok.trimStart();
      if (!current && !nextCandidate) continue;

      if (measure(nextCandidate) <= safeMaxWidth) {
        current = nextCandidate;
        continue;
      }

      // Kinsoku: never start next line with forbidden closing punctuation; pull it onto current or borrow last char
      if (NO_LINE_START_PUNCT.has(tok) && current) {
        current += tok;
        continue;
      }

      if (current) {
        lines.push(current.trimEnd());
        current = '';
        if (lines.length >= maxLines) {
          truncated = true;
          break;
        }
      }

      // If single token itself exceeds maxWidth (e.g. long URL/English word), split by code point
      if (measure(tok) > safeMaxWidth) {
        const chars = Array.from(tok);
        let chunk = '';
        for (let cIdx = 0; cIdx < chars.length; cIdx++) {
          const cand = chunk + chars[cIdx];
          if (chunk && measure(cand) > safeMaxWidth) {
            lines.push(chunk);
            chunk = chars[cIdx];
            if (lines.length >= maxLines) {
              truncated = true;
              break;
            }
          } else {
            chunk = cand;
          }
        }
        if (truncated) break;
        current = chunk;
      } else {
        current = tok.trimStart();
      }
    }

    if (truncated) break;
    if (current.trim()) {
      lines.push(current.trimEnd());
    }
  }

  if (truncated && lines.length > 0) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && measure(`${last}…`) > safeMaxWidth) {
      last = Array.from(last).slice(0, -1).join('');
    }
    lines[lines.length - 1] = `${last.replace(/[，。、；：…]+$/, '')}…`;
  }

  return lines.slice(0, maxLines);
}

export function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        try {
          const dataUrl = canvas.toDataURL('image/png');
          const b64 = dataUrl.split(',')[1] ?? '';
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: 'image/png' }));
        } catch (err) {
          reject(err instanceof Error ? err : new Error('生成 PNG Blob 失败'));
        }
      }, 'image/png');
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const b64 = dataUrl.split(',')[1] ?? '';
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      resolve(new Blob([arr], { type: 'image/png' }));
    } catch (err) {
      reject(err instanceof Error ? err : new Error('生成 PNG Blob 失败'));
    }
  });
}

export function canvasToPngBase64(canvas: HTMLCanvasElement): string {
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.replace(/^data:image\/png;base64,/, '');
}

export async function copyCanvasPngToClipboard(
  canvas: HTMLCanvasElement,
): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return false;
  }
  const blob = await canvasToPngBlob(canvas);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return true;
}

export interface ExportPngOutcome {
  savedPath: string | null;
  method: 'tauri' | 'browser';
}

export async function exportCanvasPng(
  canvas: HTMLCanvasElement,
  fileName: string,
): Promise<ExportPngOutcome> {
  const safeName = fileName.endsWith('.png') ? fileName : `${fileName}.png`;
  if (isTauriRuntime() && !isDemoBridgeActive()) {
    const base64 = canvasToPngBase64(canvas);
    const savedPath = await exportPngToDownloads(safeName, base64);
    return { savedPath, method: 'tauri' };
  }
  const dataUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = safeName;
  a.click();
  return { savedPath: null, method: 'browser' };
}

export interface MediaKitPlatformRow {
  platform: string;
  followers: number | null;
  periodDelta: number | null;
}

export interface MediaKitWorkItem {
  platform: string;
  title: string;
  metricLabel: string;
}

export interface MediaKitCardData {
  creatorLabel: string;
  scopeTitle: string;
  dateLabel: string;
  totalFollowers: number | null;
  thirtyDayDelta: number | null;
  medianViews: number | null;
  medianEngagementPct: number | null;
  sampleWorkCount: number;
  platforms: MediaKitPlatformRow[];
  topWorks: MediaKitWorkItem[];
}

function formatCompactCanvasNumber(num: number | null): string {
  if (num === null || !Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  if (abs >= 10_000) return `${(num / 10_000).toFixed(1)} 万`;
  return Math.round(num).toLocaleString('zh-CN');
}

export function renderMediaKitCanvas(data: MediaKitCardData): HTMLCanvasElement | null {
  const tokens = sampleThemeTokens();
  const w = 640;
  const h = 480;
  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  ctx.fillStyle = tokens.paper;
  ctx.fillRect(0, 0, w, h);

  drawRoundedRect(ctx, 22, 20, w - 44, h - 40, 14);
  ctx.fillStyle = tokens.cardPaper;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = tokens.inkBorder;
  ctx.stroke();

  // Header
  ctx.fillStyle = tokens.brandBlue;
  ctx.font = `600 11px ${tokens.fontSans}`;
  ctx.fillText('LIVE MEDIA KIT · 本机历史快照核验', 44, 48);

  ctx.fillStyle = tokens.ink;
  ctx.font = `600 18px ${tokens.fontSans}`;
  ctx.fillText(`${data.creatorLabel} · ${data.scopeTitle}`, 44, 74);

  ctx.textAlign = 'right';
  ctx.fillStyle = tokens.inkMuted;
  ctx.font = `500 12px ${tokens.fontMono}`;
  ctx.fillText(data.dateLabel, w - 44, 48);
  ctx.textAlign = 'left';

  // Core KPIs row (4 metrics)
  const kpiTop = 94;
  const cardW = (w - 88 - 24) / 3;
  const kpis = [
    {
      label: '全网矩阵粉丝',
      val: formatCompactCanvasNumber(data.totalFollowers),
      sub:
        data.thirtyDayDelta !== null
          ? `近 30 天 ${data.thirtyDayDelta >= 0 ? '+' : ''}${formatCompactCanvasNumber(data.thirtyDayDelta)}`
          : '跨平台核验口径',
    },
    {
      label: `近 ${Math.max(1, data.sampleWorkCount)} 期中位播放`,
      val: formatCompactCanvasNumber(data.medianViews),
      sub: '同号自然流量稳定水位',
    },
    {
      label: `近 ${Math.max(1, data.sampleWorkCount)} 期中位互动率`,
      val: data.medianEngagementPct !== null ? `${data.medianEngagementPct.toFixed(1)}%` : '—',
      sub: '赞评转藏 / 播放均值基准',
    },
  ];
  kpis.forEach((k, idx) => {
    const x = 44 + idx * (cardW + 12);
    drawRoundedRect(ctx, x, kpiTop, cardW, 74, 10);
    ctx.fillStyle = tokens.subtlePaper;
    ctx.fill();
    ctx.strokeStyle = tokens.inkFaint;
    ctx.stroke();

    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `500 11px ${tokens.fontSans}`;
    ctx.fillText(k.label, x + 12, kpiTop + 20);

    ctx.fillStyle = tokens.ink;
    ctx.font = `600 21px ${tokens.fontMono}`;
    ctx.fillText(k.val, x + 12, kpiTop + 46);

    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `400 10.5px ${tokens.fontSans}`;
    ctx.fillText(k.sub, x + 12, kpiTop + 63);
  });

  // Platform matrix (up to 4)
  const platTop = 184;
  ctx.fillStyle = tokens.inkMuted;
  ctx.font = `600 11px ${tokens.fontSans}`;
  ctx.fillText('核心平台矩阵粉丝', 44, platTop);
  const shownPlats = data.platforms.slice(0, 4);
  if (shownPlats.length > 0) {
    const pW = (w - 88 - (shownPlats.length - 1) * 10) / shownPlats.length;
    shownPlats.forEach((p, idx) => {
      const px = 44 + idx * (pW + 10);
      const py = platTop + 10;
      drawRoundedRect(ctx, px, py, pW, 56, 8);
      ctx.fillStyle = tokens.subtlePaper;
      ctx.fill();
      ctx.strokeStyle = tokens.inkFaint;
      ctx.stroke();

      ctx.fillStyle = resolvePlatformHexColor(p.platform, tokens.isDark);
      ctx.fillRect(px + 10, py + 8, 22, 3);

      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `500 11px ${tokens.fontSans}`;
      ctx.fillText(p.platform, px + 10, py + 26);

      ctx.fillStyle = tokens.ink;
      ctx.font = `600 14px ${tokens.fontMono}`;
      ctx.fillText(formatCompactCanvasNumber(p.followers), px + 10, py + 45);
    });
  }

  // Top 3 representative works
  const worksTop = 272;
  ctx.fillStyle = tokens.inkMuted;
  ctx.font = `600 11px ${tokens.fontSans}`;
  ctx.fillText('TOP 3 代表作实测表现', 44, worksTop);
  const top3 = data.topWorks.slice(0, 3);
  top3.forEach((wk, idx) => {
    const ry = worksTop + 12 + idx * 44;
    drawRoundedRect(ctx, 44, ry, w - 88, 38, 8);
    ctx.fillStyle = tokens.subtlePaper;
    ctx.fill();
    ctx.strokeStyle = tokens.inkFaint;
    ctx.stroke();

    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `600 11px ${tokens.fontSans}`;
    ctx.fillText(`0${idx + 1} · ${wk.platform}`, 56, ry + 23);

    const lines = wrapCjkText(ctx, wk.title, w - 300, 1);
    ctx.fillStyle = tokens.ink;
    ctx.font = `500 12px ${tokens.fontSans}`;
    ctx.fillText(lines[0] ?? wk.title, 134, ry + 23);

    ctx.textAlign = 'right';
    ctx.fillStyle = tokens.brandBlue;
    ctx.font = `600 12px ${tokens.fontMono}`;
    ctx.fillText(wk.metricLabel, w - 56, ry + 23);
    ctx.textAlign = 'left';
  });

  // Footer
  ctx.fillStyle = tokens.inkMuted;
  ctx.font = `500 11px ${tokens.fontSans}`;
  ctx.fillText('数据口径：本机历史快照 & 作品回溯核验 · 积微 Inchwise', 44, h - 34);

  return canvas;
}

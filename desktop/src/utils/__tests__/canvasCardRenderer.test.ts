import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  renderMediaKitCanvas,
  resolvePlatformHexColor,
  sampleThemeTokens,
  wrapCjkText,
} from '../canvasCardRenderer';

describe('canvasCardRenderer', () => {
  it('wraps CJK and mixed ASCII text while enforcing kinsoku (no leading closing punctuation)', () => {
    // Mock measureText: 10px per ASCII char, 16px per CJK/fullwidth char
    const mockCtx = {
      measureText(str: string) {
        let w = 0;
        for (const ch of Array.from(str)) {
          w += ch.charCodeAt(0) > 127 ? 16 : 10;
        }
        return { width: w } as TextMetrics;
      },
    };

    const lines = wrapCjkText(
      mockCtx,
      '今天测试一个超级长的标题，包含英文Benchmark123和标点符号！而且不能让逗号掉到行首。',
      140,
      4,
    );
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.length).toBeLessThanOrEqual(4);
    for (const line of lines) {
      expect(/^[，。！？；：、」』）》】”’,.!?;:]/.test(line)).toBe(false);
    }

    // Truncates with ellipsis when exceeding maxLines
    const shortLines = wrapCjkText(
      mockCtx,
      '第一句很长很长的内容用来测试截断能力，第二句继续超出两行上限的内容。',
      100,
      2,
    );
    expect(shortLines).toHaveLength(2);
    expect(shortLines[1].endsWith('…')).toBe(true);
  });

  it('samples live CSS tokens including trendColorScheme overrides and dark platform colors', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.style.setProperty('--sketch-delta-up', '#11AA55');
    document.documentElement.style.setProperty('--sketch-delta-down', '#DD3322');

    const tokens = sampleThemeTokens();
    expect(tokens.isDark).toBe(true);
    expect(tokens.deltaUp).toBe('#11AA55');
    expect(tokens.deltaDown).toBe('#DD3322');
    expect(resolvePlatformHexColor('抖音', true)).toBe('#E5E7EB');
    expect(resolvePlatformHexColor('抖音', false)).toBe('#161823');

    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('--sketch-delta-up');
    document.documentElement.style.removeProperty('--sketch-delta-down');
  });

  it('resolves var(--token) indirection and respects data-delta-scheme=green-up fallback', () => {
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.setAttribute('data-delta-scheme', 'green-up');
    document.documentElement.style.removeProperty('--sketch-delta-up');
    document.documentElement.style.removeProperty('--sketch-delta-down');

    const fallbackTokens = sampleThemeTokens();
    expect(fallbackTokens.deltaUp).toBe('#16794B');
    expect(fallbackTokens.deltaDown).toBe('#D93829');

    // Nested var(--...) indirection resolves cleanly to raw hex
    document.documentElement.style.setProperty('--sketch-positive-green', '#00AA44');
    document.documentElement.style.setProperty('--sketch-delta-up', 'var(--sketch-positive-green)');
    const nestedTokens = sampleThemeTokens();
    expect(nestedTokens.deltaUp).toBe('#00AA44');

    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-delta-scheme');
    document.documentElement.style.removeProperty('--sketch-positive-green');
    document.documentElement.style.removeProperty('--sketch-delta-up');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Live Media Kit canvas with verified KPIs and top works', () => {
    const drawnTexts: string[] = [];
    const ctxStub = {
      scale: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      arcTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      measureText: vi.fn((t: string) => ({ width: t.length * 10 })),
      fillText: vi.fn((text: string) => {
        drawnTexts.push(text);
      }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctxStub);

    const canvas = renderMediaKitCanvas({
      creatorLabel: '测试品牌',
      scopeTitle: '全网矩阵',
      dateLabel: '2026-12-03',
      totalFollowers: 125_000,
      thirtyDayDelta: 8_400,
      medianViews: 45_000,
      medianEngagementPct: 6.4,
      sampleWorkCount: 10,
      platforms: [
        { platform: 'B站', followers: 80_000, periodDelta: 5_000 },
        { platform: '小红书', followers: 45_000, periodDelta: 3_400 },
      ],
      topWorks: [
        { platform: 'B站', title: '爆款对比拆解', metricLabel: '12.0 万 播放' },
      ],
    });

    expect(canvas).not.toBeNull();
    expect(drawnTexts.some((t) => t.includes('LIVE MEDIA KIT'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('测试品牌 · 全网矩阵'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('6.4%'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('爆款对比拆解'))).toBe(true);
  });
});

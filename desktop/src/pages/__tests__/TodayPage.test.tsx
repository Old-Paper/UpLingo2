import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../../api';
import { getLocalTodayDay, addDaysToCivilDay } from '../../domain/followerTrends';
import { PREFERENCE_KEYS, readUiPreferences } from '../../state/preferences';
import { resetCachedMediaCacheForTest } from '../../components/sketchbook/CachedMediaImage';
import { resetTodayEnvCacheForTest } from '../../pages/TodayPage';
import App from '../../App';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

async function seedRichWorkspace(bridge: InMemoryDesktopBridge) {
  const today = getLocalTodayDay();
  const yesterday = addDaysToCivilDay(today, -1);

  const accB = (await bridge.invoke('create_account', {
    input: {
      brand: '积微主号',
      platform: 'B站',
      displayName: '积微B站',
      followerBindingId: 'b-100',
    },
  })) as { id: string };
  const accXhs = (await bridge.invoke('create_account', {
    input: {
      brand: '测试矩阵',
      platform: '小红书',
      displayName: '积微小红书',
      followerBindingId: 'xhs-200',
    },
  })) as { id: string };

  await bridge.invoke('record_account_snapshot', {
    input: { accountId: accB.id, date: yesterday, followers: 12000, source: 'manual' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: accB.id, date: today, followers: 12650, source: 'manual' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: accXhs.id, date: yesterday, followers: 8000, source: 'manual' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: accXhs.id, date: today, followers: 8200, source: 'manual' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: {
      accountId: accB.id,
      date: today,
      followers: 12700,
      statusOverride: 'pending',
    },
  });

  bridge.seedFollowerWorks(accB.id, [
    {
      id: 'w-today-1',
      title: '今天刚发的 B站 测试视频',
      url: 'https://bilibili.com/video/BV1',
      publishedAt: `${today}T09:00:00Z`,
      fetchedAt: `${today}T10:00:00Z`,
      views: 32000,
      likes: 1200,
      comments: 80,
      shares: 40,
      collects: 200,
      previousValues: null,
      pageIndex: 0,
      coverUrl: 'https://example.com/broken-cover.jpg',
    },
    {
      id: 'w-no-cover',
      title: '无封面作品占位测试',
      url: null,
      publishedAt: `${yesterday}T09:00:00Z`,
      fetchedAt: `${yesterday}T10:00:00Z`,
      views: 15000,
      likes: 600,
      comments: 30,
      shares: 10,
      collects: 50,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
  ]);

  return { accB, accXhs, today };
}

describe('TodayPage (FI-12a) comprehensive behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-delta-scheme');
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    resetCachedMediaCacheForTest();
    resetTodayEnvCacheForTest();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('renders empty state CTA to accounts page and KeySetupPrompt when no accounts/keys exist', async () => {
    render(<App />);

    expect(await screen.findByTestId('today-empty-slot')).toBeInTheDocument();
    expect(screen.getByTestId('runtime-status')).toBeInTheDocument();
    expect(screen.getByTestId('goto-configure-key')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '前往账号页' }));
    expect(screen.getByRole('heading', { level: 1, name: '账号与绑定管理' })).toBeInTheDocument();
  });

  it('persists brand/platform filters, chart mode, period window, and hidden platforms in localStorage only', async () => {
    const bridge = new InMemoryDesktopBridge();
    await seedRichWorkspace(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);

    expect(await screen.findByTestId('today-hero-total')).toHaveTextContent('2.08 万');

    // Toggle chart mode and period window -> persisted in localStorage
    fireEvent.click(screen.getByTestId('chart-mode-total'));
    fireEvent.click(screen.getByTestId('chart-period-7'));
    expect(readUiPreferences().todayChartMode).toBe('total');
    expect(readUiPreferences().todayPeriodDays).toBe(7);

    // Filter by global brand switcher in Sidebar -> reflects in TodayPage and persists
    const sidebarBrand = await screen.findByTestId('sidebar-brand-switcher');
    fireEvent.change(sidebarBrand, { target: { value: '积微主号' } });
    expect(readUiPreferences().globalBrand).toBe('积微主号');
    expect(readUiPreferences().todayChartBrand).toBe('积微主号');
    expect(screen.getByTestId('today-hero-total')).toHaveTextContent('1.26 万');

    // Clear brand filter via TodayPage select
    fireEvent.change(screen.getByTestId('today-brand-filter'), {
      target: { value: '' },
    });
    expect(readUiPreferences().globalBrand).toBeNull();
    expect(screen.getByTestId('today-hero-total')).toHaveTextContent('2.08 万');

    // Hide 小红书 platform -> persisted in localStorage, accounts untouched
    fireEvent.click(screen.getByTestId('hide-platform-小红书'));
    expect(readUiPreferences().hiddenPlatforms).toEqual(['小红书']);
    expect(screen.getByTestId('hidden-platforms-bar')).toHaveTextContent('已在今天隐藏：小红书');

    // Restore all hidden platforms
    fireEvent.click(screen.getByTestId('show-all-platforms-btn'));
    expect(readUiPreferences().hiddenPlatforms).toEqual([]);
    expect(screen.queryByTestId('hidden-platforms-bar')).not.toBeInTheDocument();
  });

  it('supports SVG chart keyboard navigation, work dot jump to review, Peek popover jump to accounts, and cover fallbacks', async () => {
    const bridge = new InMemoryDesktopBridge();
    const { accB, today } = await seedRichWorkspace(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);

    const svg = await screen.findByTestId('today-growth-chart-svg');
    expect(screen.getByTestId(`chart-bar-${today}`)).toBeInTheDocument();

    // Right-side dedicated platform panel lists each platform's followers & delta and supports hover highlight
    const sidePanel = screen.getByTestId('today-chart-side-panel');
    const sideB = screen.getByTestId('chart-side-platform-B站');
    const sideXhs = screen.getByTestId('chart-side-platform-小红书');
    expect(sidePanel).toContainElement(sideB);
    expect(sidePanel).toContainElement(sideXhs);
    fireEvent.mouseEnter(sideB);
    expect(sideB).toHaveClass('is-active');
    expect(sideXhs).toHaveClass('is-dimmed');
    fireEvent.mouseLeave(sidePanel);
    expect(sideXhs).not.toHaveClass('is-dimmed');

    // Keyboard navigation updates aria-live region & tooltip, Escape clears
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    expect(screen.getByTestId('today-chart-tooltip')).toBeInTheDocument();
    expect(screen.getByTestId('chart-aria-live').textContent).toContain('净变化');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(screen.queryByTestId('today-chart-tooltip')).not.toBeInTheDocument();

    // Cover placeholder (compact quote card) when coverUrl is null, today badge merged to bottom-right, and fallback on <img> error
    const noCoverPlaceholder = screen.getByTestId('work-cover-placeholder-w-no-cover');
    expect(noCoverPlaceholder).toBeInTheDocument();
    expect(noCoverPlaceholder).toHaveTextContent('无封面作品占位测试');

    const todayCard = screen.getByTestId('recent-work-w-today-1');
    expect(todayCard.querySelector('.sketch-work-today-badge')).toBeNull();
    expect(todayCard.textContent).toMatch(/今天 · \d{2}:\d{2}/);

    const brokenImg = await screen.findByAltText('今天刚发的 B站 测试视频');
    expect(brokenImg.getAttribute('src')).toMatch(/^inchwise-media:\/\/localhost\//);
    fireEvent.error(brokenImg);
    expect(screen.getByTestId('work-cover-placeholder-w-today-1')).toBeInTheDocument();

    // 2 platforms in seedRichWorkspace -> balanced 2-column grid
    expect(screen.getByTestId('today-platform-grid')).toHaveAttribute('data-cols', '2');

    // Platform card click opens Peek popover, clicking sibling platform switches directly in 1 click without closing
    fireEvent.click(screen.getByTestId('platform-card-B站'));
    expect(screen.getByTestId('platform-peek-B站')).toBeInTheDocument();
    // Peek popover sparkline displays daily delta bars and interactive hover/keyboard readout
    const peekSparkSvg = screen.getByTestId(`peek-spark-svg-${accB.id}`);
    const peekReadout = screen.getByTestId(`peek-spark-readout-${accB.id}`);
    expect(peekReadout.textContent).toContain('悬停查看每日');
    expect(
      screen.getByTestId(`peek-sparkline-${accB.id}`).querySelectorAll(`[data-testid^="peek-delta-bar-${accB.id}-"]`).length,
    ).toBeGreaterThan(0);
    fireEvent.keyDown(peekSparkSvg, { key: 'ArrowLeft' });
    expect(peekReadout.textContent).toContain('粉');
    expect(peekReadout.textContent).toContain('日增');
    fireEvent.keyDown(peekSparkSvg, { key: 'Escape' });
    expect(peekReadout.textContent).toContain('悬停查看每日');
    fireEvent.pointerDown(screen.getByTestId('platform-card-小红书'));
    fireEvent.click(screen.getByTestId('platform-card-小红书'));
    expect(screen.queryByTestId('platform-peek-B站')).not.toBeInTheDocument();
    expect(screen.getByTestId('platform-peek-小红书')).toBeInTheDocument();
    // Switch back to B站 and jump to accounts with selectedAccountId
    fireEvent.pointerDown(screen.getByTestId('platform-card-B站'));
    fireEvent.click(screen.getByTestId('platform-card-B站'));
    expect(screen.getByTestId('platform-peek-B站')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`peek-goto-account-${accB.id}`));
    expect(screen.getByRole('heading', { level: 1, name: '账号与绑定管理' })).toBeInTheDocument();

    // Navigate back to Today and click work dot -> jump to review
    fireEvent.click(screen.getByTestId('nav-item-today'));
    const workDot = await screen.findByTestId('work-dot-w-today-1');
    fireEvent.click(workDot);
    expect(screen.getByTestId('review-page')).toBeInTheDocument();
    await screen.findByTestId('review-comments-empty');
  });

  it('triggers refreshAllAccounts with progress and displays partial error feedback without crashing', async () => {
    const bridge = new InMemoryDesktopBridge();
    const { accB, accXhs } = await seedRichWorkspace(bridge);
    await bridge.invoke('save_credentials', {
      input: { monidApiKey: { action: 'set', value: 'monid_sample_key_1234' } },
    });

    const baseInvoke = bridge.invoke.bind(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = {
      listen: bridge.listen.bind(bridge),
      invoke: async (cmd, args) => {
        if (cmd === 'refresh_all_accounts') {
          bridge.emit('gateway://refresh-progress', {
            accountId: accB.id,
            stage: 'profile',
            message: '正在同步 B站',
            done: 1,
            total: 2,
          });
          return {
            updatedCount: 1,
            results: [
              {
                accountId: accB.id,
                followers: 12800,
                worksKept: 2,
                warning: null,
                source: 'monid',
              },
            ],
            errors: { [accXhs.id]: '小红书限流重试超时' },
          };
        }
        return baseInvoke(cmd, args);
      },
    };

    render(<App />);

    const refreshBtn = await screen.findByTestId('today-refresh-all-btn');
    expect(refreshBtn).not.toBeDisabled();
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent(
        '已更新 1 个账号，1 个账号刷新异常',
      );
    });
    expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent('测试矩阵 · 小红书');
    expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent('小红书限流重试超时');
  });

  it('supports Scheme A1 brand roster filtering, 1-click browser collect, and smart same-day refresh skipping works on repeat runs', async () => {
    const bridge = new InMemoryDesktopBridge();
    await seedRichWorkspace(bridge);
    await bridge.invoke('save_credentials', {
      input: { monidApiKey: { action: 'set', value: 'monid_sample_key_1234' } },
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);

    // Scheme A1 Brand Identity Cards toggle brand filter directly
    const brandCard = await screen.findByTestId('today-brand-card-积微主号');
    fireEvent.click(brandCard);
    expect(readUiPreferences().todayChartBrand).toBe('积微主号');
    expect(screen.getByTestId('today-hero-total')).toHaveTextContent('1.26 万');
    fireEvent.click(screen.getByTestId('today-brand-card-积微主号'));
    expect(readUiPreferences().todayChartBrand).toBeNull();
    expect(screen.getByTestId('today-hero-total')).toHaveTextContent('2.08 万');

    // First smart refresh fetches works + followers; second same-day refresh skips works automatically
    fireEvent.click(screen.getByTestId('today-refresh-all-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent(
        '已同步 2 个账号的最新粉丝与作品',
      );
    });
    expect(screen.getByTestId('today-refresh-all-btn')).toHaveTextContent('仅刷粉丝');

    fireEvent.click(screen.getByTestId('today-refresh-all-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent(
        '今日作品已最新，已自动跳过作品拉取',
      );
    });

    // Split dropdown lets user force re-fetching works & covers
    fireEvent.click(screen.getByTestId('today-refresh-menu-btn'));
    fireEvent.click(screen.getByTestId('refresh-mode-works'));
    await waitFor(() => {
      expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent(
        '已同步 2 个账号的最新粉丝与作品',
      );
    });

    // Browser collect is inside the consolidated split sync dropdown
    fireEvent.click(screen.getByTestId('today-refresh-menu-btn'));
    fireEvent.click(screen.getByTestId('today-browser-collect-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('today-refresh-summary')).toHaveTextContent('采集完成');
    });
  });

  it('keeps brand roster totals consistent with Hero total when future-dated snapshots exist (CE-08)', async () => {
    const bridge = new InMemoryDesktopBridge();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '品牌甲', platform: 'B站', displayName: '主号甲' },
    })) as { id: string };
    const acc2 = (await bridge.invoke('create_account', {
      input: { brand: '品牌乙', platform: '抖音', displayName: '主号乙' },
    })) as { id: string };

    const today = getLocalTodayDay();
    await bridge.invoke('record_account_snapshot', {
      input: { accountId: acc.id, date: today, followers: 1200 },
    });
    // Future-dated snapshot must be ignored by BOTH Hero total and Brand Roster card
    await bridge.invoke('record_account_snapshot', {
      input: { accountId: acc.id, date: addDaysToCivilDay(today, 5), followers: 999_999 },
    });
    await bridge.invoke('record_account_snapshot', {
      input: { accountId: acc2.id, date: today, followers: 800 },
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    const heroTotal = await screen.findByTestId('today-hero-total');
    expect(heroTotal).toHaveTextContent('2,000');

    const cardA = await screen.findByTestId('today-brand-card-品牌甲');
    expect(cardA).toHaveTextContent('1,200');
    expect(cardA).not.toHaveTextContent('999');
  });

  it('opens Creator Growth Bento Share Card modal and copies plain-text summary', async () => {
    const bridge = new InMemoryDesktopBridge();
    await seedRichWorkspace(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText: writeTextSpy },
    });

    render(<App />);
    const shareBtn = await screen.findByTestId('today-share-card-btn');
    fireEvent.click(shareBtn);

    const modal = await screen.findByTestId('today-share-card-modal');
    expect(modal).toHaveAttribute('open');
    const preview = screen.getByTestId('today-share-bento-preview');
    expect(preview).toHaveTextContent('积微主号 等 2 个频道 · 全平台总粉丝');
    expect(preview).not.toHaveTextContent('积微 Inchwise · 全平台总粉丝');
    expect(preview).toHaveTextContent('2.08 万');
    expect(preview).toHaveTextContent('B站');

    fireEvent.click(screen.getByTestId('today-share-copy-text-btn'));
    await waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith(
        expect.stringContaining('【积微主号 等 2 个频道 · 增长战报】'),
      );
    });

    fireEvent.click(screen.getByTestId('today-share-close-btn'));
    await waitFor(() => {
      expect(modal).not.toHaveAttribute('open');
    });
  });

  it('displays Golden 2h Radar banner and supports Media Kit switch + 6s export floating card', async () => {
    const bridge = new InMemoryDesktopBridge();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '赛马主号', platform: 'B站', displayName: '赛马B站' },
    })) as { id: string };
    const today = getLocalTodayDay();
    const nowIso = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    const matureDays = [-3, -4, -5, -6].map((d) => `${addDaysToCivilDay(today, d)}T10:00:00Z`);

    await bridge.invoke('record_account_snapshot', {
      input: { accountId: acc.id, date: today, followers: 18500 },
    });
    bridge.seedFollowerWorks(acc.id, [
      {
        id: 'fresh-race-1',
        title: '黄金90分钟赛马新片',
        url: null,
        publishedAt: nowIso,
        fetchedAt: new Date().toISOString(),
        views: 9200,
        likes: 900,
        comments: 60,
        shares: 30,
        collects: 180,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      ...[1000, 1500, 2000, 2500].map((v, idx) => ({
        id: `hist-${idx}`,
        title: `历史作品${idx}`,
        url: null,
        publishedAt: matureDays[idx],
        fetchedAt: matureDays[idx],
        views: v,
        likes: 40,
        comments: 5,
        shares: 2,
        collects: 10,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      })),
    ]);

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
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
      fillText: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
    } as unknown as CanvasRenderingContext2D;
    const getCtxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctxStub);
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,iVBORw0KGgo=');
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    try {
      const { unmount } = render(<App />);
      const radar = await screen.findByTestId('today-golden-radar');
      expect(radar).toHaveTextContent('黄金90分钟赛马新片');
      expect(radar).toHaveTextContent('P');

      fireEvent.click(screen.getByTestId('today-share-card-btn'));
      expect(await screen.findByTestId('today-share-card-modal')).toHaveAttribute('open');
      fireEvent.click(screen.getByTestId('share-template-mediakit'));
      const mkPreview = await screen.findByTestId('today-share-mediakit-preview');
      expect(mkPreview).toHaveTextContent('LIVE MEDIA KIT');

      fireEvent.click(screen.getByTestId('today-share-download-png-btn'));
      const floating = await screen.findByTestId('export-floating-card');
      expect(floating).toHaveTextContent('已导出 · inchwise-mediakit-');

      // Dismissing golden radar hides it immediately and persists across remount
      fireEvent.click(screen.getByTestId('today-golden-radar-dismiss-btn'));
      await waitFor(() => {
        expect(screen.queryByTestId('today-golden-radar')).toBeNull();
      });
      expect(window.localStorage.getItem('inchwise.ui.dismissedGoldenRadarKeys')).toContain(
        `${acc.id}:fresh-race-1`,
      );
      unmount();

      render(<App />);
      await screen.findByTestId('today-hero-total');
      expect(screen.queryByTestId('today-golden-radar')).toBeNull();
    } finally {
      getCtxSpy.mockRestore();
      toDataUrlSpy.mockRestore();
      clickSpy.mockRestore();
    }
  });
});

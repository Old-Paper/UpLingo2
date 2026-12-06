import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../api';
import App from '../App';
import { getLocalTodayDay, addDaysToCivilDay } from '../domain/followerTrends';
import {
  buildReviewWorkItems,
  computeGoldenRadarItems,
  computeHookAndBenchmarkWinRates,
  computeVersus,
  computeWorkComparison,
  computeWorkGrowthComparison,
  isWorkRampUp48h,
  splitWorkTitle,
} from '../domain/workReview';
import { PREFERENCE_KEYS } from '../state/preferences';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

async function setupReviewWorkspace(options?: { withAiKey?: boolean }) {
  const bridge = new InMemoryDesktopBridge();
  const today = getLocalTodayDay();
  const d1 = `${addDaysToCivilDay(today, -1)}T10:00:00Z`;
  const d2 = `${addDaysToCivilDay(today, -2)}T11:00:00Z`;
  const d3 = `${addDaysToCivilDay(today, -3)}T12:00:00Z`;
  const d4 = `${addDaysToCivilDay(today, -4)}T13:00:00Z`;
  const d5 = `${addDaysToCivilDay(today, -5)}T14:00:00Z`;

  const accB = (await bridge.invoke('create_account', {
    input: { brand: '主账号', platform: 'B站', displayName: '主号B站' },
  })) as { id: string };
  const accDy = (await bridge.invoke('create_account', {
    input: { brand: '矩阵号', platform: '抖音', displayName: '矩阵抖音' },
  })) as { id: string };

  bridge.seedFollowerWorks(accB.id, [
    {
      id: 'bw-1',
      title: '爆款复盘测试标题',
      url: 'https://www.bilibili.com/video/BV1001',
      publishedAt: d1,
      fetchedAt: `${today}T09:00:00Z`,
      views: 50000,
      likes: 2500,
      comments: 300,
      shares: 120,
      collects: 800,
      previousValues: { views: 45000 },
      pageIndex: 0,
      coverUrl: null,
    },
    {
      id: 'bw-2',
      title: '普通视频二',
      url: 'https://www.bilibili.com/video/BV1002',
      publishedAt: d2,
      fetchedAt: `${today}T09:00:00Z`,
      views: 10000,
      likes: 400,
      comments: 40,
      shares: 10,
      collects: 80,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
    {
      id: 'bw-3',
      title: '普通视频三',
      url: null,
      publishedAt: d3,
      fetchedAt: `${today}T09:00:00Z`,
      views: 11000,
      likes: 450,
      comments: 45,
      shares: 12,
      collects: 90,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
    {
      id: 'bw-4',
      title: '低迷视频四',
      url: null,
      publishedAt: d4,
      fetchedAt: `${today}T09:00:00Z`,
      views: 3000,
      likes: 90,
      comments: 8,
      shares: 2,
      collects: 15,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
  ]);

  bridge.seedFollowerWorks(accDy.id, [
    {
      id: 'dy-1',
      title: '前3秒怎么抓人！ 干货拆解来啦 #创作技巧 #短视频',
      url: 'https://www.douyin.com/video/999',
      publishedAt: d5,
      fetchedAt: `${today}T09:00:00Z`,
      views: null,
      likes: 1800,
      comments: 65,
      shares: 30,
      collects: 210,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
  ]);

  bridge.seedWorkGrowthHistory(accB.id, {
    'bw-1': [
      { at: `${addDaysToCivilDay(today, -1)}T16:00:00Z`, values: { views: 15000 } },
      { at: `${today}T10:00:00Z`, values: { views: 50000 } },
    ],
    'bw-2': [
      { at: `${addDaysToCivilDay(today, -2)}T17:00:00Z`, values: { views: 4000 } },
      { at: `${addDaysToCivilDay(today, -1)}T11:00:00Z`, values: { views: 10000 } },
    ],
    'bw-3': [
      { at: `${addDaysToCivilDay(today, -3)}T18:00:00Z`, values: { views: 4500 } },
      { at: `${addDaysToCivilDay(today, -2)}T12:00:00Z`, values: { views: 11000 } },
    ],
    'bw-4': [
      { at: `${addDaysToCivilDay(today, -4)}T19:00:00Z`, values: { views: 1500 } },
      { at: `${addDaysToCivilDay(today, -3)}T13:00:00Z`, values: { views: 3000 } },
    ],
    // Orphaned work ID not present in followerWorks (must be ignored per M1-4 Caveat 2)
    'rebound-orphan': [
      { at: `${addDaysToCivilDay(today, -1)}T16:00:00Z`, values: { views: 9999999 } },
    ],
  });

  await bridge.invoke('save_work_review', {
    input: {
      workId: 'B站:bw-2',
      shortcomings: '开头略慢',
      improvements: '下次直接先给结论',
    },
  });

  await bridge.invoke('save_work_comments', {
    file: {
      platform: 'B站',
      accountId: accB.id,
      workId: 'bw-1',
      fetchedAt: `${today}T09:00:00Z`,
      comments: [
        { id: 'c1', author: 'A', text: '这个开头太好看了，设备是什么？', likes: 30 },
        { id: 'c2', author: 'B', text: '请问剪辑软件怎么导出高清？', likes: 20 },
        { id: 'c3', author: 'C', text: '干货很实用，设备型号求分享', likes: 15 },
        { id: 'c4', author: 'D', text: '喜欢这个节奏，超棒', likes: 10 },
        { id: 'c5', author: 'E', text: '内容扎实，期待下一期', likes: 8 },
      ],
    },
  });

  if (options?.withAiKey) {
    await bridge.invoke('save_credentials', {
      input: { aiApiKey: { action: 'set', value: 'sk-mock-review-1234' } },
    });
  }

  window.__INCHWISE_MOCK_BRIDGE__ = bridge;
  localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
  localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('review'));

  return { bridge, accB, accDy };
}

describe('FI-14a ReviewPage & domain logic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('splits 抖音 title and caption cleanly and filters orphaned growth works', async () => {
    const split = splitWorkTitle('前3秒怎么抓人！ 干货拆解来啦 #创作技巧', '抖音');
    expect(split.title).toBe('前3秒怎么抓人！');
    expect(split.caption).toBe('干货拆解来啦');

    const { bridge, accB } = await setupReviewWorkspace();
    const snapshot = bridge.buildWorkspaceSnapshot();
    const works = buildReviewWorkItems(snapshot);
    const bw1 = works.find((w) => w.rawWorkId === 'bw-1')!;
    const growth = computeWorkGrowthComparison(
      bw1,
      snapshot.workGrowthHistory[accB.id],
      works,
    );
    expect(growth.points.length).toBeGreaterThanOrEqual(2);
    expect(growth.peersNow).toBe(3); // ignores 'rebound-orphan'
    expect(growth.summaryLine).toContain('3 条作品同龄时平常');
  });

  it('renders progress, filters, keyboard switching, verdict/growth, autosave, and comments AI fill', async () => {
    await setupReviewWorkspace({ withAiKey: false });
    render(<App />);

    expect(await screen.findByTestId('review-page')).toBeInTheDocument();
    expect(await screen.findByTestId('review-progress-title')).toHaveTextContent('已复盘 1 / 5');

    // First work bw-1 is selected; shows verdict, PeerStrip, growth curve, previous callout
    expect(await screen.findByTestId('review-verdict-badge')).toHaveTextContent('跑赢平常');
    expect(screen.getByTestId('review-peer-strip')).toBeInTheDocument();
    expect(await screen.findByTestId('review-growth-svg')).toBeInTheDocument();
    expect(screen.getByTestId('review-previous-callout')).toHaveTextContent('下次直接先给结论');

    // Comments loaded & local insights visible; AI prompt visible when AI key missing
    expect(await screen.findByTestId('review-comments-local-insights')).toBeInTheDocument();
    expect(screen.getByTestId('review-ai-key-prompt')).toBeInTheDocument();

    // Configure AI key & run AI summary -> one-click fill into improvements
    await window.__INCHWISE_MOCK_BRIDGE__!.invoke('save_credentials', {
      input: { aiApiKey: { action: 'set', value: 'sk-review-ai-9999' } },
    });
    fireEvent.click(screen.getByTestId('review-comments-ai-btn'));
    const aiCard = await screen.findByTestId('review-comments-ai-card');
    expect(aiCard).toBeInTheDocument();
    expect(aiCard).not.toHaveClass('sketch-card--hatched');
    const aiFillBtn = screen.getByTestId('review-ai-fill-btn');
    expect(aiFillBtn).not.toHaveClass('sketch-btn--primaryInk');
    fireEvent.click(aiFillBtn);

    const impInput = screen.getByTestId('review-improvements-textarea') as HTMLTextAreaElement;
    expect(impInput.value).toContain('【AI 评论洞察】');

    // Toggle to 待复盘: active item stays visible while editing & even after blur save
    fireEvent.click(screen.getByTestId('review-tab-pending'));
    expect(screen.getByTestId('review-row-bw-1')).toBeInTheDocument();

    fireEvent.blur(impInput);
    await waitFor(() => {
      expect(screen.getByTestId('review-save-status')).toHaveTextContent('已保存 ✓');
    });
    // Still visible under 待复盘 because it's the active sticky item
    expect(screen.getByTestId('review-row-bw-1')).toBeInTheDocument();
    expect(screen.getByTestId('review-progress-title')).toHaveTextContent('已复盘 2 / 5');

    // Switch back to 全部 and test ↑/↓ keyboard navigation (ignored inside textarea)
    fireEvent.click(screen.getByTestId('review-tab-all'));
    fireEvent.keyDown(impInput, { key: 'ArrowDown' });
    expect(screen.getByTestId('review-detail-title')).toHaveTextContent('爆款复盘测试标题');

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => {
      expect(screen.getByTestId('review-detail-title')).toHaveTextContent('普通视频二');
    });

    // Verify AI comment insight persists when switching away from bw-1 and back
    expect(screen.queryByTestId('review-comments-ai-card')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('review-row-bw-1'));
    expect(await screen.findByTestId('review-comments-ai-card')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('review-row-bw-2'));
    await waitFor(() => {
      expect(screen.getByTestId('review-detail-title')).toHaveTextContent('普通视频二');
    });

    // Attach local video via file input
    const fileInput = screen.getByTestId('review-video-file-input') as HTMLInputElement;
    const mockFile = new File(['video-bytes'], 'cut-bw2.mp4', { type: 'video/mp4' });
    fireEvent.change(fileInput, { target: { files: [mockFile] } });
    await waitFor(() => {
      expect(screen.getByTestId('review-save-status')).toHaveTextContent('已保存 ✓');
    });

    // Search filter + 抖音 caption check
    fireEvent.change(screen.getByTestId('review-search-input'), {
      target: { value: '干货拆解' },
    });
    expect(screen.getByTestId('review-row-dy-1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('review-row-dy-1'));
    expect(await screen.findByTestId('review-detail-caption')).toHaveTextContent('干货拆解来啦');

    // Open 看规律 & 周报 modal
    fireEvent.click(screen.getByTestId('review-open-patterns'));
    expect(await screen.findByTestId('review-patterns-body')).toBeInTheDocument();
    expect(await screen.findByTestId('review-brand-comment-insights')).toHaveTextContent('覆盖 1 条作品');

    fireEvent.click(screen.getByTestId('insights-tab-weekly'));
    expect(await screen.findByTestId('review-weekly-body')).toBeInTheDocument();
    expect(screen.getByTestId('weekly-markdown-preview')).toHaveTextContent('# 创作周报');

    // Test 800ms debounce timer
    vi.useFakeTimers();
    fireEvent.click(within(screen.getByTestId('review-insights-dialog')).getByText('关闭'));
    fireEvent.change(screen.getByTestId('review-search-input'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByTestId('review-row-bw-2'));
    const scArea = screen.getByTestId('review-shortcomings-textarea');
    fireEvent.change(scArea, { target: { value: '节奏再紧凑一点' } });
    expect(screen.getByTestId('review-save-status')).toHaveTextContent('正在输入…');
    await act(async () => {
      vi.advanceTimersByTime(850);
    });
    expect(screen.getByTestId('review-save-status')).toHaveTextContent('已保存 ✓');
  });

  it('enforces computeVersus 20% threshold, views===0 hidden-plays fallback, hashtag-only line 1 split, and legacy raw-ID clear', async () => {
    expect(computeVersus(110, 100).tone).toBe(0);
    expect(computeVersus(119.9, 100).tone).toBe(0);
    expect(computeVersus(120, 100).tone).toBe(1);
    expect(computeVersus(90, 100).tone).toBe(0);
    expect(computeVersus(80, 100).tone).toBe(-1);

    const hashSplit = splitWorkTitle('#标签一 #标签二\n这是核心标题！ 后面是正文补充', '抖音');
    expect(hashSplit.title).toBe('这是核心标题！');
    expect(hashSplit.caption).toBe('后面是正文补充');

    const { bridge, accDy } = await setupReviewWorkspace();
    const today = getLocalTodayDay();
    bridge.seedFollowerWorks(accDy.id, [
      {
        id: 'dy-zero',
        title: '零播放抖音作品',
        url: null,
        publishedAt: `${today}T08:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 0,
        likes: 1500,
        comments: 20,
        shares: 5,
        collects: 30,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);
    bridge.seedWorkReviews({
      'bw-legacy': {
        localVideoPath: null,
        shortcomings: '旧版原始键复盘',
        improvements: '旧版改进',
        updatedAt: `${today}T09:00:00Z`,
        checklist: { step1Compare: 'done', step2Watch: 'todo', step3Notes: 'done' },
      },
    });
    const accB = bridge.buildWorkspaceSnapshot().accounts.find((a) => a.platform === 'B站')!;
    bridge.seedFollowerWorks(accB.id, [
      ...bridge.buildWorkspaceSnapshot().followerWorks[accB.id],
      {
        id: 'bw-legacy',
        title: '历史遗留键作品',
        url: null,
        publishedAt: `${today}T07:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 8000,
        likes: 200,
        comments: 10,
        shares: 2,
        collects: 12,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);

    const items1 = buildReviewWorkItems(bridge.buildWorkspaceSnapshot());
    const dyZero = items1.find((w) => w.rawWorkId === 'dy-zero')!;
    expect(dyZero.basis).toBe('赞');
    expect(dyZero.basisValue).toBe(1500);

    const legacyItem = items1.find((w) => w.rawWorkId === 'bw-legacy')!;
    expect(legacyItem.hasReview).toBe(true);

    await bridge.invoke('save_work_review', {
      input: {
        workId: 'B站:bw-legacy',
        localVideoPath: null,
        shortcomings: '',
        improvements: '',
      },
    });
    const items2 = buildReviewWorkItems(bridge.buildWorkspaceSnapshot());
    expect(items2.find((w) => w.rawWorkId === 'bw-legacy')!.hasReview).toBe(false);
  });

  it('retains prior blob URLs across multi-video attachment and flushes debounced review notes on filter & unmount', async () => {
    const { bridge } = await setupReviewWorkspace();

    const createObjSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementationOnce(() => 'blob:mock-review-1')
      .mockImplementationOnce(() => 'blob:mock-review-2');
    const revokeObjSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      const { unmount } = render(<App />);
      expect(await screen.findByTestId('review-page')).toBeInTheDocument();

      // Attach local video on bw-1, switch to bw-2 and attach second local video -> blob 1 must NOT be revoked
      const fileInput = await screen.findByTestId('review-video-file-input');
      fireEvent.change(fileInput, {
        target: { files: [new File(['a'], 'vid-bw1.mp4', { type: 'video/mp4' })] },
      });
      expect(createObjSpy).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(screen.getByTestId('review-video-player')).toHaveAttribute('src', 'blob:mock-review-1');
      });

      fireEvent.click(screen.getByTestId('review-row-bw-2'));
      await waitFor(() => {
        expect(screen.getByTestId('review-detail-title')).toHaveTextContent('普通视频二');
      });

      fireEvent.change(screen.getByTestId('review-video-file-input'), {
        target: { files: [new File(['b'], 'vid-bw2.mp4', { type: 'video/mp4' })] },
      });
      await waitFor(() => {
        expect(screen.getByTestId('review-video-player')).toHaveAttribute('src', 'blob:mock-review-2');
      });
      expect(revokeObjSpy).not.toHaveBeenCalledWith('blob:mock-review-1');

      // Switch back to bw-1 -> blob-1 still plays
      fireEvent.click(screen.getByTestId('review-row-bw-1'));
      await waitFor(() => {
        expect(screen.getByTestId('review-video-player')).toHaveAttribute('src', 'blob:mock-review-1');
      });

      // Type debounced note on bw-1 and immediately filter it out before 800ms -> must flush
      fireEvent.change(screen.getByTestId('review-shortcomings-textarea'), {
        target: { value: '筛选前未到800ms也要保存' },
      });
      fireEvent.change(screen.getByTestId('review-search-input'), {
        target: { value: '普通视频二' },
      });
      await waitFor(() => {
        expect(bridge.buildWorkspaceSnapshot().workReviews['B站:bw-1']?.shortcomings).toBe(
          '筛选前未到800ms也要保存',
        );
      });

      // Type debounced note on bw-2 and unmount before 800ms -> must flush
      await waitFor(() => {
        expect(screen.getByTestId('review-detail-title')).toHaveTextContent('普通视频二');
      });
      fireEvent.change(screen.getByTestId('review-shortcomings-textarea'), {
        target: { value: '卸载前未到800ms也要保存' },
      });
      unmount();
      await waitFor(() => {
        expect(bridge.buildWorkspaceSnapshot().workReviews['B站:bw-2']?.shortcomings).toBe(
          '卸载前未到800ms也要保存',
        );
      });
      expect(revokeObjSpy).toHaveBeenCalledWith('blob:mock-review-1');
      expect(revokeObjSpy).toHaveBeenCalledWith('blob:mock-review-2');
    } finally {
      createObjSpy.mockRestore();
      revokeObjSpy.mockRestore();
    }
  });

  it('aligns computeWorkComparison exact ±20% / ±5% boundaries and resets lastAutoFlushSigRef when filter clears back to visible', async () => {
    const { bridge } = await setupReviewWorkspace();
    const today = getLocalTodayDay();
    const accBoundary = (await bridge.invoke('create_account', {
      input: { brand: '边界测试', platform: 'B站', displayName: '边界账号' },
    })) as { id: string };

    bridge.seedFollowerWorks(accBoundary.id, [
      {
        id: 'peer-1',
        title: '基线作品1',
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -1)}T10:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 100,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'peer-2',
        title: '基线作品2',
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -2)}T10:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 100,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'peer-3',
        title: '基线作品3',
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -3)}T10:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 100,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'up-20',
        title: 'Alpha视频',
        url: null,
        publishedAt: `${today}T08:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 120,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'down-20',
        title: 'Beta视频',
        url: null,
        publishedAt: `${today}T07:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 80,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'up-5',
        title: 'Gamma视频',
        url: null,
        publishedAt: `${today}T06:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 105,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'down-5',
        title: 'Delta视频',
        url: null,
        publishedAt: `${today}T05:00:00Z`,
        fetchedAt: `${today}T09:00:00Z`,
        views: 95,
        likes: 10,
        comments: 1,
        shares: 0,
        collects: 1,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);

    const allBoundaryWorks = buildReviewWorkItems(bridge.buildWorkspaceSnapshot()).filter(
      (w) => w.accountId === accBoundary.id,
    );
    const baselineAnd = (id: string) =>
      allBoundaryWorks.filter((w) => w.rawWorkId.startsWith('peer-') || w.rawWorkId === id);

    const up20Comp = computeWorkComparison(
      allBoundaryWorks.find((w) => w.rawWorkId === 'up-20')!,
      baselineAnd('up-20'),
    );
    expect(up20Comp.versus?.tone).toBe(1);
    expect(up20Comp.verdictBadge).toBe('跑赢平常');

    const down20Comp = computeWorkComparison(
      allBoundaryWorks.find((w) => w.rawWorkId === 'down-20')!,
      baselineAnd('down-20'),
    );
    expect(down20Comp.versus?.tone).toBe(-1);
    expect(down20Comp.verdictBadge).toBe('低于平常');

    const up5Comp = computeWorkComparison(
      allBoundaryWorks.find((w) => w.rawWorkId === 'up-5')!,
      baselineAnd('up-5'),
    );
    expect(up5Comp.verdictBadge).toBe('略高于平常');

    const down5Comp = computeWorkComparison(
      allBoundaryWorks.find((w) => w.rawWorkId === 'down-5')!,
      baselineAnd('down-5'),
    );
    expect(down5Comp.verdictBadge).toBe('略低于平常');

    // Edge-2: Clearing filter resets lastAutoFlushSigRef so re-filtering retries flush without re-editing
    let failSave = true;
    const origInvoke = bridge.invoke.bind(bridge);
    const invokeSpy = vi.spyOn(bridge, 'invoke').mockImplementation(async (cmd, args) => {
      if (cmd === 'save_work_review' && failSave) {
        throw new Error('模拟保存失败');
      }
      return origInvoke(cmd, args);
    });

    try {
      render(<App />);
      expect(await screen.findByTestId('review-page')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('review-row-up-20'));
      await waitFor(() => {
        expect(screen.getByTestId('review-detail-title')).toHaveTextContent('Alpha视频');
      });

      fireEvent.change(screen.getByTestId('review-shortcomings-textarea'), {
        target: { value: '清筛选后重试也要能保存' },
      });

      // Filter to Beta视频 while save fails -> stays on Alpha视频
      const searchInput = screen.getByTestId('review-search-input');
      fireEvent.change(searchInput, { target: { value: 'Beta视频' } });
      await waitFor(() => {
        expect(screen.getByTestId('review-save-status')).toHaveTextContent('没有保存成功');
      });
      expect(screen.getByTestId('review-detail-title')).toHaveTextContent('Alpha视频');

      // Clear filter so Alpha视频 becomes visible again, backend recovers, then re-apply filter without re-editing
      fireEvent.change(searchInput, { target: { value: '' } });
      failSave = false;
      fireEvent.change(searchInput, { target: { value: 'Beta视频' } });

      await waitFor(() => {
        expect(screen.getByTestId('review-detail-title')).toHaveTextContent('Beta视频');
      });
      expect(bridge.buildWorkspaceSnapshot().workReviews['B站:up-20']?.shortcomings).toBe(
        '清筛选后重试也要能保存',
      );
    } finally {
      invokeSpy.mockRestore();
    }
  });

  it('evicts least-recently-used blob URL in ReviewVideoStage after revisiting work #1 when exceeding 8 cached blobs', async () => {
    const { bridge, accB } = await setupReviewWorkspace();
    const today = getLocalTodayDay();
    const lruWorks = Array.from({ length: 9 }, (_, i) => ({
      id: `rv-lru-${i + 1}`,
      title: `复盘LRU测试${i + 1}`,
      url: null,
      publishedAt: `${today}T09:0${8 - i}:00Z`,
      fetchedAt: `${today}T10:00:00Z`,
      views: 10000 + i * 100,
      likes: 200,
      comments: 10,
      shares: 5,
      collects: 20,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    }));
    bridge.seedFollowerWorks(accB.id, lruWorks);

    let seq = 0;
    const createObjSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:rv-lru-${++seq}`);
    const revokeObjSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      render(<App />);
      expect(await screen.findByTestId('review-page')).toBeInTheDocument();

      for (let i = 1; i <= 8; i++) {
        fireEvent.click(await screen.findByTestId(`review-row-rv-lru-${i}`));
        await waitFor(() => {
          expect(screen.getByTestId('review-detail-title')).toHaveTextContent(`复盘LRU测试${i}`);
        });
        fireEvent.change(screen.getByTestId('review-video-file-input'), {
          target: { files: [new File([`rv${i}`], `rv-lru-${i}.mp4`, { type: 'video/mp4' })] },
        });
        await waitFor(() => {
          expect(screen.getByTestId('review-video-player')).toHaveAttribute('src', `blob:rv-lru-${i}`);
        });
      }
      expect(revokeObjSpy).not.toHaveBeenCalled();

      // Revisit work #1 -> refreshes LRU recency so #2 is now the oldest
      fireEvent.click(screen.getByTestId('review-row-rv-lru-1'));
      await waitFor(() => {
        expect(screen.getByTestId('review-video-player')).toHaveAttribute('src', 'blob:rv-lru-1');
      });

      // Attach video on work #9 -> must evict blob:rv-lru-2 (NOT blob:rv-lru-1!)
      fireEvent.click(screen.getByTestId('review-row-rv-lru-9'));
      await waitFor(() => {
        expect(screen.getByTestId('review-detail-title')).toHaveTextContent('复盘LRU测试9');
      });
      fireEvent.change(screen.getByTestId('review-video-file-input'), {
        target: { files: [new File(['rv9'], 'rv-lru-9.mp4', { type: 'video/mp4' })] },
      });
      await waitFor(() => {
        expect(screen.getByTestId('review-video-player')).toHaveAttribute('src', 'blob:rv-lru-9');
      });

      expect(revokeObjSpy).toHaveBeenCalledWith('blob:rv-lru-2');
      expect(revokeObjSpy).not.toHaveBeenCalledWith('blob:rv-lru-1');
    } finally {
      createObjSpy.mockRestore();
      revokeObjSpy.mockRestore();
    }
  });

  it('Wave 2: enforces 4/6 sample thresholds, P25-P75 box, rate diagnostics, <48h ramp-up guard, cross-platform siblings, and ReviewShareCardModal redaction', async () => {
    const bridge = new InMemoryDesktopBridge();
    const today = getLocalTodayDay();
    const accB = (await bridge.invoke('create_account', {
      input: { brand: '双平台品牌', platform: 'B站', displayName: '主号B站' },
    })) as { id: string };
    const accXhs = (await bridge.invoke('create_account', {
      input: { brand: '双平台品牌', platform: '小红书', displayName: '主号小红书' },
    })) as { id: string };

    // Seed 6 B站 works so sampleTier === 'full' (>= 6):
    // w-low-old: >48h old, low views (3000) but very high collectRate (300/3000 = 10% vs ~1% median) -> triggers Scenario A rootCauseHint
    // w-low-fresh: <48h old, low views (3000) + high collectRate -> protected by isRampUp48h (NO negative rootCauseHint)
    // w-high-30d: highest views (80000) in last 30 days -> triggers is30DayHigh badge & highlight template
    bridge.seedFollowerWorks(accB.id, [
      {
        id: 'w-high-30d',
        title: '双平台同期发布代表作标题',
        url: 'https://www.bilibili.com/video/BV1high30',
        publishedAt: `${addDaysToCivilDay(today, -3)}T10:00:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: 80000,
        likes: 4000,
        comments: 300,
        shares: 200,
        collects: 1200,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'w-low-old',
        title: '高收藏低播放干货老视频',
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -6)}T10:00:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: 3000,
        likes: 150,
        comments: 30,
        shares: 45,
        collects: 300,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'w-low-fresh',
        title: '刚发布爬坡期视频',
        url: null,
        publishedAt: `${today}T02:00:00Z`,
        fetchedAt: `${today}T08:00:00Z`,
        views: 3000,
        likes: 150,
        comments: 30,
        shares: 45,
        collects: 300,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      ...[1, 2, 3].map((n) => ({
        id: `w-mid-${n}`,
        title: `常规基准视频${n}`,
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -10 - n)}T10:00:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: 15000 + n * 1000,
        likes: 500,
        comments: 40,
        shares: 20,
        collects: 150,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      })),
    ]);

    // Seed matching 小红书 sibling within ±3 days on same brand (NO_PUBLIC_VIEWS_PLATFORMS -> likes denominator)
    bridge.seedFollowerWorks(accXhs.id, [
      {
        id: 'xhs-sib-1',
        title: '双平台同期发布代表作标题',
        url: 'https://www.xiaohongshu.com/explore/xhs1',
        publishedAt: `${addDaysToCivilDay(today, -2)}T10:00:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: null,
        likes: 2400,
        comments: 120,
        shares: 90,
        collects: 600,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);

    const snap = bridge.buildWorkspaceSnapshot();
    const allWorks = buildReviewWorkItems(snap);
    const oldLow = allWorks.find((w) => w.rawWorkId === 'w-low-old')!;
    const freshLow = allWorks.find((w) => w.rawWorkId === 'w-low-fresh')!;
    const oldComp = computeWorkComparison(oldLow, allWorks, today);
    const freshComp = computeWorkComparison(freshLow, allWorks, today);

    expect(oldComp.sampleTier).toBe('full');
    expect(oldComp.p25Value).not.toBeNull();
    expect(oldComp.p75Value).not.toBeNull();
    expect(oldComp.rootCauseHint).toContain('播放偏低');
    expect(freshComp.isRampUp48h).toBe(true);
    expect(freshComp.rootCauseHint).toBeNull();

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('review'));

    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: writeTextSpy } });

    render(<App />);
    // Click 30-day best work -> verify P25-P75 box, rate diagnostics, 30d badge, template fill, sibling strip, and ReviewShareCardModal.
    // The review list can be re-rendered by a late snapshot update, so a click on a
    // detached row is a silent no-op. Retry until the detail pane really shows it.
    await waitFor(() => {
      if (
        !screen
          .queryByTestId('review-detail-title')
          ?.textContent?.includes('双平台同期发布代表作标题')
      ) {
        fireEvent.click(screen.getByTestId('review-row-w-high-30d'));
      }
      expect(screen.getByTestId('review-detail-title')).toHaveTextContent(
        '双平台同期发布代表作标题',
      );
    });
    expect(await screen.findByTestId('review-p25-p75-box')).toBeInTheDocument();
    expect(screen.getByTestId('review-rate-diagnostics')).toBeInTheDocument();
    expect(screen.getByTestId('review-30d-high-badge')).toBeInTheDocument();
    expect(screen.getByTestId('review-cross-platform-strip')).toHaveTextContent('小红书');

    fireEvent.click(screen.getByTestId('review-fill-highlight-template-btn'));
    expect(
      (screen.getByTestId('review-improvements-textarea') as HTMLTextAreaElement).value,
    ).toContain('近 30 天代表作复用');

    // Open ReviewShareCardModal & toggle number redaction
    fireEvent.click(screen.getByTestId('review-share-card-btn'));
    const modal = await screen.findByTestId('review-share-card-modal');
    expect(modal).toHaveAttribute('open');
    expect(screen.getByTestId('review-share-preview')).toHaveTextContent('8万');

    fireEvent.click(screen.getByTestId('review-share-redact-numbers-checkbox'));
    expect(screen.getByTestId('review-share-preview')).not.toHaveTextContent('8万');

    fireEvent.click(screen.getByTestId('review-share-copy-md-btn'));
    await waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith(expect.stringContaining('# 作品复盘卡'));
    });
    fireEvent.click(screen.getByTestId('review-share-close-btn'));

    // Jump to cross-platform sibling on 小红书 -> metric tiles must use 评赞比/转赞比/藏赞比 (not 评论率)
    fireEvent.click(screen.getByTestId('review-sibling-xhs-sib-1'));
    await waitFor(() => {
      expect(screen.getByTestId('review-small-sample-pill')).toHaveTextContent('同账号第 1 条作品');
    });
    const xhsMetrics = screen.getByTestId('review-metric-grid');
    expect(xhsMetrics).toHaveTextContent('评赞比');
    expect(xhsMetrics).not.toHaveTextContent('评论率');

    // Mild clock/TZ skew (-4h, e.g. date-only UTC publishedAt vs +08:00 fetch) stays ramp-up protected
    expect(
      isWorkRampUp48h({
        publishedAt: '2026-12-02T00:00:00Z',
        fetchedAt: '2026-12-01T20:00:00Z',
      }),
    ).toBe(true);
  });

  it('computes 4-quadrant golden radar diagnosis & hook win rates, and promotes comment questions/AI topics to triage inbox', async () => {
    const bridge = new InMemoryDesktopBridge();
    const today = getLocalTodayDay();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '主品牌', platform: 'B站', displayName: '主号' },
    })) as { id: string };

    // 4 historical works (views 2000..5000, engagement ~3%) + 1 <2h work with high engagement (15%) & low views (600)
    const matureDates = [-3, -4, -5, -6].map((d) => `${addDaysToCivilDay(today, d)}T10:00:00Z`);
    bridge.seedFollowerWorks(acc.id, [
      {
        id: 'quad-fresh',
        title: '内容好但标题吃亏新片',
        url: null,
        publishedAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
        fetchedAt: new Date().toISOString(),
        views: 600,
        likes: 60,
        comments: 20,
        shares: 5,
        collects: 15,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      ...[2000, 3000, 4000, 5000].map((v, idx) => ({
        id: `quad-hist-${idx}`,
        title: `历史基线${idx}`,
        url: null,
        publishedAt: matureDates[idx],
        fetchedAt: matureDates[idx],
        views: v,
        likes: Math.round(v * 0.025),
        comments: 5,
        shares: 2,
        collects: 5,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      })),
    ]);

    const snap = bridge.buildWorkspaceSnapshot();
    const radar = computeGoldenRadarItems(snap);
    expect(radar).toHaveLength(1);
    expect(radar[0].title).toBe('内容好但标题吃亏新片');
    expect(radar[0].quadrantHint).toContain('包装吃亏');

    // Hook win-rate test on mature high work
    await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '主品牌',
        title: '历史基线3',
        platforms: ['B站'],
        scheduledDay: addDaysToCivilDay(today, -6),
        hookArchetype: '视觉对比',
        benchmarkVideoId: 'bv-ref-1',
        status: 'published',
      },
    });
    const rates = computeHookAndBenchmarkWinRates(bridge.buildWorkspaceSnapshot());
    expect(rates.hookWinRates['视觉对比']?.wins).toBe(1);
    expect(rates.benchmarkWinRates['bv-ref-1']?.winRate).toBe(1);

    // Comment question + AI topicIdeas -> [+ 收入选题池] creates triageState='inbox' schedule
    await bridge.invoke('save_work_comments', {
      file: {
        accountId: acc.id,
        workId: 'quad-hist-3',
        platform: 'B站',
        workTitle: '历史基线3',
        updatedAt: new Date().toISOString(),
        comments: [
          {
            id: 'q1',
            author: '热心读者',
            text: '请问这套模板在哪里可以下载体验？',
            likes: 88,
            isQuestion: true,
          },
          { id: 'c2', author: '路人甲', text: '干货很足，先赞后看', likes: 12 },
          { id: 'c3', author: '路人乙', text: '节奏比上期更紧凑了', likes: 9 },
          { id: 'c4', author: '路人丙', text: '实用，马上照着试', likes: 6 },
          { id: 'c5', author: '路人丁', text: '期待下期实战案例', likes: 4 },
        ],
        aiInsight: {
          generatedAt: new Date().toISOString(),
          analyzedCommentCount: 1,
          praisePoints: ['案例直观'],
          painPoints: ['不清楚模板下载路径'],
          topicIdeas: ['3 分钟搞定自动化模板配置'],
          nextImprovement: '片尾固定挂置顶说明',
        },
      },
    });

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('review'));

    render(<App />);
    // Retry the row click until the detail pane reflects it: a late snapshot update
    // can replace the list, making the first click land on a detached node.
    await waitFor(() => {
      if (
        !screen
          .queryByTestId('review-detail-title')
          ?.textContent?.includes('历史基线3')
      ) {
        fireEvent.click(screen.getByTestId('review-row-quad-hist-3'));
      }
      expect(screen.getByTestId('review-detail-title')).toHaveTextContent('历史基线3');
    });

    const qBtn = await screen.findByTestId('review-question-to-pool-btn-0');
    fireEvent.click(qBtn);
    await waitFor(() => {
      const created = bridge
        .buildWorkspaceSnapshot()
        .publishSchedules.find(
          (s) => s.originType === 'commentQuestion' && s.triageState === 'inbox',
        );
      expect(created).toBeDefined();
      expect(created?.title).toContain('请问这套模板在哪里可以下载体验');
    });

    const aiBtn = await screen.findByTestId('review-ai-topic-to-pool-btn-0');
    fireEvent.click(aiBtn);
    await waitFor(() => {
      const created = bridge
        .buildWorkspaceSnapshot()
        .publishSchedules.find((s) => s.title === '3 分钟搞定自动化模板配置');
      expect(created).toBeDefined();
      expect(created?.originType).toBe('commentQuestion');
      expect(created?.triageState).toBe('inbox');
    });
  });

  it('virtualizes ReviewListPanel and expanded ReviewCommentsSection when items > 60 and supports keyboard selection', async () => {
    const { bridge } = await setupReviewWorkspace();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '大库品牌', platform: 'B站', displayName: '大库主号' },
    })) as { id: string };
    const today = getLocalTodayDay();

    const manyWorks = Array.from({ length: 120 }, (_, i) => ({
      id: `bulk-w-${i}`,
      title: `长列表作品_${i}`,
      url: null,
      publishedAt: `${addDaysToCivilDay(today, -(i % 10))}T12:00:00Z`,
      fetchedAt: `${today}T09:00:00Z`,
      views: 500 + i,
      likes: 20,
      comments: 3,
      shares: 1,
      collects: 2,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    }));
    bridge.seedFollowerWorks(acc.id, manyWorks);

    await bridge.invoke('save_work_comments', {
      file: {
        accountId: acc.id,
        workId: 'bulk-w-0',
        platform: 'B站',
        workTitle: '长列表作品_0',
        updatedAt: new Date().toISOString(),
        comments: Array.from({ length: 120 }, (_, idx) => ({
          id: `vc-${idx}`,
          author: `观众_${idx}`,
          text: `超长评论内容第 ${idx} 条`,
          likes: 120 - idx,
        })),
      },
    });

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('review'));

    render(<App />);
    const list = await screen.findByTestId('review-work-list');
    await waitFor(() => {
      expect(list).toHaveAttribute('data-virtualized', 'true');
    });
    const renderedWorkRows = list.querySelectorAll('.wb-list-row').length;
    expect(renderedWorkRows).toBeGreaterThan(0);
    expect(renderedWorkRows).toBeLessThan(45);

    // Keyboard 'j' advances selection smoothly
    const beforeSelected = list.querySelector('[data-selected="true"]')?.getAttribute('data-testid');
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => {
      const afterSelected = list.querySelector('[data-selected="true"]')?.getAttribute('data-testid');
      expect(afterSelected).toBeTruthy();
      expect(afterSelected).not.toBe(beforeSelected);
    });

    // Switch back to bulk-w-0 (seeded with 120 comments) and expand -> virtualized DOM caps rendered comment cards (< 35 out of 120)
    fireEvent.click(screen.getByTestId('review-row-bulk-w-0'));
    const expandBtn = await screen.findByTestId('review-comments-expand-btn');
    fireEvent.click(expandBtn);
    const commentList = await screen.findByTestId('review-comments-list');
    await waitFor(() => {
      expect(commentList).toHaveAttribute('data-virtualized', 'true');
    });
    const renderedComments = commentList.querySelectorAll('.wb-comment-card').length;
    expect(renderedComments).toBeGreaterThan(0);
    expect(renderedComments).toBeLessThan(35);
  });

  it('does not snap scrollTop back to top when scrolling down a virtualized review list with top item selected', async () => {
    const { bridge } = await setupReviewWorkspace();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '滚动回归品牌', platform: 'B站', displayName: '滚动主号' },
    })) as { id: string };
    const today = getLocalTodayDay();

    const manyWorks = Array.from({ length: 120 }, (_, i) => ({
      id: `scroll-w-${i}`,
      title: `滚动测试作品_${i}`,
      url: null,
      publishedAt: `${addDaysToCivilDay(today, -Math.floor(i / 10))}T${String(23 - (i % 10)).padStart(2, '0')}:00:00Z`,
      fetchedAt: `${today}T09:00:00Z`,
      views: 500 + i,
      likes: 20,
      comments: 3,
      shares: 1,
      collects: 2,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    }));
    bridge.seedFollowerWorks(acc.id, manyWorks);

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('review'));

    render(<App />);
    const list = await screen.findByTestId('review-work-list');
    await waitFor(() => {
      expect(list).toHaveAttribute('data-virtualized', 'true');
    });

    // Explicitly select the top item
    const firstRow = await screen.findByTestId('review-row-scroll-w-0');
    fireEvent.click(firstRow);
    await waitFor(() => {
      expect(screen.getByTestId('review-row-scroll-w-0')).toHaveAttribute('data-selected', 'true');
    });

    // Small intra-row scroll stays stable without snapping back or churning rendered rows
    const initialRowTestIds = Array.from(list.querySelectorAll('.wb-list-row')).map((el) =>
      el.getAttribute('data-testid'),
    );
    list.scrollTop = 10;
    fireEvent.scroll(list);
    expect(list.scrollTop).toBe(10);
    // A 10px nudge may pull one extra tail row into the overscan window, but it must
    // never drop, reorder, or re-key the rows already rendered.
    expect(
      Array.from(list.querySelectorAll('.wb-list-row'))
        .map((el) => el.getAttribute('data-testid'))
        .slice(0, initialRowTestIds.length),
    ).toEqual(initialRowTestIds);

    // Scroll down past overscan and verify scrollTop stays and virtual window advances
    list.scrollTop = 2000;
    fireEvent.scroll(list);

    await waitFor(() => {
      expect(screen.queryByTestId('review-row-scroll-w-0')).toBeNull();
    });
    expect(list.scrollTop).toBe(2000);

    // Large drag to later section renders corresponding tail/mid-tail items cleanly
    list.scrollTop = 5000;
    fireEvent.scroll(list);
    await waitFor(() => {
      expect(screen.getByTestId('review-row-scroll-w-55')).toBeInTheDocument();
    });
    expect(list.scrollTop).toBe(5000);
    const tailRenderedCount = list.querySelectorAll('.wb-list-row').length;
    expect(tailRenderedCount).toBeGreaterThan(0);
    expect(tailRenderedCount).toBeLessThan(45);

    // Keyboard navigation still advances selection
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => {
      expect(screen.getByTestId('review-row-scroll-w-1')).toHaveAttribute('data-selected', 'true');
    });
  });
});

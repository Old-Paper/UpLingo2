import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../api';
import App from '../App';
import { addDaysToCivilDay, getLocalTodayDay } from '../domain/followerTrends';
import {
  buildCalendarData,
  computePublishingCadence,
  selectUnscheduledBenchmarks,
  stripRedundantPlatformPrefix,
} from '../domain/publishCalendar';
import { PREFERENCE_KEYS } from '../state/preferences';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

async function setupScheduleWorkspace() {
  const bridge = new InMemoryDesktopBridge();
  const today = getLocalTodayDay();
  const yesterday = addDaysToCivilDay(today, -1);
  const twoDaysAgo = addDaysToCivilDay(today, -2);
  const tomorrow = addDaysToCivilDay(today, 1);

  const acc = (await bridge.invoke('create_account', {
    input: { brand: '主品牌', platform: 'B站', displayName: '主号B站' },
  })) as { id: string };
  await bridge.invoke('create_account', {
    input: { brand: '副品牌', platform: '小红书', displayName: '副号XHS' },
  });

  await bridge.invoke('record_account_snapshot', {
    input: { accountId: acc.id, date: twoDaysAgo, followers: 10000 },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: acc.id, date: yesterday, followers: 10350 },
  });

  bridge.seedFollowerWorks(acc.id, [
    {
      id: 'w-sched-match',
      title: '自动对账测试视频',
      url: 'https://www.bilibili.com/video/BV1match',
      publishedAt: `${yesterday}T12:00:00Z`,
      fetchedAt: `${today}T09:00:00Z`,
      views: 24000,
      likes: 1200,
      comments: 60,
      shares: 20,
      collects: 150,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
  ]);

  // Schedule on `today` (within ±1 day of `yesterday` published work) -> auto-reconciled!
  await bridge.invoke('create_publish_schedule', {
    input: {
      title: '自动对账测试视频',
      brand: '主品牌',
      platforms: ['B站'],
      scheduledDay: today,
      status: '已排期',
    },
  });

  // Unmatched schedule on `tomorrow`
  const futureSched = (await bridge.invoke('create_publish_schedule', {
    input: {
      title: '明日待拍脚本',
      brand: '主品牌',
      platforms: ['B站'],
      scheduledDay: tomorrow,
      status: '待写稿',
    },
  })) as { id: string };

  window.__INCHWISE_MOCK_BRIDGE__ = bridge;
  localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
  localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('schedule'));

  return { bridge, acc, today, yesterday, tomorrow, futureSched };
}

describe('FI-14b SchedulePage & ScheduleModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('reconciles ±1 day schedules, shows day plays & follower gain, jumps nearest days, and performs CRUD', async () => {
    const { bridge, today, yesterday, tomorrow, futureSched } =
      await setupScheduleWorkspace();

    render(<App />);

    expect(await screen.findByTestId('schedule-page')).toBeInTheDocument();

    // Today's matched schedule chip should be suppressed by ±1 day reconciliation
    expect(screen.queryByTestId(`day-scheduled-${futureSched.id}`)).not.toBeInTheDocument();

    // Verify reconciliation in snapshot & edit modal banner
    const snap = bridge.buildWorkspaceSnapshot();
    const matchedIds = Object.keys(snap.reconciledSchedules.reconciled);
    expect(matchedIds.length).toBe(1);

    // Jump to nearest previous non-empty day (`yesterday`) from empty `today`
    const prevBtn = await screen.findByTestId('schedule-jump-prev-day');
    fireEvent.click(prevBtn);

    expect(await screen.findByTestId('day-published-w-sched-match')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-meta')).toHaveTextContent('播放 2.4万');
    expect(screen.getByTestId('schedule-day-meta')).toHaveTextContent('粉丝 +350');

    // Keyboard grid navigation from yesterday -> today -> tomorrow
    const grid = screen.getByTestId('schedule-calendar-grid');
    fireEvent.keyDown(grid, { key: 'ArrowRight' });
    fireEvent.keyDown(grid, { key: 'ArrowRight' });
    expect(await screen.findByTestId(`day-scheduled-${futureSched.id}`)).toBeInTheDocument();

    // Edit future schedule (status = 制作中, multi-platform)
    fireEvent.click(screen.getByTestId(`edit-schedule-${futureSched.id}`));
    const dialog = screen.getByTestId('schedule-modal-dialog');
    expect(dialog).toHaveAttribute('open');
    fireEvent.click(screen.getByTestId('schedule-status-制作中'));
    fireEvent.click(screen.getByTestId('schedule-platform-抖音'));
    fireEvent.click(screen.getByTestId('schedule-modal-submit'));

    await waitFor(() => {
      expect(dialog).not.toHaveAttribute('open');
    });

    // Month summary & navigation + 回到今天
    expect(screen.getByTestId('schedule-month-summary').textContent).toBeTruthy();
    fireEvent.click(screen.getByTestId('schedule-prev-month'));
    expect(screen.getByTestId('schedule-today-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-today-btn'));

    // Create a new schedule via quick-add button
    fireEvent.click(screen.getByTestId(`calendar-quick-add-${today}`));
    expect(screen.getByTestId('schedule-modal-dialog')).toHaveAttribute('open');
    fireEvent.change(screen.getByTestId('schedule-title-input'), {
      target: { value: '新增双平台选题' },
    });
    fireEvent.click(screen.getByTestId('schedule-status-已排期'));
    fireEvent.click(screen.getByTestId('schedule-modal-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('schedule-modal-dialog')).not.toHaveAttribute('open');
    });
    expect(
      bridge.buildWorkspaceSnapshot().publishSchedules.some(
        (s) => s.title === '新增双平台选题' && s.status === '已排期',
      ),
    ).toBe(true);

    // Delete future schedule from day panel
    fireEvent.click(screen.getByTestId(`calendar-cell-${tomorrow}`));
    const delBtns = await screen.findAllByTestId(`delete-schedule-${futureSched.id}`);
    fireEvent.click(delBtns[0]);
    const confirmBtns = screen.getAllByTestId(`confirm-delete-schedule-${futureSched.id}`);
    fireEvent.click(confirmBtns[0]);
    await waitFor(() => {
      expect(screen.queryByTestId(`day-scheduled-${futureSched.id}`)).not.toBeInTheDocument();
    });

    // Global Cmd+Z restores deleted schedule
    expect(await screen.findByTestId('account-undo-toast')).toHaveTextContent('已删除排期');
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(await screen.findByTestId('account-undo-feedback')).toHaveTextContent('已恢复排期');
    await waitFor(() => {
      expect(
        bridge.buildWorkspaceSnapshot().publishSchedules.some((s) => s.title === '明日待拍脚本'),
      ).toBe(true);
    });

    // Clicking published work navigates to ReviewPage
    fireEvent.click(screen.getByTestId(`calendar-cell-${yesterday}`));
    fireEvent.click(await screen.findByTestId('day-published-w-sched-match'));
    expect(await screen.findByTestId('review-page')).toBeInTheDocument();
    expect(await screen.findByTestId('review-detail-title')).toHaveTextContent(
      '自动对账测试视频',
    );
  });

  it('preserves 待写稿/制作中 when Rust emits ce.state="scheduled" and ignores Enter on quick-add button', async () => {
    const { bridge, today, yesterday, tomorrow, futureSched } =
      await setupScheduleWorkspace();

    const snap = bridge.buildWorkspaceSnapshot();
    const entry = snap.reconciledSchedules.calendarEntries.find(
      (e) => e.scheduleId === futureSched.id,
    );
    expect(entry?.state).toBe('scheduled');

    const calendarData = buildCalendarData(snap, today.slice(0, 7), null, today);
    const tomorrowItems = calendarData.dayMap.get(tomorrow) ?? [];
    const scheduledItem = tomorrowItems.find((e) => e.kind === 'scheduled');
    expect(scheduledItem?.kind === 'scheduled' && scheduledItem.status).toBe('待写稿');

    render(<App />);
    expect(await screen.findByTestId('schedule-page')).toBeInTheDocument();
    const quickAdd = await screen.findByTestId(`calendar-quick-add-${yesterday}`);
    fireEvent.keyDown(quickAdd, { key: 'Enter' });
    expect(screen.queryByTestId('review-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('schedule-page')).toBeInTheDocument();
  });

  it('sorts same-day published videos strictly by highest views first in both grid and day panel', async () => {
    const bridge = new InMemoryDesktopBridge();
    const today = getLocalTodayDay();

    const accTt = (await bridge.invoke('create_account', {
      input: { brand: '主品牌', platform: 'TikTok', displayName: 'TT号' },
    })) as { id: string };
    const accBili = (await bridge.invoke('create_account', {
      input: { brand: '主品牌', platform: 'B站', displayName: 'B站号' },
    })) as { id: string };
    const accWx = (await bridge.invoke('create_account', {
      input: { brand: '主品牌', platform: '视频号', displayName: '视频号' },
    })) as { id: string };

    bridge.seedFollowerWorks(accTt.id, [
      {
        id: 'w-tt-low',
        title: '低播视频',
        url: 'https://www.tiktok.com/@a/video/1',
        publishedAt: `${today}T09:00:00Z`,
        fetchedAt: `${today}T12:00:00Z`,
        views: 111,
        likes: 4,
        comments: 0,
        shares: 0,
        collects: 0,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);
    bridge.seedFollowerWorks(accBili.id, [
      {
        id: 'w-bili-top',
        title: '最高播放爆款',
        url: 'https://www.bilibili.com/video/BV1top',
        publishedAt: `${today}T10:00:00Z`,
        fetchedAt: `${today}T12:00:00Z`,
        views: 3030000,
        likes: 98000,
        comments: 1200,
        shares: 500,
        collects: 20000,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);
    bridge.seedFollowerWorks(accWx.id, [
      {
        id: 'w-wx-mid',
        title: '中播视频',
        url: 'https://channels.weixin.qq.com/v/2',
        publishedAt: `${today}T11:00:00Z`,
        fetchedAt: `${today}T12:00:00Z`,
        views: 42900,
        likes: 800,
        comments: 30,
        shares: 10,
        collects: 100,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);

    const snap = bridge.buildWorkspaceSnapshot();
    const cal = buildCalendarData(snap, today.slice(0, 7), null, today);
    const ordered = cal.dayMap.get(today) ?? [];
    expect(ordered.map((e) => e.title)).toEqual(['最高播放爆款', '中播视频', '低播视频']);
  });

  it('Wave 3: computes brand-scoped streak & 5-day gap cadence and schedules unscheduled benchmark ideas via pool click or bench: drag-drop', async () => {
    const bridge = new InMemoryDesktopBridge();
    const today = getLocalTodayDay();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '连更主号', platform: 'B站', displayName: '主号B站' },
    })) as { id: string };

    // Publish in current week, -7d, and -14d -> 3-week publishing streak, 0 scheduled in next 5 days -> gap notice
    bridge.seedFollowerWorks(acc.id, [
      {
        id: 'w-wk-0',
        title: '本周更新',
        url: null,
        publishedAt: `${today}T10:00:00Z`,
        fetchedAt: `${today}T12:00:00Z`,
        views: 12000,
        likes: 500,
        comments: 30,
        shares: 10,
        collects: 80,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'w-wk-1',
        title: '上周更新',
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -7)}T10:00:00Z`,
        fetchedAt: `${today}T12:00:00Z`,
        views: 11000,
        likes: 400,
        comments: 20,
        shares: 8,
        collects: 60,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
      {
        id: 'w-wk-2',
        title: '上上周更新',
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -14)}T10:00:00Z`,
        fetchedAt: `${today}T12:00:00Z`,
        views: 10000,
        likes: 350,
        comments: 15,
        shares: 5,
        collects: 50,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);

    bridge.seedBenchmarkVideos([
      {
        id: 'bv-pool-1',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1pool0001',
        canonicalId: 'BV1pool0001',
        author: '选题作者',
        title: '已拆解待排选题A',
        summaryText: '',
        publishedAt: null,
        views: 50000,
        likes: 2000,
        comments: 100,
        shares: 50,
        collects: 400,
        durationSeconds: 90,
        localVideoFilename: null,
        coverFilename: null,
        playbackUrl: null,
        coverUrl: null,
        fileSizeBytes: null,
        downloadState: 'pending',
        downloadError: null,
        notes: '[00:03] 强反差开场钩子',
        transcript: '',
        aiBreakdown: '',
        sourceBenchmarkAccountId: null,
        addedAt: `${today}T08:00:00Z`,
        updatedAt: `${today}T09:00:00Z`,
      },
      {
        id: 'bv-pool-empty',
        platform: '抖音',
        sourceUrl: 'https://www.douyin.com/video/70001',
        canonicalId: '70001',
        author: '未拆解',
        title: '没写笔记不进储备池',
        summaryText: '',
        publishedAt: null,
        views: null,
        likes: 100,
        comments: 0,
        shares: 0,
        collects: 0,
        durationSeconds: 30,
        localVideoFilename: null,
        coverFilename: null,
        playbackUrl: null,
        coverUrl: null,
        fileSizeBytes: null,
        downloadState: 'pending',
        downloadError: null,
        notes: '',
        transcript: '',
        aiBreakdown: '',
        sourceBenchmarkAccountId: null,
        addedAt: `${today}T08:00:00Z`,
        updatedAt: `${today}T08:00:00Z`,
      },
    ]);

    const snap = bridge.buildWorkspaceSnapshot();
    const cadence = computePublishingCadence(snap, '连更主号', today);
    expect(cadence.streakWeeks).toBe(3);
    expect(cadence.hasFiveDayGap).toBe(true);
    expect(computePublishingCadence(snap, '其他空品牌', today).streakWeeks).toBe(0);

    const ideas = selectUnscheduledBenchmarks(snap);
    expect(ideas).toHaveLength(1);
    expect(ideas[0].videoId).toBe('bv-pool-1');

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('schedule'));

    render(<App />);
    expect(await screen.findByTestId('schedule-streak-pill')).toHaveTextContent('已连续更新 3 周');
    expect(screen.getByTestId('schedule-gap-notice')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-idea-card-bv-pool-1')).toBeInTheDocument();

    // Click "排入当天" on idea card opens prefilled ScheduleModal for selected day
    fireEvent.click(screen.getByTestId('schedule-idea-quick-add-bv-pool-1'));
    const modal = screen.getByTestId('schedule-modal-dialog');
    expect(modal).toHaveAttribute('open');
    expect(
      (screen.getByTestId('schedule-title-input') as HTMLInputElement).value,
    ).toBe('已拆解待排选题A');
    fireEvent.click(within(modal).getByText('取消'));
    await waitFor(() => {
      expect(modal).not.toHaveAttribute('open');
    });

    // Drag-drop `bench:bv-pool-1` onto tomorrow cell -> opens prefilled ScheduleModal for tomorrow -> submit!
    const tomorrow = addDaysToCivilDay(today, 1);
    const targetCell = screen.getByTestId(`calendar-cell-${tomorrow}`);
    fireEvent.drop(targetCell, {
      dataTransfer: {
        getData: (t: string) => (t === 'text/plain' ? 'bench:bv-pool-1' : ''),
      },
    });
    expect(await screen.findByTestId('schedule-modal-dialog')).toHaveAttribute('open');
    expect(
      (screen.getByTestId('schedule-day-input') as HTMLInputElement).value,
    ).toBe(tomorrow);
    fireEvent.click(screen.getByTestId('schedule-modal-submit'));

    await waitFor(() => {
      expect(
        bridge
          .buildWorkspaceSnapshot()
          .publishSchedules.some(
            (s) => s.benchmarkVideoId === 'bv-pool-1' && s.scheduledDay === tomorrow,
          ),
      ).toBe(true);
    });
    // Once scheduled, idea disappears from unscheduled pool & 5-day gap notice clears!
    await waitFor(() => {
      expect(screen.queryByTestId('schedule-idea-card-bv-pool-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('schedule-gap-notice')).not.toBeInTheDocument();
    });
  });

  it('merges cross-platform variants by scheduleId, supports hotspot +1 day shift with Cmd+Z undo, and previews benchmark clip range', async () => {
    expect(stripRedundantPlatformPrefix('YouTube Shorts：效率工作流实测')).toBe(
      '效率工作流实测',
    );
    expect(stripRedundantPlatformPrefix('B站: 深度对比评测')).toBe('深度对比评测');

    const bridge = new InMemoryDesktopBridge();
    const today = getLocalTodayDay();
    const tomorrow = addDaysToCivilDay(today, 1);

    const accB = (await bridge.invoke('create_account', {
      input: { brand: '矩阵号', platform: 'B站', displayName: '主站B' },
    })) as { id: string };
    const accYt = (await bridge.invoke('create_account', {
      input: { brand: '矩阵号', platform: 'YouTube', displayName: '主站YT' },
    })) as { id: string };

    bridge.seedFollowerWorks(accB.id, [
      {
        id: 'pub-b-1',
        title: 'B站：母稿深度横版',
        url: null,
        publishedAt: `${today}T09:00:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: 3200,
        likes: 150,
        comments: 12,
        shares: 4,
        collects: 30,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);
    bridge.seedFollowerWorks(accYt.id, [
      {
        id: 'pub-yt-1',
        title: 'YouTube Shorts：母稿横屏短切',
        url: null,
        publishedAt: `${today}T09:30:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: 4800,
        likes: 220,
        comments: 15,
        shares: 8,
        collects: 40,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      },
    ]);

    bridge.seedBenchmarkVideos([
      {
        id: 'bv-clip-preview',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1clip999',
        canonicalId: 'BV1clip999',
        author: '参照UP',
        title: '切片源视频',
        summaryText: '',
        publishedAt: `${today}T08:00:00Z`,
        durationSeconds: 90,
        views: 10000,
        likes: 400,
        comments: 20,
        collects: 100,
        shares: 15,
        localVideoFilename: 'clip.mp4',
        coverFilename: null,
        playbackUrl: 'blob:http://localhost/clip-src.mp4',
        coverUrl: null,
        fileSizeBytes: 1024,
        downloadState: 'ready',
        downloadError: null,
        notes: '',
        transcript: '[00:12] 这里是关键转折',
        aiBreakdown: '',
        sourceBenchmarkAccountId: null,
        addedAt: `${today}T08:00:00Z`,
        updatedAt: `${today}T08:00:00Z`,
      },
    ]);

    // 1. Multi-platform schedule with differing platformVariants reconciles & merges into ONE master chip
    const masterSched = (await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '矩阵号',
        title: 'B站：母稿深度横版',
        platforms: ['B站', 'YouTube'],
        scheduledDay: today,
        platformVariants: {
          YouTube: 'YouTube Shorts：母稿横屏短切',
        },
        status: '已排期',
      },
    })) as { id: string };
    const reconciledMaster = (await bridge.invoke('reconcile_publish_schedules')) as {
      reconciled: Record<string, Record<string, { workId: string }>>;
    };
    expect(Object.keys(reconciledMaster.reconciled[masterSched.id] ?? {})).toEqual(
      expect.arrayContaining(['B站', 'YouTube']),
    );

    // 2. Scheduled entry with benchmarkClipRange on today (will be shifted to tomorrow by hotspot cut-in)
    const existingSched = (await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '矩阵号',
        title: '常规原排期条目',
        platforms: ['B站'],
        scheduledDay: today,
        benchmarkVideoId: 'bv-clip-preview',
        originType: 'benchmarkClip',
        benchmarkClipRange: [12, 28],
        hookArchetype: '反常识前置',
        status: '已排期',
      },
    })) as { id: string };

    // 3. Triage inbox card for keyboard 'H' hotspot cut-in
    const triageInbox = (await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '矩阵号',
        title: '突发热点快反选题',
        platforms: ['B站'],
        scheduledDay: today,
        originType: 'commentQuestion',
        triageState: 'inbox',
        status: '待写稿',
      },
    })) as { id: string };

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('schedule'));

    render(<App />);
    const cell = await screen.findByTestId(`calendar-cell-${today}`);
    await waitFor(() => {
      expect(cell.querySelectorAll('[data-master-topic="true"]').length).toBe(1);
    });

    // Open Edit modal on existingSched -> verify clip range badge + toggle video player preview
    fireEvent.click(await screen.findByTestId(`edit-schedule-${existingSched.id}`));
    expect(await screen.findByTestId('schedule-clip-anchor-field')).toHaveTextContent('00:12');
    fireEvent.click(screen.getByTestId('schedule-clip-preview-btn'));
    expect(await screen.findByTestId('schedule-clip-preview-player')).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('schedule-modal-dialog')).getByText('取消'));

    // Trigger keyboard 'h' hotspot cut-in on triage card -> today's scheduled shifts to tomorrow -> Cmd+Z restores!
    const triageCard = await screen.findByTestId(`schedule-triage-card-${triageInbox.id}`);
    fireEvent.keyDown(triageCard, { key: 'h' });

    await waitFor(() => {
      const snap = bridge.buildWorkspaceSnapshot().publishSchedules;
      expect(snap.find((s) => s.id === triageInbox.id)?.triageState).toBe('scheduled');
      expect(snap.find((s) => s.id === triageInbox.id)?.scheduledDay).toBe(today);
      expect(snap.find((s) => s.id === existingSched.id)?.scheduledDay).toBe(tomorrow);
    });

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() => {
      const snap = bridge.buildWorkspaceSnapshot().publishSchedules;
      expect(snap.find((s) => s.id === triageInbox.id)?.triageState).toBe('inbox');
      expect(snap.find((s) => s.id === existingSched.id)?.scheduledDay).toBe(today);
    });
  });

  it('excludes triage inbox/evergreen from calendar cells & executes hotspot cut-in + undo via single-transaction IPC', async () => {
    const bridge = new InMemoryDesktopBridge();
    await bridge.invoke('create_account', {
      input: { brand: '单事务号', platform: 'B站', displayName: '单事务B站' },
    });
    const today = getLocalTodayDay();
    const tomorrow = addDaysToCivilDay(today, 1);

    const regular = (await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '单事务号',
        title: '原排期作品',
        platforms: ['B站'],
        scheduledDay: today,
        status: '已排期',
        triageState: 'scheduled',
      },
    })) as { id: string };

    const inboxHidden = (await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '单事务号',
        title: '储备收件箱不占日历格',
        platforms: ['B站'],
        scheduledDay: today,
        status: '已排期',
        triageState: 'inbox',
      },
    })) as { id: string };

    const evergreenHidden = (await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '单事务号',
        title: '常青储备不占日历格',
        platforms: ['B站'],
        scheduledDay: today,
        status: '已排期',
        triageState: 'evergreen',
      },
    })) as { id: string };

    const invokeSpy = vi.spyOn(bridge, 'invoke');
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('schedule'));

    render(<App />);
    const cell = await screen.findByTestId(`calendar-cell-${today}`);
    await waitFor(() => {
      expect(cell).toHaveTextContent('原排期作品');
    });
    expect(cell).not.toHaveTextContent('储备收件箱不占日历格');
    expect(cell).not.toHaveTextContent('常青储备不占日历格');
    expect(screen.queryByTestId(`edit-schedule-${inboxHidden.id}`)).toBeNull();
    expect(screen.queryByTestId(`edit-schedule-${evergreenHidden.id}`)).toBeNull();

    invokeSpy.mockClear();
    const card = await screen.findByTestId(`schedule-triage-card-${inboxHidden.id}`);
    fireEvent.keyDown(card, { key: 'h' });

    await waitFor(() => {
      const prioritizeCalls = invokeSpy.mock.calls.filter(([cmd]) => cmd === 'prioritize_publish_schedule');
      expect(prioritizeCalls).toHaveLength(1);
      expect(
        bridge.buildWorkspaceSnapshot().publishSchedules.find((s) => s.id === regular.id)?.scheduledDay,
      ).toBe(tomorrow);
    });
    const updateCalls = invokeSpy.mock.calls.filter(([cmd]) => cmd === 'update_publish_schedule');
    expect(updateCalls).toHaveLength(0);

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() => {
      const restoreCalls = invokeSpy.mock.calls.filter(([cmd]) => cmd === 'restore_publish_schedules_batch');
      expect(restoreCalls).toHaveLength(1);
      expect(
        bridge.buildWorkspaceSnapshot().publishSchedules.find((s) => s.id === regular.id)?.scheduledDay,
      ).toBe(today);
    });
  });
});

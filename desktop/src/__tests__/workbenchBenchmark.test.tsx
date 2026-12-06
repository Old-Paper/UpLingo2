import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../api';
import App from '../App';
import { isSafeLocalThumbnailSrc } from '../components/benchmark/BenchmarkVideoStage';
import { parseAiModules } from '../components/benchmark/BenchmarkStudyWorkspace';
import { getLocalTodayDay, addDaysToCivilDay } from '../domain/followerTrends';
import { PREFERENCE_KEYS } from '../state/preferences';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

async function setupBenchmarkWorkspace() {
  const bridge = new InMemoryDesktopBridge();
  const today = getLocalTodayDay();
  const oldDate = `${addDaysToCivilDay(today, -3)}T10:00:00Z`;

  // Own account with 3+ mature works so blogger median comparison works
  const ownAcc = (await bridge.invoke('create_account', {
    input: { brand: '主品牌', platform: 'B站', displayName: '我方B站号' },
  })) as { id: string };
  await bridge.invoke('bind_account', {
    input: { id: ownAcc.id, platform: 'B站', remoteId: '88812345' },
  });
  bridge.seedFollowerWorks(ownAcc.id, [
    {
      id: 'own-1',
      title: '己方作品1',
      url: null,
      publishedAt: oldDate,
      fetchedAt: `${today}T09:00:00Z`,
      views: 10000,
      likes: 400,
      comments: 30,
      shares: 10,
      collects: 50,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
    {
      id: 'own-2',
      title: '己方作品2',
      url: null,
      publishedAt: oldDate,
      fetchedAt: `${today}T09:00:00Z`,
      views: 12000,
      likes: 450,
      comments: 35,
      shares: 12,
      collects: 60,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
    {
      id: 'own-3',
      title: '己方作品3',
      url: null,
      publishedAt: oldDate,
      fetchedAt: `${today}T09:00:00Z`,
      views: 15000,
      likes: 500,
      comments: 40,
      shares: 15,
      collects: 70,
      previousValues: null,
      pageIndex: 0,
      coverUrl: null,
    },
  ]);

  await bridge.invoke('save_credentials', {
    input: { monidApiKey: { action: 'set', value: 'monid_live_mock_placeholder_0001' } },
  });

  window.__INCHWISE_MOCK_BRIDGE__ = bridge;
  localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
  localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('benchmarks'));

  return { bridge, ownAcc };
}

describe('FI-14c BenchmarkPage, BenchmarkAccountModal & Cross-Page Schedule Prefill', () => {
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

  it('parses link, shows download progress & cancellation, plays Range video, inserts ⌘T timecode, runs ASR/AI, and converts to schedule', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    bridge.setBenchmarkDownloadMode('pending');

    render(<App />);
    expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();

    // Quick add link -> starts pending download -> cancel -> retry instant
    fireEvent.change(screen.getByTestId('benchmark-quick-link-input'), {
      target: { value: 'https://www.bilibili.com/video/BV1xx411c7mD' },
    });
    fireEvent.click(screen.getByTestId('benchmark-quick-add-btn'));

    expect(await screen.findByTestId('benchmark-downloading-strip')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('benchmark-cancel-download-btn'));
    expect(await screen.findByTestId('benchmark-pending-strip')).toBeInTheDocument();

    // Switch to instant download and download video
    bridge.setBenchmarkDownloadMode('instant');
    fireEvent.click(screen.getByTestId('benchmark-download-btn'));

    const player = (await screen.findByTestId('benchmark-video-player')) as HTMLVideoElement;
    expect(player).toHaveAttribute(
      'src',
      expect.stringContaining('inchwise-media://localhost/benchmarks/videos/'),
    );

    // Speed 1.5× (via dropdown) & ±3s seek & ⌘T timecode insertion
    // The video stage can be remounted by a late state update, so a single click on a
    // detached trigger would be a no-op. Retry until the popover really opens.
    await waitFor(() => {
      if (!screen.queryByTestId('benchmark-speed-1.5')) {
        fireEvent.click(screen.getByTestId('benchmark-speed-trigger'));
      }
      expect(screen.getByTestId('benchmark-speed-1.5')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('benchmark-speed-1.5'));
    expect(screen.getByTestId('benchmark-speed-trigger')).toHaveTextContent('1.5×');
    fireEvent.click(screen.getByTestId('benchmark-seek-forward'));
    fireEvent.click(screen.getByTestId('benchmark-seek-forward'));
    expect(screen.getByTestId('benchmark-clock')).toHaveTextContent('00:06');

    fireEvent.keyDown(window, { key: 't', metaKey: true });
    const notesArea = screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement;
    expect(notesArea.value).toContain('[00:06]');

    // Click timestamp pill to seek & preserve up to 16 chars without 6-char mid-word guillotine
    fireEvent.change(notesArea, {
      target: { value: '[00:06] 反常识开场提问直击痛点留人' },
    });
    const pill = screen.getByTestId('timestamp-pill-00:06');
    expect(pill).toHaveTextContent('▶ 00:06');
    expect(pill).toHaveAttribute('title', expect.stringContaining('反常识开场提问直击痛点留人'));
    fireEvent.click(pill);

    // Wait 800ms autosave using blur or fake timers
    fireEvent.blur(notesArea);
    await waitFor(() => {
      expect(screen.getByTestId('benchmark-notes-save-status')).toHaveTextContent('已保存 ✓');
    });

    // ASR & AI tabs: missing AI key shows KeySetupPrompt; configuring unlocks both
    fireEvent.click(screen.getByTestId('study-tab-transcript'));
    expect(screen.getByTestId('benchmark-asr-key-prompt')).toBeInTheDocument();

    await bridge.invoke('save_credentials', {
      input: { aiApiKey: { action: 'set', value: 'sk-bench-ai-1234' } },
    });

    fireEvent.click(screen.getByTestId('benchmark-transcribe-btn'));
    expect(await screen.findByTestId('benchmark-transcript-text')).toHaveTextContent(
      '为什么大多数人拍短视频前 3 秒就划走了',
    );

    fireEvent.click(screen.getByTestId('study-tab-ai'));
    fireEvent.click(screen.getByTestId('benchmark-ai-analyze-btn'));
    expect(await screen.findByTestId('benchmark-ai-breakdown-text')).toHaveTextContent(
      '1. 前 3 秒钩子与留人机制',
    );

    // Delete local file (via overflow menu) keeps notes & transcript
    fireEvent.click(screen.getByTestId('benchmark-more-menu-btn'));
    fireEvent.click(screen.getByTestId('benchmark-remove-local-btn'));
    fireEvent.click(screen.getByTestId('benchmark-confirm-remove-local-btn'));
    expect(await screen.findByTestId('benchmark-pending-strip')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('study-tab-notes'));
    expect((screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement).value).toContain(
      '[00:06]',
    );

    // Cross-page "转为排期选题" -> navigates to SchedulePage & auto-opens prefilled ScheduleModal
    fireEvent.click(screen.getByTestId('benchmark-convert-schedule-btn'));
    expect(await screen.findByTestId('schedule-page')).toBeInTheDocument();
    const schedDialog = await screen.findByTestId('schedule-modal-dialog');
    expect(schedDialog).toHaveAttribute('open');
    expect((screen.getByTestId('schedule-notes-input') as HTMLTextAreaElement).value).toContain(
      '【拉片笔记】',
    );
    expect((screen.getByTestId('schedule-notes-input') as HTMLTextAreaElement).value).toContain(
      '【AI 结构拆解】',
    );

    fireEvent.click(screen.getByTestId('schedule-modal-submit'));
    await waitFor(() => {
      expect(schedDialog).not.toHaveAttribute('open');
    });
    expect(
      bridge.buildWorkspaceSnapshot().publishSchedules.some((s) => Boolean(s.benchmarkVideoId)),
    ).toBe(true);
  });

  it('supports local import after failed download, multi-video blob retention, ⌘T guard without ready video, and duration-clamped seeks', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    const today = getLocalTodayDay();

    // Unknown domain must reject cleanly like Rust
    await expect(
      bridge.invoke('parse_benchmark_video_link', { input: 'https://unknown-site.example.org/foo' }),
    ).rejects.toThrow(/未识别到受支持的视频链接/);

    bridge.seedBenchmarkVideos([
      {
        id: 'bv-failed',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1fail00001',
        canonicalId: 'BV1fail00001',
        author: '博主A',
        title: '下载失败后本地导入测试',
        summaryText: '',
        publishedAt: null,
        views: 5000,
        likes: 200,
        comments: 10,
        shares: 5,
        collects: 20,
        durationSeconds: 92,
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
      {
        id: 'bv-second',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1sec000002',
        canonicalId: 'BV1sec000002',
        author: '博主B',
        title: '第二个对标视频',
        summaryText: '',
        publishedAt: null,
        views: 8000,
        likes: 300,
        comments: 15,
        shares: 8,
        collects: 30,
        durationSeconds: 60,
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
        addedAt: `${today}T07:00:00Z`,
        updatedAt: `${today}T07:00:00Z`,
      },
    ]);

    const createObjSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementationOnce(() => 'blob:bench-1')
      .mockImplementationOnce(() => 'blob:bench-2');
    const revokeObjSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      render(<App />);
      expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();

      // ⌘T must NOT insert timestamp when video is not ready
      fireEvent.keyDown(window, { key: 't', metaKey: true });
      expect((screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement).value).toBe('');

      // Simulate failed download event in downloadProgressMap
      bridge.emit('media://download-progress', {
        videoId: 'bv-failed',
        fraction: 0,
        stageText: '下载失败',
        state: 'failed',
        error: '模拟下载超时',
      });
      expect(await screen.findByTestId('benchmark-failed-strip')).toBeInTheDocument();

      // Import local video -> must clear stale failed progress and mount playable player
      fireEvent.change(screen.getByTestId('benchmark-local-file-input'), {
        target: { files: [new File(['v1'], 'local-1.mp4', { type: 'video/mp4' })] },
      });
      const player1 = (await screen.findByTestId('benchmark-video-player')) as HTMLVideoElement;
      expect(player1).toHaveAttribute('src', 'blob:bench-1');

      // Timecode pill past duration (92s) must clamp to 92s
      fireEvent.change(screen.getByTestId('benchmark-notes-textarea'), {
        target: { value: '[05:00] 超出时长时间码' },
      });
      fireEvent.click(await screen.findByTestId('timestamp-pill-05:00'));
      expect(player1.currentTime).toBeLessThanOrEqual(92);

      // Switch to second video and attach second local file -> blob:bench-1 must NOT be revoked
      fireEvent.click(screen.getByTestId('benchmark-video-row-bv-second'));
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('第二个对标视频');
      });
      fireEvent.change(screen.getByTestId('benchmark-local-file-input'), {
        target: { files: [new File(['v2'], 'local-2.mp4', { type: 'video/mp4' })] },
      });
      const player2 = (await screen.findByTestId('benchmark-video-player')) as HTMLVideoElement;
      expect(player2).toHaveAttribute('src', 'blob:bench-2');
      expect(revokeObjSpy).not.toHaveBeenCalledWith('blob:bench-1');

      // Switch back to bv-failed -> blob:bench-1 still works
      fireEvent.click(screen.getByTestId('benchmark-video-row-bv-failed'));
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-player')).toHaveAttribute('src', 'blob:bench-1');
      });
    } finally {
      createObjSpy.mockRestore();
      revokeObjSpy.mockRestore();
    }
  });

  it('scopes ASR transcribing & AI errors per video.id, flushes on unmount/filter, and aborts video switch on failed save', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    const today = getLocalTodayDay();
    await bridge.invoke('save_credentials', {
      input: { aiApiKey: { action: 'set', value: 'sk-bench-scope-1234' } },
    });
    bridge.seedBenchmarkVideos([
      {
        id: 'bv-asr-1',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1asr000001',
        canonicalId: 'BV1asr000001',
        author: 'UP1',
        title: 'ASR 视频一',
        summaryText: '',
        publishedAt: null,
        views: 1000,
        likes: 50,
        comments: 2,
        shares: 1,
        collects: 3,
        durationSeconds: 45,
        localVideoFilename: 'bv-asr-1.mp4',
        coverFilename: null,
        playbackUrl: 'inchwise-media://localhost/benchmarks/videos/bv-asr-1.mp4',
        coverUrl: null,
        fileSizeBytes: 1024,
        downloadState: 'ready',
        downloadError: null,
        notes: '',
        transcript: '',
        aiBreakdown: '',
        sourceBenchmarkAccountId: null,
        addedAt: `${today}T09:00:00Z`,
        updatedAt: `${today}T09:00:00Z`,
      },
      {
        id: 'bv-asr-2',
        platform: '抖音',
        sourceUrl: 'https://www.douyin.com/video/7000000000000002',
        canonicalId: '7000000000000002',
        author: 'UP2',
        title: 'ASR 视频二',
        summaryText: '',
        publishedAt: null,
        views: null,
        likes: 300,
        comments: 5,
        shares: 2,
        collects: 10,
        durationSeconds: 30,
        localVideoFilename: 'bv-asr-2.mp4',
        coverFilename: null,
        playbackUrl: 'inchwise-media://localhost/benchmarks/videos/bv-asr-2.mp4',
        coverUrl: null,
        fileSizeBytes: 1024,
        downloadState: 'ready',
        downloadError: null,
        notes: '',
        transcript: '',
        aiBreakdown: '',
        sourceBenchmarkAccountId: null,
        addedAt: `${today}T08:00:00Z`,
        updatedAt: `${today}T08:00:00Z`,
      },
    ]);
    bridge.setBenchmarkTranscribeMode('pending');

    const { unmount } = render(<App />);
    expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();

    // Start pending ASR on Video 1, switch to Video 2 -> Video 2 must NOT show 取消转写
    fireEvent.click(screen.getByTestId('study-tab-transcript'));
    fireEvent.click(screen.getByTestId('benchmark-transcribe-btn'));
    expect(await screen.findByTestId('benchmark-cancel-transcribe-btn')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('benchmark-video-row-bv-asr-2'));
    await waitFor(() => {
      expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('ASR 视频二');
    });
    expect(screen.queryByTestId('benchmark-cancel-transcribe-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('benchmark-transcribe-btn')).toBeInTheDocument();

    // Switch back to Video 1 -> Video 1 still shows 取消转写; cancel it cleanly
    fireEvent.click(screen.getByTestId('benchmark-video-row-bv-asr-1'));
    expect(await screen.findByTestId('benchmark-cancel-transcribe-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('benchmark-cancel-transcribe-btn'));

    // Failing update_benchmark_video must abort video switch and keep unsaved notes
    fireEvent.click(screen.getByTestId('study-tab-notes'));
    fireEvent.change(screen.getByTestId('benchmark-notes-textarea'), {
      target: { value: '保存失败时不可丢弃' },
    });
    const origInvoke = bridge.invoke.bind(bridge);
    const invokeSpy = vi.spyOn(bridge, 'invoke').mockImplementation(async (cmd, args) => {
      if (cmd === 'update_benchmark_video') {
        throw new Error('模拟写入失败');
      }
      return origInvoke(cmd, args);
    });

    fireEvent.click(screen.getByTestId('benchmark-video-row-bv-asr-2'));
    await waitFor(() => {
      expect(screen.getByTestId('benchmark-notes-save-status')).toHaveTextContent('没有保存成功');
    });
    expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('ASR 视频一');
    expect((screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement).value).toBe(
      '保存失败时不可丢弃',
    );
    invokeSpy.mockRestore();

    // Filter switch before 800ms must flush Video 1 notes
    fireEvent.change(screen.getByTestId('benchmark-platform-filter'), {
      target: { value: '抖音' },
    });
    await waitFor(() => {
      expect(
        bridge.buildWorkspaceSnapshot().benchmarkVideos.find((v) => v.id === 'bv-asr-1')?.notes,
      ).toBe('保存失败时不可丢弃');
    });

    // Unmount before 800ms must flush Video 2 notes
    await waitFor(() => {
      expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('ASR 视频二');
    });
    fireEvent.change(screen.getByTestId('benchmark-notes-textarea'), {
      target: { value: '卸载前同步落盘' },
    });
    unmount();
    await waitFor(() => {
      expect(
        bridge.buildWorkspaceSnapshot().benchmarkVideos.find((v) => v.id === 'bv-asr-2')?.notes,
      ).toBe('卸载前同步落盘');
    });
  });

  it('adds benchmark blogger with own-account guard, refreshes stats/median comparison, and downloads study work', async () => {
    await setupBenchmarkWorkspace();
    render(<App />);

    expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('benchmark-tab-bloggers'));

    // Open modal & test own-account guard
    fireEvent.click(screen.getByTestId('benchmark-add-blogger-btn'));
    expect(screen.getByTestId('benchmark-account-modal')).toHaveAttribute('open');

    fireEvent.change(screen.getByTestId('benchmark-account-input'), {
      target: { value: 'https://space.bilibili.com/88812345' },
    });
    fireEvent.change(screen.getByTestId('benchmark-account-platform-select'), {
      target: { value: 'B站' },
    });
    fireEvent.click(screen.getByTestId('benchmark-account-submit'));
    expect(await screen.findByTestId('benchmark-account-error')).toHaveTextContent(
      '这是你自己的账号，不用加成对标。',
    );

    // Direct numeric UID parse test
    fireEvent.change(screen.getByTestId('benchmark-account-input'), {
      target: { value: 'https://space.bilibili.com/98765432' },
    });
    expect(await screen.findByTestId('benchmark-direct-parsed-hint')).toHaveTextContent(
      '已本地识别：B站 · 98765432',
    );
    fireEvent.change(screen.getByTestId('benchmark-account-name-input'), {
      target: { value: '标杆UP主' },
    });
    fireEvent.click(screen.getByTestId('benchmark-account-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('benchmark-account-modal')).not.toHaveAttribute('open');
    });

    // Blogger detail shows refreshed stats & own-median comparison & recent works
    expect(await screen.findByTestId('benchmark-blogger-detail')).toBeInTheDocument();
    expect(await screen.findByTestId('blogger-stats-line')).toHaveTextContent('粉丝 4.8万');
    expect(await screen.findByTestId('blogger-median-comparison')).toHaveTextContent('是你的');

    // One-click 下载拉片 -> switches to 拉片库 & shows 去拉片 on blogger page
    const dlBtns = await screen.findAllByText('下载拉片');
    fireEvent.click(dlBtns[0]);
    expect(await screen.findByTestId('benchmark-video-detail')).toBeInTheDocument();
  });

  it('refuses to invent a placeholder link when a blogger work has no resolvable URL', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    const blogger = (await bridge.invoke('add_benchmark_account', {
      input: {
        platform: 'B站',
        binding: '98765001',
        name: '无链接博主',
        url: 'https://space.bilibili.com/98765001',
      },
    })) as { id: string };
    bridge.seedBenchmarkWorks(blogger.id, {
      fetchedAt: '2026-12-01T09:00:00Z',
      works: [
        {
          id: 'work-without-url',
          title: '没有原链接的作品',
          url: null,
          publishedAt: '2026-11-20T10:00:00Z',
          fetchedAt: '2026-12-01T09:00:00Z',
          views: 12000,
          likes: 300,
          comments: 12,
          shares: 4,
          collects: 30,
          previousValues: null,
          pageIndex: 0,
          coverUrl: null,
        },
      ],
    });

    render(<App />);
    expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('benchmark-tab-bloggers'));
    fireEvent.click(await screen.findByTestId(`benchmark-blogger-row-${blogger.id}`));

    const downloadBtn = await screen.findByTestId('blogger-download-study-work-without-url');
    fireEvent.click(downloadBtn);

    // The entry must not be created with a fabricated `https://example.com/...` source URL: the
    // backend link parser rejects any host it does not recognise, so such an entry could never be
    // downloaded and would just sit in 拉片库 as a permanent failure.
    expect(await screen.findByTestId('blogger-error')).toHaveTextContent('没有可用的原链接');
    expect(bridge.buildWorkspaceSnapshot().benchmarkVideos).toHaveLength(0);
    expect(screen.getByTestId('blogger-download-study-work-without-url')).toBeInTheDocument();
  });

  it('aborts quick-add video switch on failed notes flush, resets filter retry latch on clear, and preserves active blob URL when replace fails', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    const today = getLocalTodayDay();
    bridge.seedBenchmarkVideos([
      {
        id: 'bv-b1',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1keep00001',
        canonicalId: 'BV1keep00001',
        author: '博主1',
        title: '原视频1',
        summaryText: '',
        publishedAt: null,
        views: 2000,
        likes: 80,
        comments: 5,
        shares: 2,
        collects: 10,
        durationSeconds: 40,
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
        addedAt: `${today}T09:00:00Z`,
        updatedAt: `${today}T09:00:00Z`,
      },
      {
        id: 'bv-d1',
        platform: '抖音',
        sourceUrl: 'https://www.douyin.com/video/7000000000000099',
        canonicalId: '7000000000000099',
        author: '博主2',
        title: '目标抖音视频',
        summaryText: '',
        publishedAt: null,
        views: 5000,
        likes: 200,
        comments: 10,
        shares: 4,
        collects: 15,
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

    const createObjSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementationOnce(() => 'blob:safe-1')
      .mockImplementationOnce(() => 'blob:safe-2');
    const revokeObjSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    let failUpdate = false;
    let failAttach = false;
    const origInvoke = bridge.invoke.bind(bridge);
    const invokeSpy = vi.spyOn(bridge, 'invoke').mockImplementation(async (cmd, args) => {
      if (cmd === 'update_benchmark_video' && failUpdate) {
        throw new Error('模拟笔记保存失败');
      }
      if (cmd === 'attach_local_benchmark_video' && failAttach) {
        throw new Error('不支持的文件格式');
      }
      return origInvoke(cmd, args);
    });

    try {
      render(<App />);
      expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();
      expect(await screen.findByTestId('benchmark-video-title')).toHaveTextContent('原视频1');

      // Attach working blob:safe-1 first, then fail replacement -> blob:safe-1 must NOT be revoked
      const fileInput = screen.getByTestId('benchmark-local-file-input');
      fireEvent.change(fileInput, {
        target: { files: [new File(['good'], 'good.mp4', { type: 'video/mp4' })] },
      });
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-player')).toHaveAttribute('src', 'blob:safe-1');
      });

      failAttach = true;
      fireEvent.change(fileInput, {
        target: { files: [new File(['bad'], 'bad.exe', { type: 'application/octet-stream' })] },
      });
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-stage')).toHaveTextContent('不支持的文件格式');
      });
      expect(revokeObjSpy).not.toHaveBeenCalledWith('blob:safe-1');
      expect(screen.getByTestId('benchmark-video-player')).toHaveAttribute('src', 'blob:safe-1');
      failAttach = false;

      // Edit notes, make update_benchmark_video fail, then submit quick-add link -> must abort switching & keep notes
      fireEvent.change(screen.getByTestId('benchmark-notes-textarea'), {
        target: { value: '绝不能丢的笔记' },
      });
      failUpdate = true;

      fireEvent.change(screen.getByTestId('benchmark-quick-link-input'), {
        target: { value: 'https://www.bilibili.com/video/BV302000001' },
      });
      fireEvent.submit(screen.getByTestId('benchmark-quick-link-form'));

      await waitFor(() => {
        expect(screen.getByTestId('benchmark-notes-save-status')).toHaveTextContent('没有保存成功');
      });
      expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('原视频1');
      expect((screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement).value).toBe(
        '绝不能丢的笔记',
      );

      // Filter to 抖音 while failing -> aborted & latched; clear filter to 全部平台, recover backend, re-filter 抖音 -> flushes & switches without re-editing
      const platformFilter = screen.getByTestId('benchmark-platform-filter');
      fireEvent.change(platformFilter, { target: { value: '抖音' } });
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('原视频1');
      });

      fireEvent.change(platformFilter, { target: { value: '全部平台' } });
      failUpdate = false;
      fireEvent.change(platformFilter, { target: { value: '抖音' } });

      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('目标抖音视频');
      });
      expect(
        bridge.buildWorkspaceSnapshot().benchmarkVideos.find((v) => v.id === 'bv-b1')?.notes,
      ).toBe('绝不能丢的笔记');
    } finally {
      invokeSpy.mockRestore();
      createObjSpy.mockRestore();
      revokeObjSpy.mockRestore();
    }
  });

  it('evicts least-recently-used blob URL after revisiting video #1 when exceeding 8 cached blobs, and blocks cross-account replaceSnapshotId', async () => {
    const { bridge, ownAcc } = await setupBenchmarkWorkspace();
    const today = getLocalTodayDay();

    // Cross-account replaceSnapshotId must reject without deleting the other account's snapshot
    const otherAcc = (await bridge.invoke('create_account', {
      input: { brand: '副品牌', platform: '抖音', displayName: '副号抖音' },
    })) as { id: string };
    const snapOther = (await bridge.invoke('record_account_snapshot', {
      input: { accountId: otherAcc.id, date: today, followers: 5000, source: 'manual' },
    })) as { snapshot: { id: string } };
    await expect(
      bridge.invoke('record_account_snapshot', {
        input: {
          accountId: ownAcc.id,
          date: today,
          followers: 12000,
          source: 'manual',
          replaceSnapshotId: snapOther.snapshot.id,
        },
      }),
    ).rejects.toThrow(/不属于当前账号/);
    expect(
      bridge.buildWorkspaceSnapshot().accountSnapshots.some((s) => s.id === snapOther.snapshot.id),
    ).toBe(true);

    // Seed 9 benchmark videos to test bounded LRU (cap = 8) with touch-on-read
    const videos = Array.from({ length: 9 }, (_, i) => ({
      id: `bv-lru-${i + 1}`,
      platform: 'B站',
      sourceUrl: `https://www.bilibili.com/video/BV1lru00000${i + 1}`,
      canonicalId: `BV1lru00000${i + 1}`,
      author: 'UP',
      title: `LRU测试视频${i + 1}`,
      summaryText: '',
      publishedAt: null,
      views: 1000,
      likes: 10,
      comments: 1,
      shares: 0,
      collects: 0,
      durationSeconds: 30,
      localVideoFilename: null,
      coverFilename: null,
      playbackUrl: null,
      coverUrl: null,
      fileSizeBytes: null,
      downloadState: 'pending' as const,
      downloadError: null,
      notes: '',
      transcript: '',
      aiBreakdown: '',
      sourceBenchmarkAccountId: null,
      addedAt: `${today}T09:0${8 - i}:00Z`,
      updatedAt: `${today}T09:0${8 - i}:00Z`,
    }));
    bridge.seedBenchmarkVideos(videos);

    let seq = 0;
    const createObjSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:lru-${++seq}`);
    const revokeObjSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      render(<App />);
      expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();

      // Attach local videos 1..8
      for (let i = 1; i <= 8; i++) {
        fireEvent.click(screen.getByTestId(`benchmark-video-row-bv-lru-${i}`));
        await waitFor(() => {
          expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent(`LRU测试视频${i}`);
        });
        fireEvent.change(screen.getByTestId('benchmark-local-file-input'), {
          target: { files: [new File([`v${i}`], `lru-${i}.mp4`, { type: 'video/mp4' })] },
        });
        await waitFor(() => {
          expect(screen.getByTestId('benchmark-video-player')).toHaveAttribute('src', `blob:lru-${i}`);
        });
      }
      expect(revokeObjSpy).not.toHaveBeenCalled();

      // Revisit video #1 -> refreshes LRU recency so #2 is now the oldest
      fireEvent.click(screen.getByTestId('benchmark-video-row-bv-lru-1'));
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-player')).toHaveAttribute('src', 'blob:lru-1');
      });

      // Attach video #9 -> must evict blob:lru-2 (NOT blob:lru-1!)
      fireEvent.click(screen.getByTestId('benchmark-video-row-bv-lru-9'));
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-title')).toHaveTextContent('LRU测试视频9');
      });
      fireEvent.change(screen.getByTestId('benchmark-local-file-input'), {
        target: { files: [new File(['v9'], 'lru-9.mp4', { type: 'video/mp4' })] },
      });
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-video-player')).toHaveAttribute('src', 'blob:lru-9');
      });

      expect(revokeObjSpy).toHaveBeenCalledWith('blob:lru-2');
      expect(revokeObjSpy).not.toHaveBeenCalledWith('blob:lru-1');
    } finally {
      createObjSpy.mockRestore();
      revokeObjSpy.mockRestore();
    }
  });

  it('Wave 2: parses AI [mm:ss-mm:ss] anchors excluding module 5, validates safe thumb protocols, shows scrubber hover popover, and supports transcript auto-follow & selection toolbar', async () => {
    // 1. Safe thumbnail protocol guard (macOS + Windows + blob only; remote http(s) rejected)
    expect(isSafeLocalThumbnailSrc('inchwise-media://localhost/benchmarks/a.mp4')).toBe(true);
    expect(isSafeLocalThumbnailSrc('http://inchwise-media.localhost/benchmarks/a.mp4')).toBe(true);
    expect(isSafeLocalThumbnailSrc('https://inchwise-media.localhost/benchmarks/a.mp4')).toBe(true);
    expect(isSafeLocalThumbnailSrc('blob:http://localhost/1234')).toBe(true);
    expect(isSafeLocalThumbnailSrc('https://cdn.example.com/video.mp4')).toBe(false);

    // 2. AI module time-anchor parser excludes module 5 checklist from timeline bands
    const breakdown = [
      '1. 前 3 秒钩子与留人机制 [00:00-00:05]\n反常识数据切入',
      '2. 内容结构与节奏脉络 [00:05-00:35]\n三段式拆解',
      '3. 情绪转折与表达亮点 [00:35-00:50]\n反转案例',
      '4. 互动引导与转化设计 [00:50-01:00]\n二选一互动',
      '5. 可迁移借鉴清单（3 条具体可执行动作）\n- 开头直切结论',
    ].join('\n\n');
    const modules = parseAiModules(breakdown);
    expect(modules).toHaveLength(5);
    expect(modules[0].startSeconds).toBe(0);
    expect(modules[0].endSeconds).toBe(5);
    expect(modules[0].isTimelineBand).toBe(true);
    expect(modules[4].isTimelineBand).toBe(false);

    // 3. UI check: timeline bands have only 4 segments (module 5 excluded), hover popover magnet-snaps to note pin, auto-follow toggle + user pause
    const { bridge } = await setupBenchmarkWorkspace();
    bridge.seedBenchmarkVideos([
      {
        id: 'bv-w2',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1w2test01',
        canonicalId: 'BV1w2test01',
        author: '拉片导师',
        title: 'Wave2拉片互动验证',
        summaryText: '',
        publishedAt: null,
        views: 20000,
        likes: 1000,
        comments: 80,
        shares: 25,
        collects: 150,
        durationSeconds: 60,
        coverFilename: null,
        coverUrl: null,
        localVideoFilename: 'bv-w2.mp4',
        playbackUrl: 'inchwise-media://localhost/benchmarks/videos/bv-w2.mp4',
        fileSizeBytes: 1024 * 1024,
        downloadState: 'ready',
        downloadError: null,
        notes: '[00:15] 关键转折钩子打点',
        transcript: '[00:00] 第一句开场钩子非常抓人\n[00:15] 第二句进入核心方法拆解',
        aiBreakdown: breakdown,
        sourceBenchmarkAccountId: null,
        addedAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-01T10:00:00Z',
      },
    ]);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    const bands = await screen.findByTestId('benchmark-ai-bands');
    expect(bands.querySelectorAll('button')).toHaveLength(4);
    await screen.findByTestId('timeline-pin-00:15');

    // Trigger pointerMove at 25% of 60s = 15s -> magnet-snaps to [00:15] pin
    const scrubber = screen.getByTestId('benchmark-timeline-scrubber');
    vi.spyOn(scrubber, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 20,
      width: 400,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    fireEvent.pointerMove(scrubber, { clientX: 100, clientY: 10 });
    const popover = await screen.findByTestId('benchmark-scrubber-hover-popover');
    expect(popover).toHaveTextContent('00:15');
    expect(popover).toHaveTextContent('关键转折钩子打点');

    // Switch to transcript tab -> toggle auto-follow & verify user wheel pauses follow
    fireEvent.click(screen.getByTestId('study-tab-transcript'));
    const followToggle = await screen.findByTestId('transcript-auto-follow-toggle');
    expect(followToggle).toHaveAttribute('aria-pressed', 'true');
    const transcriptList = screen.getByTestId('benchmark-transcript-text');
    fireEvent.wheel(transcriptList);
    expect(await screen.findByTestId('transcript-jump-active-btn')).toBeInTheDocument();

    // Verify selection floating toolbar (+ 记入笔记 in-place without switching tab, and Esc dismissal)
    const firstBody = transcriptList.querySelector('.wb-transcript-line-body')!;
    const mockSel = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: firstBody.firstChild ?? firstBody,
      focusNode: firstBody.firstChild ?? firstBody,
      toString: () => '开场钩子非常抓人',
      getRangeAt: () => ({
        getBoundingClientRect: () => ({
          left: 120,
          top: 200,
          right: 260,
          bottom: 220,
          width: 140,
          height: 20,
        }),
      }),
      removeAllRanges: vi.fn(),
    };
    const selSpy = vi.spyOn(window, 'getSelection').mockReturnValue(mockSel as unknown as Selection);
    try {
      fireEvent.mouseUp(transcriptList);
      expect(await screen.findByTestId('transcript-selection-toolbar')).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByTestId('transcript-selection-toolbar')).not.toBeInTheDocument();
      });

      // Re-open and click "+ 记入笔记" -> stays on transcript tab & appends to notes!
      fireEvent.mouseUp(transcriptList);
      fireEvent.click(await screen.findByTestId('selection-quote-to-notes-btn'));
      expect(await screen.findByTestId('transcript-inline-quoted-notice')).toHaveTextContent(
        '已记入笔记 ✓',
      );
      expect(screen.getByTestId('study-panel-transcript')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('study-tab-notes'));
      expect(
        (screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement).value,
      ).toContain('[00:00] 「开场钩子非常抓人」');
    } finally {
      selSpy.mockRestore();
    }
  });

  it('parseAiModules keeps numbered sub-lists inside Module 5, parses inline bold/colon bodies, and scrubber click honors magnet snap', async () => {
    const complexBreakdown = [
      '1. **前 3 秒钩子** [00:00-00:10]：开场反常识对比锁定完播。',
      '2. 内容结构 [00:10-00:35]\n三段递进干货结构。',
      '3. 情绪转折 [00:35-00:50]：加入真实踩坑细节。',
      '4. 互动引导 [00:50-01:00]\n二选一评论互动。',
      '5. 可迁移借鉴清单 3 条\n1. 开头直接亮数字\n2. 每 15 秒切 B-roll\n3. 片尾抛二选一问题',
    ].join('\n\n');

    const mods = parseAiModules(complexBreakdown);
    expect(mods).toHaveLength(5);
    expect(mods[0].heading).toBe('1. 前 3 秒钩子 [00:00-00:10]');
    expect(mods[0].body).toBe('开场反常识对比锁定完播。');
    expect(mods[0].startSeconds).toBe(0);
    expect(mods[0].endSeconds).toBe(10);
    expect(mods[2].body).toBe('加入真实踩坑细节。');
    expect(mods[4].isTimelineBand).toBe(false);
    expect(mods[4].body).toContain('1. 开头直接亮数字');
    expect(mods[4].body).toContain('3. 片尾抛二选一问题');
  });

  it('BenchmarkAccountModal renders 6 same-name Douyin candidates with avatars, followers, non-duplicated IDs, profile link, and dynamic submit CTA', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    const origInvoke = bridge.invoke.bind(bridge);
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.spyOn(bridge, 'invoke').mockImplementation(async (cmd, args) => {
      if (cmd === 'resolve_gateway_account' || cmd === 'search_gateway_users') {
        return Array.from({ length: 6 }, (_, idx) => {
          const id = `MS4wLjABAAAAcandidate${idx + 1}_longSecUid00000${idx + 1}`;
          return {
            id,
            name: '小五狼',
            handle: idx === 0 ? 'xiaowulang_real' : id,
            avatarUrl: `https://p3.douyinpic.com/avatar-${idx + 1}.jpg`,
            followers: idx === 0 ? 482000 : (6 - idx) * 150,
            profileUrl: `https://www.douyin.com/user/${id}`,
          };
        });
      }
      return origInvoke(cmd, args);
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    try {
      render(<App />);

      fireEvent.click(await screen.findByTestId('benchmark-tab-bloggers'));
      fireEvent.click(screen.getByTestId('benchmark-add-blogger-btn'));
      expect(screen.getByTestId('benchmark-account-modal')).toHaveAttribute('open');

      fireEvent.change(screen.getByTestId('benchmark-account-platform-select'), {
        target: { value: '抖音' },
      });
      fireEvent.change(screen.getByTestId('benchmark-account-input'), {
        target: { value: '小五狼' },
      });
      fireEvent.click(screen.getByTestId('benchmark-account-resolve-btn'));

      const firstId = 'MS4wLjABAAAAcandidate1_longSecUid000001';
      const secondId = 'MS4wLjABAAAAcandidate2_longSecUid000002';
      const firstCand = await screen.findByTestId(`benchmark-candidate-${firstId}`);
      expect(firstCand).toHaveTextContent('粉丝 48.2万');
      expect(firstCand).toHaveTextContent('@xiaowulang_real');

      const secondCand = screen.getByTestId(`benchmark-candidate-${secondId}`);
      // Does not duplicate MS4w... handle + MS4w... ID
      expect(secondCand.textContent).not.toContain(`${secondId} · ID: ${secondId}`);

      fireEvent.click(screen.getByTestId(`benchmark-candidate-profile-${secondId}`));
      expect(windowOpenSpy).toHaveBeenCalledWith(
        `https://www.douyin.com/user/${secondId}`,
        '_blank',
        'noopener,noreferrer',
      );

      fireEvent.click(secondCand);
      expect(screen.getByTestId('benchmark-account-submit')).toHaveTextContent('确认添加「小五狼」');
      fireEvent.click(screen.getByTestId('benchmark-account-submit'));
      await waitFor(() => {
        expect(screen.getByTestId('benchmark-account-modal')).not.toHaveAttribute('open');
      });
    } finally {
      windowOpenSpy.mockRestore();
    }
  });

  it('shows video cover with no-referrer before play, supports theater enlarge mode with live right notes & Esc exit, and auto-segments legacy transcript with toast action', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    bridge.seedBenchmarkVideos([
      {
        id: 'bv-cover-legacy',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1cover00001',
        canonicalId: 'BV1cover00001',
        author: '-欣小萌-',
        title: '在辣椒故乡墨西哥，见证辣椒宇宙！',
        coverUrl: 'https://i0.hdslb.com/bfs/archive/mock-chili-cover.jpg',
        coverFilename: null,
        publishedAt: '2026-11-30T10:00:00Z',
        durationSeconds: 180,
        summaryText: '',
        views: 900000,
        likes: 36000,
        comments: 926,
        collects: 7495,
        shares: 486,
        localVideoFilename: 'bv-cover-legacy.mp4',
        playbackUrl: 'blob:http://localhost/mock-chili.mp4',
        fileSizeBytes: 2048 * 1024,
        downloadState: 'ready',
        downloadError: null,
        notes: '',
        transcript: '朋友们，我现在在辣椒的故乡墨西哥。今天我将挑战全世界最辣的汉堡！你们觉得我行吗？',
        aiBreakdown: '',
        sourceBenchmarkAccountId: null,
        addedAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-01T10:00:00Z',
      },
    ]);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    // 1. Cover overlay renders with cached inchwise-media:// URL & no-referrer, and hides on play
    const coverBtn = await screen.findByTestId('benchmark-video-cover');
    const coverImg = await waitFor(() => {
      const img = coverBtn.querySelector('img');
      expect(img).not.toBeNull();
      return img!;
    });
    expect(coverImg.getAttribute('src')).toMatch(/^inchwise-media:\/\/localhost\/workCovers\//);
    expect(coverImg).toHaveAttribute('referrerpolicy', 'no-referrer');

    const videoEl = screen.getByTestId('benchmark-video-player') as HTMLVideoElement;
    const playSpy = vi.spyOn(videoEl, 'play').mockResolvedValue(undefined);
    fireEvent.click(coverBtn);
    expect(playSpy).toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId('benchmark-video-cover')).not.toBeInTheDocument();
    });

    // 2. Toggle theater enlarge mode -> keeps right-side study workspace visible & Esc exits
    const detail = screen.getByTestId('benchmark-video-detail');
    expect(detail).toHaveAttribute('data-theater-mode', 'false');
    fireEvent.click(screen.getByTestId('benchmark-theater-toggle'));
    expect(detail).toHaveAttribute('data-theater-mode', 'true');
    expect(screen.getByTestId('benchmark-study-workspace')).toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(detail).toHaveAttribute('data-theater-mode', 'false');

    // 3. Legacy plain transcript auto-segments into timestamped rows, highlights active line on seek, and quote-to-notes toast opens notes
    fireEvent.click(screen.getByTestId('study-tab-transcript'));
    expect(await screen.findByTestId('transcript-estimated-hint')).toBeInTheDocument();
    const rows = screen
      .getByTestId('benchmark-transcript-text')
      .querySelectorAll('.wb-transcript-line');
    expect(rows.length).toBe(3);
    expect(rows[0]).toHaveAttribute('data-clock', '00:00');
    expect(rows[0]).toHaveAttribute('data-active', 'true');

    // Seek player to second sentence (~80s, after ~76s start of sentence 2) -> active line updates dynamically
    Object.defineProperty(videoEl, 'currentTime', { writable: true, value: 80 });
    fireEvent.timeUpdate(videoEl);
    await waitFor(() => {
      const updatedRows = screen
        .getByTestId('benchmark-transcript-text')
        .querySelectorAll('.wb-transcript-line');
      expect(updatedRows[1]).toHaveAttribute('data-active', 'true');
    });

    // Quote second row -> increments 拆解笔记 (1) and toast "查看笔记" switches to notes tab
    const quoteBtn = screen
      .getByTestId('benchmark-transcript-text')
      .querySelectorAll('.wb-transcript-quote-btn')[1] as HTMLButtonElement;
    fireEvent.click(quoteBtn);
    expect(screen.getByTestId('study-tab-notes')).toHaveTextContent('拆解笔记 (1)');
    const toastAction = await screen.findByTestId('global-toast-action-btn');
    expect(toastAction).toHaveTextContent('查看笔记');
    fireEvent.click(toastAction);
    expect(await screen.findByTestId('study-panel-notes')).toBeInTheDocument();
    expect(
      (screen.getByTestId('benchmark-notes-textarea') as HTMLTextAreaElement).value,
    ).toContain('今天我将挑战全世界最辣的汉堡！');

    // 4. Hover-revealed vertical volume capsule (+/-), click-to-mute speaker, persistence, and M / ↑ / ↓ shortcuts
    const volumeTrigger = screen.getByTestId('benchmark-volume-trigger');
    expect(screen.queryByTestId('benchmark-volume-popover')).not.toBeInTheDocument();
    fireEvent.mouseEnter(volumeTrigger);
    expect(await screen.findByTestId('benchmark-volume-popover')).toBeInTheDocument();
    expect(screen.getByTestId('benchmark-volume-percent')).toHaveTextContent('100%');

    fireEvent.click(screen.getByTestId('benchmark-volume-down'));
    expect(screen.getByTestId('benchmark-volume-percent')).toHaveTextContent('90%');
    expect(videoEl.volume).toBeCloseTo(0.9, 2);
    expect(window.localStorage.getItem('inchwise.ui.benchmarkVolume')).toBe('0.9');

    fireEvent.click(screen.getByTestId('benchmark-volume-up'));
    expect(screen.getByTestId('benchmark-volume-percent')).toHaveTextContent('100%');

    // Direct click on speaker button mutes & second click unmutes cleanly
    fireEvent.click(volumeTrigger);
    expect(videoEl.muted).toBe(true);
    expect(screen.getByTestId('benchmark-volume-percent')).toHaveTextContent('0%');
    expect(window.localStorage.getItem('inchwise.ui.benchmarkMuted')).toBe('true');

    fireEvent.click(volumeTrigger);
    expect(videoEl.muted).toBe(false);
    expect(videoEl.volume).toBeCloseTo(1, 2);
    expect(screen.getByTestId('benchmark-volume-percent')).toHaveTextContent('100%');

    fireEvent.keyDown(window, { key: 'm' });
    expect(videoEl.muted).toBe(true);
    fireEvent.keyDown(window, { key: 'm' });
    expect(videoEl.muted).toBe(false);

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(videoEl.volume).toBeCloseTo(0.9, 2);
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(videoEl.volume).toBeCloseTo(1, 2);

    // 5. Delete benchmark video -> Cmd+Z restores it losslessly (preserving original ID & local playbackUrl)
    fireEvent.click(screen.getByTestId('benchmark-delete-video-btn'));
    fireEvent.click(await screen.findByTestId('benchmark-confirm-delete-video-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('benchmark-video-detail')).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId('account-undo-toast')).toHaveTextContent('已删除对标视频');
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(await screen.findByTestId('account-undo-feedback')).toHaveTextContent('已恢复对标视频');
    expect(await screen.findByTestId('benchmark-video-detail')).toBeInTheDocument();
    const restoredSnap = bridge.buildWorkspaceSnapshot();
    const restoredVideo = restoredSnap.benchmarkVideos.find((v) => v.id === 'bv-cover-legacy');
    expect(restoredVideo).toBeDefined();
    expect(restoredVideo?.localVideoFilename).toBe('bv-cover-legacy.mp4');
    expect(restoredVideo?.playbackUrl).toBe('blob:http://localhost/mock-chili.mp4');
  });

  it('losslessly restores removed benchmark blogger (with snapshots & works) and multi-deleted videos in LIFO order via Cmd+Z', async () => {
    const { bridge } = await setupBenchmarkWorkspace();
    const blogger = (await bridge.invoke('add_benchmark_account', {
      input: {
        platform: 'B站',
        binding: '98765432',
        name: '标杆UP主',
        url: 'https://space.bilibili.com/98765432',
      },
    })) as { id: string };
    await bridge.invoke('refresh_benchmarks', {});

    const beforeBloggerSnap = bridge.buildWorkspaceSnapshot();
    const initialSnapshotsLen = (beforeBloggerSnap.benchmarkSnapshots[blogger.id] ?? []).length;
    const initialWorksLen = (beforeBloggerSnap.benchmarkWorks[blogger.id]?.works ?? []).length;
    expect(initialSnapshotsLen).toBeGreaterThan(0);
    expect(initialWorksLen).toBeGreaterThan(0);

    bridge.seedBenchmarkVideos([
      {
        id: 'bv-seq-1',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1seq00001',
        canonicalId: 'BV1seq00001',
        author: '作者A',
        title: '顺序删除一',
        summaryText: '',
        publishedAt: '2026-11-30T10:00:00Z',
        durationSeconds: 30,
        views: 1000,
        likes: 50,
        comments: 5,
        collects: 10,
        shares: 2,
        localVideoFilename: 'bv-seq-1.mp4',
        playbackUrl: 'blob:http://localhost/seq-1.mp4',
        coverUrl: null,
        coverFilename: null,
        fileSizeBytes: 1024,
        downloadState: 'ready',
        downloadError: null,
        notes: '笔记一',
        transcript: '',
        aiBreakdown: '',
        sourceBenchmarkAccountId: blogger.id,
        addedAt: '2026-12-01T09:00:00Z',
        updatedAt: '2026-12-01T09:00:00Z',
      },
      {
        id: 'bv-seq-2',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1seq00002',
        canonicalId: 'BV1seq00002',
        author: '作者B',
        title: '顺序删除二',
        summaryText: '',
        publishedAt: '2026-11-30T11:00:00Z',
        durationSeconds: 45,
        views: 2000,
        likes: 90,
        comments: 8,
        collects: 20,
        shares: 3,
        localVideoFilename: 'bv-seq-2.mp4',
        playbackUrl: 'blob:http://localhost/seq-2.mp4',
        coverUrl: null,
        coverFilename: null,
        fileSizeBytes: 2048,
        downloadState: 'ready',
        downloadError: null,
        notes: '笔记二',
        transcript: '',
        aiBreakdown: '',
        sourceBenchmarkAccountId: blogger.id,
        addedAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-01T10:00:00Z',
      },
    ]);

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    // 1. Delete two videos sequentially -> Cmd+Z twice restores B then A cleanly
    fireEvent.click(await screen.findByTestId('benchmark-video-row-bv-seq-1'));
    fireEvent.click(await screen.findByTestId('benchmark-delete-video-btn'));
    fireEvent.click(await screen.findByTestId('benchmark-confirm-delete-video-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('benchmark-video-row-bv-seq-1')).not.toBeInTheDocument();
    });

    fireEvent.click(await screen.findByTestId('benchmark-video-row-bv-seq-2'));
    fireEvent.click(await screen.findByTestId('benchmark-delete-video-btn'));
    fireEvent.click(await screen.findByTestId('benchmark-confirm-delete-video-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('benchmark-video-row-bv-seq-2')).not.toBeInTheDocument();
    });

    // Undo #1 -> restores bv-seq-2
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(await screen.findByTestId('benchmark-video-row-bv-seq-2')).toBeInTheDocument();
    expect(screen.queryByTestId('benchmark-video-row-bv-seq-1')).not.toBeInTheDocument();

    // Undo #2 -> restores bv-seq-1
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(await screen.findByTestId('benchmark-video-row-bv-seq-1')).toBeInTheDocument();
    const afterVideoUndo = bridge.buildWorkspaceSnapshot().benchmarkVideos;
    expect(afterVideoUndo.find((v) => v.id === 'bv-seq-1')?.playbackUrl).toBe('blob:http://localhost/seq-1.mp4');
    expect(afterVideoUndo.find((v) => v.id === 'bv-seq-2')?.playbackUrl).toBe('blob:http://localhost/seq-2.mp4');

    // 2. Remove benchmark blogger -> Cmd+Z restores original ID, snapshots, and works cache
    // Retry the tab switch: a late state update can replace the page and turn the
    // first click on a detached tab button into a silent no-op.
    await waitFor(() => {
      if (!screen.queryByTestId('benchmark-blogger-detail')) {
        fireEvent.click(screen.getByTestId('benchmark-tab-bloggers'));
      }
      expect(screen.getByTestId('benchmark-blogger-detail')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('blogger-remove-btn'));
    fireEvent.click(await screen.findByTestId('blogger-confirm-remove-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('benchmark-blogger-detail')).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId('account-undo-toast')).toHaveTextContent('已移除对标博主');

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(await screen.findByTestId('account-undo-feedback')).toHaveTextContent('已恢复对标博主');
    const restoredBloggerSnap = bridge.buildWorkspaceSnapshot();
    expect(restoredBloggerSnap.benchmarkAccounts.some((b) => b.id === blogger.id)).toBe(true);
    expect((restoredBloggerSnap.benchmarkSnapshots[blogger.id] ?? []).length).toBe(initialSnapshotsLen);
    expect((restoredBloggerSnap.benchmarkWorks[blogger.id]?.works ?? []).length).toBe(initialWorksLen);
  });

  it('parses structured JSON AI breakdown with hookArchetype & visualHookNotes and falls back to legacy markdown', async () => {
    const jsonBreakdown = JSON.stringify({
      hookArchetype: '反常识前置',
      visualHookNotes: '前3秒特写红字对比旧方案成本',
      modules: [
        { moduleNumber: 1, heading: '前 3 秒钩子（Hook）', timeRange: '00:00–00:08', body: '00:00 提出反常识结论' },
        { moduleNumber: 2, heading: '痛点共鸣（Pain）', timeRange: '00:08–00:25', body: '00:08 指出常见试错坑' },
        { moduleNumber: 3, heading: '权威与事实证明（Proof）', timeRange: '00:25–00:50', body: '00:25 给出三组实测数字' },
        { moduleNumber: 4, heading: '节奏转折与收口（Turning Point）', timeRange: '00:50–01:20', body: '00:50 转折引入新工作流' },
        { moduleNumber: 5, heading: '我方复用清单（CTA）', body: '引导评论区自测' },
      ],
    });
    const parsedJson = parseAiModules(jsonBreakdown);
    expect(parsedJson[0]?.body).toContain('钩子原型：反常识前置');
    expect(parsedJson[0]?.body).toContain('画面开场：前3秒特写红字对比');
    expect(parsedJson[0]?.body).toContain('反常识结论');

    const legacyMd = `1. 前 3 秒钩子（Hook）\n用反问开场\n2. 痛点共鸣（Pain）\n剪辑慢`;
    const parsedLegacy = parseAiModules(legacyMd);
    expect(parsedLegacy[0]?.body).toContain('用反问开场');
    expect(parsedLegacy[0]?.body).not.toContain('钩子原型');

    // Proven benchmark win rate renders cleanly on benchmark page
    const bridge = new InMemoryDesktopBridge();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '主品牌', platform: 'B站', displayName: '主号' },
    })) as { id: string };
    const today = getLocalTodayDay();
    const matureDays = [-3, -4, -5, -6, -7].map((d) => `${addDaysToCivilDay(today, d)}T10:00:00Z`);
    bridge.seedFollowerWorks(
      acc.id,
      [1000, 1100, 1200, 1300, 15000].map((views, idx) => ({
        id: `w-${idx}`,
        title: idx === 4 ? '爆款验证作品' : `普通作品${idx}`,
        url: null,
        publishedAt: matureDays[idx],
        fetchedAt: matureDays[idx],
        views,
        likes: Math.round(views * 0.05),
        comments: 10,
        shares: 5,
        collects: 20,
        previousValues: null,
        pageIndex: 0,
        coverUrl: null,
      })),
    );
    bridge.seedBenchmarkVideos([
      {
        id: 'bv-win-1',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1win111111',
        canonicalId: 'BV1win111111',
        author: '对标大V',
        title: '高胜率拆解样本',
        summaryText: '',
        publishedAt: '2026-11-20T10:00:00Z',
        durationSeconds: 60,
        views: 50000,
        likes: 3000,
        comments: 120,
        collects: 800,
        shares: 200,
        localVideoFilename: null,
        coverFilename: null,
        playbackUrl: null,
        coverUrl: null,
        fileSizeBytes: null,
        downloadState: 'pending',
        downloadError: null,
        notes: '',
        transcript: '',
        aiBreakdown: jsonBreakdown,
        sourceBenchmarkAccountId: null,
        addedAt: '2026-11-21T00:00:00Z',
        updatedAt: '2026-11-21T00:00:00Z',
      },
    ]);
    await bridge.invoke('create_publish_schedule', {
      input: {
        brand: '主品牌',
        title: '爆款验证作品',
        platforms: ['B站'],
        scheduledDay: addDaysToCivilDay(today, -7),
        benchmarkVideoId: 'bv-win-1',
        status: '已排期',
        hookArchetype: '反常识前置',
      },
    });
    await bridge.invoke('reconcile_publish_schedules');

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('benchmarks'));
    render(<App />);
    const row = await screen.findByTestId('benchmark-video-row-bv-win-1');
    expect(row).toHaveTextContent('实盘胜率 100%');
  });
});

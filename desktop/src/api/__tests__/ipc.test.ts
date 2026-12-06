import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import * as opener from '@tauri-apps/plugin-opener';
import {
  ALL_TAURI_COMMAND_NAMES,
  InMemoryDesktopBridge,
  TAURI_EVENTS,
  createAccount,
  getMediaPlaybackUrl,
  hideTrayCard,
  isDemoBridgeActive,
  loadWorkComments,
  openAccountFromTray,
  openExternalUrl,
  openTabFromTray,
  resetDefaultMockBridge,
  restoreBackup,
  saveCredentials,
  saveWorkComments,
  setDemoBridge,
  setTrayVisible,
  showMainWindow,
  subscribeRefreshProgress,
  subscribeStateUpdated,
  subscribeSystemThemeChanged,
  subscribeTrayNavigate,
  subscribeTrayNavigateAccount,
  testGatewayConnection,
  updateSchedulerSettings,
} from '../index';
import { sidecarCollect, sidecarDoctor } from '../sidecar';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(),
  openPath: vi.fn(),
}));

describe('Typed Tauri IPC contract & runtime isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setDemoBridge(null);
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
  });

  it('registers all 83 unique Tauri commands and 8 events', () => {
    expect(ALL_TAURI_COMMAND_NAMES).toHaveLength(83);
    expect(new Set(ALL_TAURI_COMMAND_NAMES).size).toBe(83);
    expect(Object.values(TAURI_EVENTS)).toEqual([
      'workspace://state-updated',
      'gateway://refresh-progress',
      'media://download-progress',
      'scheduler://refresh-status',
      'benchmark://transcribe-progress',
      'tray://navigate-account',
      'tray://navigate',
      'system://theme-changed',
    ]);
  });

  it('invokes @tauri-apps/api/core directly with exact camelCase & wrapper keys when isTauri() is true and never falls back to mock bridge', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    const mockBridgeSpy = vi.fn();
    window.__INCHWISE_MOCK_BRIDGE__ = {
      invoke: mockBridgeSpy,
      listen: vi.fn(),
    };

    vi.mocked(tauriCore.invoke).mockResolvedValue({ ok: true });

    await restoreBackup('state-1.json');
    expect(tauriCore.invoke).toHaveBeenCalledWith('restore_backup', {
      fileName: 'state-1.json',
    });

    await testGatewayConnection({ source: 'tikHub', temporaryApiKey: 'tk-123' });
    expect(tauriCore.invoke).toHaveBeenCalledWith('test_gateway_connection', {
      source: 'tikHub',
      temporaryApiKey: 'tk-123',
    });

    await getMediaPlaybackUrl('benchmarks/videos/a.mp4');
    expect(tauriCore.invoke).toHaveBeenCalledWith('get_media_playback_url', {
      relativePath: 'benchmarks/videos/a.mp4',
    });

    await loadWorkComments('acc-1', 'work-1');
    expect(tauriCore.invoke).toHaveBeenCalledWith('load_work_comments', {
      accountId: 'acc-1',
      workId: 'work-1',
    });

    await createAccount({
      brand: '测试品牌',
      platform: 'B站',
      displayName: '测试号',
    });
    expect(tauriCore.invoke).toHaveBeenCalledWith('create_account', {
      input: {
        brand: '测试品牌',
        platform: 'B站',
        displayName: '测试号',
      },
    });

    await saveCredentials({
      monidApiKey: { action: 'set', value: 'monid_live_mock_placeholder_0001' },
      dataSource: 'monid',
    });
    expect(tauriCore.invoke).toHaveBeenCalledWith('save_credentials', {
      input: {
        monidApiKey: { action: 'set', value: 'monid_live_mock_placeholder_0001' },
        dataSource: 'monid',
      },
    });

    const commentFile = {
      platform: 'B站',
      accountId: 'acc-1',
      workId: 'work-1',
      fetchedAt: '2026-11-26T00:00:00Z',
      comments: [],
    };
    await saveWorkComments(commentFile);
    expect(tauriCore.invoke).toHaveBeenCalledWith('save_work_comments', {
      file: commentFile,
    });

    const schedulerSettings = {
      enabled: true,
      minuteOfDay: 540,
      includeWorks: true,
      includeBenchmarks: false,
    };
    await updateSchedulerSettings(schedulerSettings);
    expect(tauriCore.invoke).toHaveBeenCalledWith('update_scheduler_settings', {
      settings: schedulerSettings,
    });

    await setTrayVisible(false);
    expect(tauriCore.invoke).toHaveBeenCalledWith('set_tray_visible', {
      visible: false,
    });

    await showMainWindow();
    expect(tauriCore.invoke).toHaveBeenCalledWith('show_main_window');

    await openAccountFromTray({
      brand: '测试品牌',
      platform: 'B站',
      accountId: 'acc-1',
    });
    expect(tauriCore.invoke).toHaveBeenCalledWith('open_account_from_tray', {
      brand: '测试品牌',
      platform: 'B站',
      accountId: 'acc-1',
    });

    await hideTrayCard();
    expect(tauriCore.invoke).toHaveBeenCalledWith('hide_tray_card');

    expect(mockBridgeSpy).not.toHaveBeenCalled();
  });

  it('subscribes to Tauri events via @tauri-apps/api/event when isTauri() is true', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    const unlisten = vi.fn();
    vi.mocked(tauriEvent.listen).mockResolvedValue(unlisten);

    const handler = vi.fn();
    const stop = await subscribeStateUpdated(handler);
    expect(tauriEvent.listen).toHaveBeenCalledWith(
      'workspace://state-updated',
      expect.any(Function),
    );
    stop();

    const stopTray = await subscribeTrayNavigateAccount(vi.fn());
    expect(tauriEvent.listen).toHaveBeenCalledWith(
      'tray://navigate-account',
      expect.any(Function),
    );
    stopTray();

    const stopTheme = await subscribeSystemThemeChanged(vi.fn());
    expect(tauriEvent.listen).toHaveBeenCalledWith(
      'system://theme-changed',
      expect.any(Function),
    );
    stopTheme();
  });

  it('uses window.__INCHWISE_MOCK_BRIDGE__ when !isTauri(), and InMemoryDesktopBridge handles all 83 commands', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);

    const injectedInvoke = vi.fn().mockResolvedValue('custom-pong');
    window.__INCHWISE_MOCK_BRIDGE__ = {
      invoke: injectedInvoke,
      listen: vi.fn().mockResolvedValue(() => {}),
    };
    const { ping } = await import('../commands');
    await expect(ping()).resolves.toBe('custom-pong');
    expect(tauriCore.invoke).not.toHaveBeenCalled();

    delete window.__INCHWISE_MOCK_BRIDGE__;

    const events: Array<{ reason: string; revision: number }> = [];
    const unlisten = await subscribeStateUpdated((ev) => events.push(ev));

    const created = await createAccount({
      brand: '积微主号',
      platform: '小红书',
      displayName: '积微测试账号',
    });
    expect(created.brand).toBe('积微主号');
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].reason).toBe('create_account');
    unlisten();

    const progressEvents: string[] = [];
    const stopProgress = await subscribeRefreshProgress((p) =>
      progressEvents.push(p.accountId),
    );
    const bridge = new InMemoryDesktopBridge();
    await bridge.invoke('ping');
    stopProgress();
  });

  it('implements every one of the 83 commands in InMemoryDesktopBridge without Unknown command errors', async () => {
    const bridge = new InMemoryDesktopBridge();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: 'B', platform: 'B站', displayName: 'UP' },
    })) as { id: string };
    const snap = (await bridge.invoke('record_account_snapshot', {
      input: {
        accountId: acc.id,
        date: '2026-11-26',
        followersRaw: '1.2万',
        statusOverride: 'pending',
      },
    })) as { snapshot: { id: string } };
    const snap2 = (await bridge.invoke('record_account_snapshot', {
      input: {
        accountId: acc.id,
        date: '2026-11-25',
        followersRaw: '1.1万',
        statusOverride: 'pending',
      },
    })) as { snapshot: { id: string } };
    const sched = (await bridge.invoke('create_publish_schedule', {
      input: {
        title: '选题1',
        brand: 'B',
        platforms: ['B站'],
        scheduledDay: '2026-11-27',
      },
    })) as { id: string };
    const bacc = (await bridge.invoke('add_benchmark_account', {
      input: { platform: 'B站', binding: '12345', name: '对标UP' },
    })) as { id: string };
    const bvid = (await bridge.invoke('add_benchmark_video', {
      input: { platform: 'bilibili', sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD' },
    })) as { id: string };

    await bridge.invoke('save_credentials', {
      input: {
        monidApiKey: { action: 'set', value: 'monid_live_mock_placeholder_1234' },
        aiApiKey: { action: 'set', value: 'sk-testkey-1234' },
      },
    });

    const sampleCalls: Array<[string, Record<string, unknown>?]> = [
      ['ping'],
      ['app_info'],
      ['workspace_startup_status'],
      ['get_workspace_snapshot'],
      ['list_backups'],
      ['create_backup'],
      ['restore_backup', { fileName: 'state-2026-11-26-090000.json' }],
      ['get_safe_data_dir'],
      ['search_workspace_corpus', { query: '节奏' }],
      ['update_account', { input: { id: acc.id, notes: 'note' } }],
      ['set_account_enabled', { id: acc.id, enabled: false }],
      ['rename_brand', { from: 'B', to: 'B2' }],
      ['bind_account', { input: { id: acc.id, platform: 'B站', remoteId: '999' } }],
      ['parse_chinese_number', { raw: '2.5万' }],
      ['normalize_civil_date', { raw: '2026/11/5' }],
      ['list_pending_snapshots', { accountId: acc.id }],
      ['approve_pending_snapshot', { id: snap.snapshot.id }],
      ['reject_pending_snapshot', { id: snap2.snapshot.id }],
      ['delete_account_snapshot', { id: snap.snapshot.id }],
      ['scan_agent_inbox'],
      [
        'save_csv_mapping',
        {
          input: {
            name: '默认',
            platform: 'B站',
            dateColumn: '日期',
            followersColumn: '粉丝',
          },
        },
      ],
      [
        'preview_csv_import',
        {
          input: {
            csvText: '日期,粉丝\n2026-11-26,1.2万',
            accountId: acc.id,
            mapping: {
              name: '默认',
              platform: 'B站',
              dateColumn: '日期',
              followersColumn: '粉丝',
            },
          },
        },
      ],
      [
        'commit_csv_import',
        {
          input: {
            csvText: '日期,粉丝\n2026-11-26,1.2万',
            accountId: acc.id,
            mapping: {
              name: '默认',
              platform: 'B站',
              dateColumn: '日期',
              followersColumn: '粉丝',
            },
            fileName: 'test.csv',
          },
        },
      ],
      [
        'save_work_review',
        { input: { workId: 'w1', shortcomings: '节奏慢', improvements: '缩短开头' } },
      ],
      [
        'save_work_comments',
        {
          file: {
            platform: 'B站',
            accountId: acc.id,
            workId: 'w1',
            fetchedAt: '2026-11-26T00:00:00Z',
            comments: [{ id: 'c1', author: 'A', text: '很好怎么做的？' }],
          },
        },
      ],
      ['load_work_comments', { accountId: acc.id, workId: 'w1' }],
      ['get_work_growth_history', { accountId: acc.id }],
      ['update_publish_schedule', { input: { id: sched.id, benchmarkVideoId: '' } }],
      ['prioritize_publish_schedule', { input: { scheduleId: sched.id, targetDay: '2026-11-28' } }],
      ['restore_publish_schedules_batch', { input: { restore: [{ id: sched.id, scheduledDay: '2026-11-27', status: '已排期', triageState: null }] } }],
      ['reconcile_publish_schedules'],
      ['delete_publish_schedule', { id: sched.id }],
      ['update_benchmark_video', { input: { id: bvid.id, notes: '拆解' } }],
      ['attach_local_benchmark_video', { videoId: bvid.id, sourcePath: '/tmp/v.mp4' }],
      ['remove_benchmark_video_local_file', { videoId: bvid.id }],
      ['search_gateway_users', { platform: 'B站', keyword: 'test' }],
      ['resolve_gateway_account', { platform: 'B站', input: '123' }],
      ['refresh_account_data', { accountId: acc.id }],
      ['refresh_all_accounts'],
      ['unbind_account', { id: acc.id }],
      ['refresh_benchmarks', { benchmarkIds: [bacc.id] }],
      ['test_gateway_connection', { source: 'monid' }],
      ['get_monid_wallet_balance'],
      ['get_tikhub_monthly_usage'],
      ['get_gateway_connectivity'],
      ['get_credential_status'],
      ['migrate_keychain_credentials'],
      ['test_ai_connection', { input: {} }],
      ['analyze_work_comments_local', { accountId: acc.id, workId: 'w1' }],
      ['get_brand_comment_insights', { brand: 'B2' }],
      [
        'summarize_work_comments_ai',
        { accountId: acc.id, workId: 'w1', title: '标题', platform: 'B站' },
      ],
      ['transcribe_benchmark_video', { videoId: bvid.id }],
      ['cancel_benchmark_transcribe', { videoId: bvid.id }],
      ['analyze_benchmark_structure', { videoId: bvid.id }],
      [
        'ensure_cached_image',
        { folder: 'avatars', key: 'k1', url: 'https://example.com/a.jpg' },
      ],
      ['parse_benchmark_video_link', { input: 'https://www.bilibili.com/video/BV1' }],
      ['download_benchmark_video', { videoId: bvid.id }],
      ['cancel_benchmark_download', { videoId: bvid.id }],
      ['get_media_playback_url', { relativePath: 'benchmarks/videos/a.mp4' }],
      [
        'export_png_to_downloads',
        { fileName: 'report.png', pngBase64: 'iVBORw0KGgo=' },
      ],
      ['get_scheduler_status'],
      [
        'update_scheduler_settings',
        {
          settings: {
            enabled: true,
            minuteOfDay: 540,
            includeWorks: true,
            includeBenchmarks: false,
          },
        },
      ],
      ['trigger_daily_refresh'],
      ['check_local_environment'],
      ['set_tray_visible', { visible: false }],
      ['show_main_window'],
      ['open_account_from_tray', { brand: 'B2', platform: 'B站', accountId: acc.id }],
      ['open_tab_from_tray', { tab: 'schedule', brand: 'B2', day: '2026-12-02' }],
      ['save_credentials', { input: { feishuWebhook: { action: 'set', value: 'https://open.feishu.cn/open-apis/bot/v2/hook/mock1234' } } }],
      ['send_feishu_notification', { input: { kind: 'test', title: '测试战报', body: '今日新增 +120' } }],
      ['hide_tray_card'],
      ['delete_benchmark_video', { videoId: bvid.id, deleteLocalFiles: false }],
      ['undo_delete_benchmark_video', { videoId: bvid.id }],
      ['delete_benchmark_video', { videoId: bvid.id, deleteLocalFiles: false }],
      ['finalize_benchmark_video_delete', { videoId: bvid.id }],
      ['remove_benchmark_account', { id: bacc.id }],
      ['undo_remove_benchmark_account', { accountId: bacc.id }],
      ['remove_benchmark_account', { id: bacc.id }],
      ['delete_account', { id: acc.id }],
      ['undo_delete_account', {}],
    ];

    for (const [cmd, cmdArgs] of sampleCalls) {
      await expect(bridge.invoke(cmd, cmdArgs)).resolves.toBeDefined();
    }
  });

  it('validates http/https protocols in openExternalUrl and blocks dangerous schemes', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    await openExternalUrl('https://monid.ai');
    expect(opener.openUrl).toHaveBeenCalledWith('https://monid.ai/');

    await expect(openExternalUrl('javascript:alert(1)')).rejects.toThrow(/http:\/\/ 或 https:\/\//);
    await expect(openExternalUrl('file:///etc/passwd')).rejects.toThrow(/http:\/\/ 或 https:\/\//);
    await expect(openExternalUrl('data:text/html,hi')).rejects.toThrow(/http:\/\/ 或 https:\/\//);
    await expect(openExternalUrl('not-a-url')).rejects.toThrow(/无效/);

    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    await openExternalUrl('https://api.tikhub.io');
    expect(openSpy).toHaveBeenCalledWith(
      'https://api.tikhub.io/',
      '_blank',
      'noopener,noreferrer',
    );
    openSpy.mockRestore();
  });

  it('parses bare CR TSV line endings and quoted cells with leading spaces identically to Rust DelimitedTable', async () => {
    const bridge = new InMemoryDesktopBridge();
    const acc = (await bridge.invoke('create_account', {
      input: { brand: '测试', platform: 'B站', displayName: 'CSV测试号' },
    })) as { id: string };

    const tsvBareCr = '日期\t粉丝\r2026-11-20\t"12,345"';
    const tsvPreview = (await bridge.invoke('preview_csv_import', {
      input: {
        csvText: tsvBareCr,
        accountId: acc.id,
        mapping: {
          name: 'tsv',
          platform: 'B站',
          dateColumn: '日期',
          followersColumn: '粉丝',
        },
      },
    })) as { validRows: Array<{ date: string; followers: number }>; invalidRows: unknown[] };
    expect(tsvPreview.invalidRows).toHaveLength(0);
    expect(tsvPreview.validRows).toHaveLength(1);
    expect(tsvPreview.validRows[0].followers).toBe(12345);

    const spacedQuotesCsv = '日期,粉丝\n2026-11-20, "1,234"';
    const csvPreview = (await bridge.invoke('preview_csv_import', {
      input: {
        csvText: spacedQuotesCsv,
        accountId: acc.id,
        mapping: {
          name: 'csv',
          platform: 'B站',
          dateColumn: '日期',
          followersColumn: '粉丝',
        },
      },
    })) as { validRows: Array<{ date: string; followers: number }>; invalidRows: unknown[] };
    expect(csvPreview.invalidRows).toHaveLength(0);
    expect(csvPreview.validRows).toHaveLength(1);
    expect(csvPreview.validRows[0].followers).toBe(1234);
  });

  it('strictly isolates Demo Bridge from Tauri IPC and sidecar even when isTauri() is true', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    const demoBridge = new InMemoryDesktopBridge();
    setDemoBridge(demoBridge);
    expect(isDemoBridgeActive()).toBe(true);

    const events: Array<{ tab: string; brand: string | null; day: string | null }> = [];
    const unlisten = await subscribeTrayNavigate((ev) => events.push(ev));

    const created = await createAccount({
      brand: '隔离演示',
      platform: 'B站',
      displayName: '演示号',
    });
    expect(created.brand).toBe('隔离演示');

    await openTabFromTray({ tab: 'schedule', brand: '隔离演示', day: '2026-12-02' });
    expect(events).toEqual([{ tab: 'schedule', brand: '隔离演示', day: '2026-12-02' }]);

    const docRes = await sidecarDoctor({ brand: '隔离演示' });
    expect(docRes.ok).toBe(true);
    const collectRes = await sidecarCollect({ brand: '隔离演示' });
    expect(collectRes.ok).toBe(true);

    // Zero calls reached Tauri invoke or Tauri listen
    expect(tauriCore.invoke).not.toHaveBeenCalled();
    expect(tauriEvent.listen).not.toHaveBeenCalled();

    unlisten();
    setDemoBridge(null);
    expect(isDemoBridgeActive()).toBe(false);
  });
});

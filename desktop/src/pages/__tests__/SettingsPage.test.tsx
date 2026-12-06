import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../../api';
import { PREFERENCE_KEYS, readUiPreferences } from '../../state/preferences';
import { applyBackendSystemTheme } from '../../styles/theme';
import App from '../../App';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

describe('SettingsPage (FI-12c) comprehensive behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('settings'));
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-delta-scheme');
    applyBackendSystemTheme(null);
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('manages scheduler settings, manual trigger, and trayIconEnabled in General tab', async () => {
    const bridge = new InMemoryDesktopBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
    // The heading commits with the page shell, but the scheduler card only renders
    // once the workspace snapshot has loaded, so this must be awaited too.
    expect(await screen.findByTestId('scheduler-isolated-notice')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('scheduler-time-input'), {
      target: { value: '10:30' },
    });
    await waitFor(() => {
      expect(screen.getByTestId('settings-scheduler-card')).toHaveTextContent('每日 10:30');
    });

    fireEvent.click(screen.getByTestId('scheduler-trigger-now-btn'));
    expect(await screen.findByTestId('scheduler-today-record')).toHaveTextContent('粉丝✓');

    fireEvent.click(screen.getByTestId('tray-icon-toggle'));
    expect(readUiPreferences().trayIconEnabled).toBe(false);
    await waitFor(() => expect(screen.getByTestId('tray-icon-toggle')).not.toBeDisabled());
  });

  it('rolls back trayIconEnabled and renders alert inside tray card when set_tray_visible fails', async () => {
    const bridge = new InMemoryDesktopBridge();
    const baseInvoke = bridge.invoke.bind(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = {
      listen: bridge.listen.bind(bridge),
      invoke: async (cmd, args) => {
        if (cmd === 'set_tray_visible') {
          throw new Error('simulated tray failure');
        }
        return baseInvoke(cmd, args);
      },
    };

    render(<App />);
    const toggle = await screen.findByTestId('tray-icon-toggle');
    expect(toggle).toHaveTextContent('已启用');
    expect(readUiPreferences().trayIconEnabled).toBe(true);

    fireEvent.click(toggle);

    const trayAlert = await screen.findByTestId('tray-settings-error');
    expect(trayAlert).toHaveAttribute('role', 'alert');
    expect(trayAlert).toHaveTextContent('simulated tray failure');

    expect(readUiPreferences().trayIconEnabled).toBe(true);
    expect(toggle).toHaveTextContent('已启用');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    const trayCard = screen.getByTestId('settings-tray-card');
    const schedulerCard = screen.getByTestId('settings-scheduler-card');
    expect(trayCard.contains(trayAlert)).toBe(true);
    expect(schedulerCard.contains(trayAlert)).toBe(false);
  });

  it('disables tray-icon-toggle while in flight and ignores stale rejection after rapid concurrent toggles', async () => {
    const bridge = new InMemoryDesktopBridge();
    const baseInvoke = bridge.invoke.bind(bridge);
    const setTrayCalls: Array<{
      visible: boolean;
      resolve: (v: boolean) => void;
      reject: (err: Error) => void;
    }> = [];

    window.__INCHWISE_MOCK_BRIDGE__ = {
      listen: bridge.listen.bind(bridge),
      invoke: (cmd, args) => {
        if (cmd === 'set_tray_visible') {
          return new Promise<boolean>((resolve, reject) => {
            setTrayCalls.push({
              visible: Boolean(args?.visible),
              resolve,
              reject,
            });
          });
        }
        return baseInvoke(cmd, args);
      },
    };

    render(<App />);
    const toggle = await screen.findByTestId('tray-icon-toggle');
    expect(toggle).toHaveTextContent('已启用');

    // 1) 方案 A：单次点击后进入 trayBusy 禁用态，后续 UI click 被阻止
    fireEvent.click(toggle);
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(setTrayCalls).toHaveLength(1);
    expect(setTrayCalls[0].visible).toBe(false);

    await act(async () => {
      setTrayCalls[0].resolve(false);
    });
    await waitFor(() => {
      expect(toggle).not.toBeDisabled();
    });
    expect(toggle).toHaveTextContent('已关闭');
    expect(readUiPreferences().trayIconEnabled).toBe(false);

    // 2) 方案 B：同一渲染帧内程序化/高速 3 连击（第 1 次慢拒绝、第 2/3 次快成功）
    act(() => {
      toggle.click(); // call index 1: false -> true (slow reject)
      toggle.click(); // call index 2: true -> false (fast resolve)
      toggle.click(); // call index 3: false -> true (fast resolve)
    });
    expect(setTrayCalls).toHaveLength(4);
    expect(setTrayCalls.slice(1).map((c) => c.visible)).toEqual([true, false, true]);

    await act(async () => {
      setTrayCalls[2].resolve(false);
      setTrayCalls[3].resolve(true);
    });
    await waitFor(() => {
      expect(toggle).not.toBeDisabled();
    });
    expect(readUiPreferences().trayIconEnabled).toBe(true);
    expect(toggle).toHaveTextContent('已启用');

    // 过期第 1 次慢请求此时才 reject：绝不可回滚或弹出过期 alert
    await act(async () => {
      setTrayCalls[1].reject(new Error('stale slow failure'));
    });

    expect(readUiPreferences().trayIconEnabled).toBe(true);
    expect(toggle).toHaveTextContent('已启用');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).not.toBeDisabled();
    expect(screen.queryByTestId('tray-settings-error')).toBeNull();
  });

  it('switches Light/Dark/System theme and delta scheme with localStorage persistence and live preview', async () => {
    render(<App />);

    fireEvent.click(await screen.findByTestId('settings-tab-appearance'));
    expect(screen.getByTestId('appearance-live-preview')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('theme-option-dark'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(readUiPreferences().themeOverride).toBe('dark');

    fireEvent.click(screen.getByTestId('delta-scheme-green-up'));
    expect(document.documentElement.getAttribute('data-delta-scheme')).toBe('green-up');
    expect(readUiPreferences().trendColorScheme).toBe('green-up-red-down');

    fireEvent.click(screen.getByTestId('theme-option-system'));
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('syncs system://theme-changed events when themeOverride is system and ignores override when pinned', async () => {
    const bridge = new InMemoryDesktopBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    fireEvent.click(await screen.findByTestId('settings-tab-appearance'));

    const systemChip = screen.getByTestId('theme-option-system');
    expect(systemChip).toHaveTextContent('跟随系统（当前为 Light）');

    act(() => {
      bridge.emitSystemThemeChanged('dark');
    });
    expect(systemChip).toHaveTextContent('跟随系统（当前为 Dark）');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(document.documentElement.getAttribute('data-system-theme')).toBe('dark');

    // Pin explicit light mode -> system event updates label hint without overriding data-theme
    fireEvent.click(screen.getByTestId('theme-option-light'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.hasAttribute('data-system-theme')).toBe(false);

    act(() => {
      bridge.emitSystemThemeChanged('dark');
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.hasAttribute('data-system-theme')).toBe(false);

    // Switch back to system -> restores latest backend system theme hint
    fireEvent.click(systemChip);
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(document.documentElement.getAttribute('data-system-theme')).toBe('dark');
  });

  it('handles dataSource switching, Monid wallet balance, TikHub 5000 quota bar, AI secret redaction, keychain migration, and brew/winget commands', async () => {
    const bridge = new InMemoryDesktopBridge();
    await bridge.invoke('save_credentials', {
      input: {
        monidApiKey: { action: 'set', value: 'monid_sample_key_5555' },
        tikhubApiKey: { action: 'set', value: 'tikhub_sample_key_6666' },
      },
    });
    bridge.setKeychainSimulation(true);
    bridge.seedTikHubUsage({
      used: 4500,
      limit: 5000,
      estimatedUsd: 45,
      budgetText: '4,500 / 5,000 次',
    });
    bridge.seedLocalEnvironmentReport({
      platform: 'windows',
      readyCount: 2,
      totalCount: 4,
      tools: [
        {
          id: 'yt-dlp',
          name: 'yt-dlp',
          status: 'missing',
          path: null,
          version: null,
          requirement: null,
          hint: '需要安装 yt-dlp',
          installCommand: 'winget install yt-dlp.yt-dlp',
          packageManager: 'winget',
        },
        {
          id: 'ffmpeg',
          name: 'FFmpeg',
          status: 'ready',
          path: 'C:\\ffmpeg\\ffmpeg.exe',
          version: '7.1',
          requirement: null,
          hint: '已就绪',
          installCommand: null,
          packageManager: 'winget',
        },
        {
          id: 'node',
          name: 'Node.js',
          status: 'outdated',
          path: 'C:\\nodejs\\node.exe',
          version: 'v20.10.0',
          requirement: '>= 22.5',
          hint: '版本过旧',
          installCommand: 'winget upgrade OpenJS.NodeJS.LTS',
          packageManager: 'winget',
        },
        {
          id: 'chrome',
          name: 'Microsoft Edge',
          status: 'ready',
          path: 'C:\\Edge\\msedge.exe',
          version: '136.0.0.0',
          requirement: null,
          hint: 'Edge CDP 就绪',
          installCommand: null,
          packageManager: 'winget',
        },
      ],
    });

    const baseInvoke = bridge.invoke.bind(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = {
      listen: bridge.listen.bind(bridge),
      invoke: async (cmd, args) => {
        if (cmd === 'test_ai_connection') {
          const input = (args?.input as { apiKey?: string }) ?? {};
          throw new Error(`Unauthorized token: ${input.apiKey ?? ''}`);
        }
        return baseInvoke(cmd, args);
      },
    };

    render(<App />);
    fireEvent.click(await screen.findByTestId('settings-tab-connections'));

    // Monid balance loaded + TikHub 4500/5000 warning bar
    expect(await screen.findByTestId('monid-balance-info')).toHaveTextContent('$12.50');
    const quotaBar = screen.getByTestId('tikhub-quota-progress');
    expect(quotaBar).toHaveAttribute('aria-valuenow', '90');
    expect(quotaBar.firstElementChild).toHaveClass('sketch-progress-fill--warning');

    // Data source switch
    fireEvent.click(screen.getByTestId('datasource-option-monid'));
    await waitFor(() => {
      expect(screen.getByTestId('settings-datasource-card')).toHaveTextContent('当前主数据源：Monid');
    });

    // AI connection error redacts typed secret!
    const secretVal = 'sk-mock-placeholder-0001';
    fireEvent.change(screen.getByTestId('settings-ai-key-input'), {
      target: { value: secretVal },
    });
    fireEvent.click(screen.getByTestId('settings-test-ai-btn'));
    const errEl = await screen.findByTestId('settings-cred-error');
    expect(errEl.textContent).not.toContain(secretVal);
    expect(errEl.textContent).toContain('[已脱敏密钥]');

    // Keychain migration button appears and migrates cleanly
    fireEvent.click(screen.getByTestId('migrate-keychain-btn'));
    expect(await screen.findByTestId('settings-cred-feedback')).toHaveTextContent('迁移至本机安全存储');

    // Reopen wizard anchor preserved
    expect(screen.getByTestId('reopen-wizard-btn')).toBeInTheDocument();

    // Local environment shows missing/outdated + winget command copy
    expect(screen.getByTestId('env-tool-yt-dlp')).toHaveTextContent('未安装');
    expect(screen.getByTestId('env-tool-node')).toHaveTextContent('版本过旧');
    expect(screen.getByTestId('env-cmd-yt-dlp')).toHaveTextContent('winget install yt-dlp.yt-dlp');

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    try {
      fireEvent.click(screen.getByTestId('copy-env-cmd-yt-dlp'));
      await waitFor(() => {
        expect(screen.getByTestId('copy-env-cmd-yt-dlp')).toHaveTextContent('已复制');
      });
      expect(writeTextMock).toHaveBeenCalledWith('winget install yt-dlp.yt-dlp');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: undefined,
      });
    }
  });

  it('does not falsely report copied when clipboard is unavailable or rejects, selects command input, and exposes accessible tablist keyboard navigation', async () => {
    const bridge = new InMemoryDesktopBridge();
    bridge.seedLocalEnvironmentReport({
      platform: 'macos',
      readyCount: 3,
      totalCount: 4,
      tools: [
        {
          id: 'yt-dlp',
          name: 'yt-dlp',
          status: 'missing',
          path: null,
          version: null,
          requirement: null,
          hint: '需要安装 yt-dlp',
          installCommand: 'brew install yt-dlp',
          packageManager: 'brew',
        },
      ],
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });

    render(<App />);

    // Verify WAI-ARIA tablist without aria-pressed, ArrowRight/ArrowLeft switching, and tabpanel linkage
    const generalTab = await screen.findByTestId('settings-tab-general');
    expect(generalTab).toHaveAttribute('role', 'tab');
    expect(generalTab).toHaveAttribute('aria-selected', 'true');
    expect(generalTab).not.toHaveAttribute('aria-pressed');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', generalTab.id);
    expect(screen.getByLabelText('同时刷新作品列表')).toBeInTheDocument();
    expect(screen.getByLabelText('同时刷新对标账号')).toBeInTheDocument();

    generalTab.focus();
    fireEvent.keyDown(generalTab, { key: 'ArrowRight' });
    const appearanceTab = screen.getByTestId('settings-tab-appearance');
    expect(appearanceTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(appearanceTab);

    fireEvent.keyDown(appearanceTab, { key: 'ArrowRight' });
    const connectionsTab = screen.getByTestId('settings-tab-connections');
    expect(connectionsTab).toHaveAttribute('aria-selected', 'true');

    // Clipboard unavailable -> must NOT show "已复制", selects input & shows fallback hint
    const copyBtn = await screen.findByTestId('copy-env-cmd-yt-dlp');
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(screen.getByTestId('copy-env-status-yt-dlp')).toHaveTextContent(
        '剪贴板不可用，已选中命令请手动复制',
      );
    });
    expect(copyBtn).not.toHaveTextContent('已复制');
    expect(copyBtn).toHaveTextContent('复制命令');
    const cmdInput = screen.getByTestId('env-cmd-input-yt-dlp') as HTMLInputElement;
    expect(document.activeElement).toBe(cmdInput);
    expect(cmdInput.selectionStart).toBe(0);
    expect(cmdInput.selectionEnd).toBe('brew install yt-dlp'.length);

    // Clipboard rejects -> also must NOT show "已复制"
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('Permission denied')) },
    });
    try {
      fireEvent.click(copyBtn);
      await waitFor(() => {
        expect(screen.getByTestId('copy-env-status-yt-dlp')).toHaveTextContent(
          '剪贴板不可用，已选中命令请手动复制',
        );
      });
      expect(copyBtn).toHaveTextContent('复制命令');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: undefined,
      });
    }
  });

  it('creates backup, requires secondary <dialog> confirmation before restore, and genuinely rolls back workspace state', async () => {
    const bridge = new InMemoryDesktopBridge();
    await bridge.invoke('create_account', {
      input: { brand: '备份前品牌', platform: 'B站', displayName: '原始账号' },
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    fireEvent.click(await screen.findByTestId('settings-tab-advanced'));

    expect(
      screen.getByRole('heading', { level: 2, name: '数据目录与备份恢复' }),
    ).toBeInTheDocument();

    // Create backup when 1 account exists
    fireEvent.click(screen.getByTestId('create-backup-btn'));
    const backupOk = await screen.findByTestId('backup-ok-feedback');
    const match = /已创建备份：([^\s]+)/.exec(backupOk.textContent ?? '');
    expect(match).not.toBeNull();
    const createdFileName = match![1];

    // Mutate workspace by adding another account
    await act(async () => {
      await bridge.invoke('create_account', {
        input: { brand: '新增品牌', platform: '抖音', displayName: '新增账号' },
      });
    });
    const afterMutate = await bridge.invoke('get_workspace_snapshot');
    expect((afterMutate as { accounts: unknown[] }).accounts).toHaveLength(2);

    // Click restore -> opens confirmation dialog -> cancel does not restore
    fireEvent.click(screen.getByTestId(`restore-backup-btn-${createdFileName}`));
    const dialog = screen.getByTestId('restore-confirm-dialog');
    expect(dialog).toHaveAttribute('open');
    fireEvent.click(screen.getByTestId('restore-cancel-btn'));
    expect(dialog).not.toHaveAttribute('open');
    const stillTwo = await bridge.invoke('get_workspace_snapshot');
    expect((stillTwo as { accounts: unknown[] }).accounts).toHaveLength(2);

    // Click restore -> confirm -> genuinely restores back to 1 account!
    fireEvent.click(screen.getByTestId(`restore-backup-btn-${createdFileName}`));
    fireEvent.click(screen.getByTestId('restore-confirm-btn'));
    await waitFor(async () => {
      const snap = (await bridge.invoke('get_workspace_snapshot')) as {
        accounts: Array<{ displayName: string }>;
      };
      expect(snap.accounts).toHaveLength(1);
      expect(snap.accounts[0].displayName).toBe('原始账号');
    });
  });

  it('saves Feishu Webhook with masked status, sends interactive test card, and clears cleanly', async () => {
    const bridge = new InMemoryDesktopBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    fireEvent.click(await screen.findByTestId('settings-tab-connections'));

    const details = await screen.findByTestId('feishu-settings-section');
    details.setAttribute('open', 'true');

    const hookSecret = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-99887766';
    fireEvent.change(screen.getByTestId('settings-feishu-webhook-input'), {
      target: { value: hookSecret },
    });
    fireEvent.click(screen.getByTestId('settings-save-feishu-btn'));

    const feedback = await screen.findByTestId('settings-cred-feedback');
    expect(feedback).toHaveTextContent('已保存飞书机器人 Webhook');
    expect(details).not.toHaveTextContent('secret-99887766');

    fireEvent.click(screen.getByTestId('settings-test-feishu-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('settings-cred-feedback')).toHaveTextContent('已发送飞书交互战报卡片');
    });

    fireEvent.click(screen.getByTestId('settings-remove-feishu-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('settings-cred-feedback')).toHaveTextContent('已清除飞书机器人 Webhook');
    });
  });
});

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import {
  InMemoryDesktopBridge,
  TAURI_EVENTS,
  resetDefaultMockBridge,
} from '../../api';
import { getLocalTodayDay, addDaysToCivilDay } from '../../domain/followerTrends';
import { PREFERENCE_KEYS } from '../../state/preferences';
import { WorkspaceProvider } from '../../state/workspace';
import { applyBackendSystemTheme } from '../../styles/theme';
import App from '../../App';
import { TrayApp } from '../TrayApp';
import { TraySparkline } from '../TraySparkline';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

async function seedMultiBrandBridge(bridge: InMemoryDesktopBridge) {
  const today = getLocalTodayDay();
  const yesterday = addDaysToCivilDay(today, -1);
  const twoDaysAgo = addDaysToCivilDay(today, -2);
  const fiveDaysAgo = addDaysToCivilDay(today, -5);

  const bili = (await bridge.invoke('create_account', {
    input: { brand: '品牌甲', platform: 'B站', displayName: '甲站主号' },
  })) as { id: string };
  await bridge.invoke('bind_account', {
    input: { id: bili.id, platform: 'B站', remoteId: '1001' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: bili.id, date: fiveDaysAgo, followersRaw: '11000' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: bili.id, date: yesterday, followersRaw: '12000' },
  });
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: bili.id, date: today, followersRaw: '12348' },
  });

  const xhs = (await bridge.invoke('create_account', {
    input: { brand: '品牌乙', platform: '小红书', displayName: '乙红书号' },
  })) as { id: string };
  await bridge.invoke('record_account_snapshot', {
    input: { accountId: xhs.id, date: twoDaysAgo, followersRaw: '3000' },
  });

  await bridge.invoke('save_credentials', {
    input: {
      monidApiKey: { action: 'set', value: 'monid_live_mock_placeholder_1234' },
    },
  });

  return { bili, xhs };
}

describe('TrayCard (FI-13) TrayApp, TraySparkline & Cross-Window Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-delta-scheme');
    applyBackendSystemTheme(null);
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('renders empty state when workspace has no accounts', async () => {
    window.__INCHWISE_MOCK_BRIDGE__ = new InMemoryDesktopBridge();

    render(
      <WorkspaceProvider>
        <TrayApp />
      </WorkspaceProvider>,
    );

    expect(await screen.findByTestId('tray-empty-state')).toHaveTextContent(
      '还没有账号数据',
    );
    expect(screen.getByTestId('tray-hero-delta-empty')).toHaveTextContent(
      '今日未取数',
    );
    expect(screen.getByTestId('tray-refresh-btn')).toBeDisabled();
  });

  it('renders TraySparkline with dashed line for <2 points and gap-aware segments for missing days', () => {
    const { container, rerender } = render(
      <TraySparkline points={[null, 100, null]} color="#298FF5" />,
    );
    expect(container.querySelectorAll('line')).toHaveLength(1);
    expect(container.querySelectorAll('circle')).toHaveLength(1);
    expect(container.querySelectorAll('path')).toHaveLength(0);

    rerender(
      <TraySparkline
        points={[100, 120, null, 150, null, 180, 210]}
        color="#298FF5"
      />,
    );
    // Two multi-point segments ([100,120] and [180,210]), one isolated middle dot (150), and final hollow circle (210)
    expect(container.querySelectorAll('path')).toHaveLength(2);
    expect(container.querySelectorAll('circle')).toHaveLength(2);
  });

  it('filters multi-brand stats, refreshes accounts, and invokes open_account_from_tray / show_main_window / hide_tray_card', async () => {
    const bridge = new InMemoryDesktopBridge();
    const { bili } = await seedMultiBrandBridge(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(
      <WorkspaceProvider>
        <TrayApp />
      </WorkspaceProvider>,
    );

    expect(await screen.findByTestId('tray-brand-bar')).toBeInTheDocument();
    expect(screen.getByTestId('tray-hero-total')).toHaveTextContent('1.53 万');
    expect(screen.getByTestId('tray-lagging-hint')).toHaveTextContent(
      '1 个账号未更新',
    );
    expect(screen.getByTestId('tray-platform-stale-小红书')).toHaveTextContent(
      '未更新',
    );

    // Filter to 品牌甲
    fireEvent.click(screen.getByTestId('tray-brand-filter-品牌甲'));
    expect(screen.getByTestId('tray-hero-title')).toHaveTextContent(
      '品牌甲 · 粉丝',
    );
    expect(screen.getByTestId('tray-hero-total')).toHaveTextContent('1.23 万');
    expect(screen.queryByTestId('tray-platform-row-小红书')).not.toBeInTheDocument();

    // Switch back to 全部
    fireEvent.click(screen.getByTestId('tray-brand-filter-all'));
    expect(screen.getByTestId('tray-platform-row-小红书')).toBeInTheDocument();

    // Click B站 row -> open_account_from_tray
    fireEvent.click(screen.getByTestId('tray-platform-row-B站'));
    await waitFor(() => {
      expect(bridge.trayInvocations.openAccountFromTrayHistory).toEqual([
        {
          brand: '品牌甲',
          platform: 'B站',
          accountId: bili.id,
        },
      ]);
    });

    // Click refresh button
    fireEvent.click(screen.getByTestId('tray-refresh-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('tray-update-time')).toHaveTextContent(
        '已刷新 1 个账号',
      );
    });

    // Click "打开积微 ↗" -> show_main_window
    fireEvent.click(screen.getByTestId('tray-open-main-btn'));
    await waitFor(() => {
      expect(bridge.trayInvocations.showMainWindowCount).toBe(1);
    });

    // Press Escape -> hide_tray_card
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(bridge.trayInvocations.hideTrayCardCount).toBe(1);
    });
  });

  it('syncs themeOverride, trendColorScheme, and hiddenPlatforms on focus without storage event', async () => {
    const bridge = new InMemoryDesktopBridge();
    await seedMultiBrandBridge(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(
      <WorkspaceProvider>
        <TrayApp />
      </WorkspaceProvider>,
    );
    expect(await screen.findByTestId('tray-platform-row-小红书')).toBeInTheDocument();

    localStorage.setItem(PREFERENCE_KEYS.themeOverride, JSON.stringify('dark'));
    localStorage.setItem(
      PREFERENCE_KEYS.trendColorScheme,
      JSON.stringify('green-up-red-down'),
    );
    localStorage.setItem(
      PREFERENCE_KEYS.hiddenPlatforms,
      JSON.stringify(['小红书']),
    );
    fireEvent.focus(window);

    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(document.documentElement.getAttribute('data-delta-scheme')).toBe(
        'green-up',
      );
      expect(screen.queryByTestId('tray-platform-row-小红书')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('tray-platform-row-B站')).toBeInTheDocument();
  });

  it('navigates main window to target account when receiving tray://navigate-account and toggles native tray visibility from settings', async () => {
    const bridge = new InMemoryDesktopBridge();
    const { xhs } = await seedMultiBrandBridge(bridge);
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');

    render(<App />);
    await screen.findByTestId('runtime-status');

    // Emit tray://navigate-account from tray-card -> switches to accounts tab & selects xhs
    act(() => {
      bridge.emit(TAURI_EVENTS.TRAY_NAVIGATE_ACCOUNT, {
        brand: '品牌乙',
        platform: '小红书',
        accountId: xhs.id,
      });
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: '账号与绑定管理' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('account-detail-header')).toHaveTextContent(
      '乙红书号',
    );

    // Go to settings and toggle tray icon visibility -> invokes set_tray_visible
    fireEvent.click(screen.getByTestId('nav-item-settings'));
    const toggle = await screen.findByTestId('tray-icon-toggle');
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(bridge.trayInvocations.setTrayVisibleHistory).toEqual([false]);
    });
    expect(bridge.getTrayState().trayVisible).toBe(false);
    await waitFor(() => expect(toggle).not.toBeDisabled());

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(bridge.trayInvocations.setTrayVisibleHistory).toEqual([
        false,
        true,
      ]);
    });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(bridge.getTrayState().trayVisible).toBe(true);
  });

  it('syncs trayIconEnabled=false on Tauri startup without calling set_tray_visible when enabled', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.trayIconEnabled, 'false');

    const baseBridge = new InMemoryDesktopBridge();
    const snap = baseBridge.buildWorkspaceSnapshot();

    vi.mocked(tauriCore.invoke).mockImplementation(async (cmd) => {
      if (cmd === 'get_workspace_snapshot') return snap;
      if (cmd === 'get_safe_data_dir') {
        return {
          rootDir: '/tauri/root',
          backupsDir: '/tauri/root/backups',
          isIsolatedRoot: true,
        };
      }
      if (cmd === 'check_local_environment') {
        return { platform: 'macos', readyCount: 4, totalCount: 4, tools: [] };
      }
      if (cmd === 'set_tray_visible') return false;
      throw new Error(`Unexpected command: ${cmd}`);
    });

    render(<App />);

    await waitFor(() => {
      expect(tauriCore.invoke).toHaveBeenCalledWith('set_tray_visible', {
        visible: false,
      });
    });
  });

  it('updates tray-card data-system-theme on system://theme-changed when themeOverride is system', async () => {
    const bridge = new InMemoryDesktopBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(
      <WorkspaceProvider>
        <TrayApp />
      </WorkspaceProvider>,
    );
    await screen.findByTestId('tray-card-root');

    act(() => {
      bridge.emitSystemThemeChanged('dark');
    });
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(document.documentElement.getAttribute('data-system-theme')).toBe('dark');

    act(() => {
      bridge.emitSystemThemeChanged('light');
    });
    expect(document.documentElement.getAttribute('data-system-theme')).toBe('light');
  });

  it('prepares the themed Windows tray before acknowledging that it can open', async () => {
    const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
    try {
      vi.mocked(tauriCore.isTauri).mockReturnValue(true);
      const snapshot = new InMemoryDesktopBridge().buildWorkspaceSnapshot();
      const observeReadiness = vi.fn();
      vi.mocked(tauriCore.invoke).mockImplementation(async (command) => {
        if (command === 'get_workspace_snapshot') return snapshot;
        if (command === 'get_windows_system_theme') return 'dark';
        if (command === 'tray_card_ready') {
          observeReadiness({
            theme: document.documentElement.getAttribute('data-system-theme'),
            shell: document.querySelector('.tray-shell--windows'),
            listeners: vi.mocked(tauriEvent.listen).mock.calls.map(([name]) => name),
          });
          return undefined;
        }
        throw new Error(`Unexpected command: ${command}`);
      });

      const { container } = render(
        <WorkspaceProvider>
          <TrayApp />
        </WorkspaceProvider>,
      );
      await waitFor(() => expect(observeReadiness).toHaveBeenCalledWith({
        theme: 'dark',
        shell: container.querySelector('.tray-shell--windows'),
        listeners: expect.arrayContaining(['tray://opened', 'tray://closed']),
      }));
      const shell = container.querySelector('.tray-shell--windows');
      expect(shell).toBeInTheDocument();
      act(() => window.dispatchEvent(new Event('blur')));
      expect(container.querySelector('.tray-shell--windows')).toBe(shell);
    } finally {
      platform.mockRestore();
    }
  });

  it('deduplicates paired focus and tray://opened events so one open triggers a single smooth presentation', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    const baseBridge = new InMemoryDesktopBridge();
    const snap = baseBridge.buildWorkspaceSnapshot();
    const listeners = new Map<string, (ev: { payload: unknown }) => void>();

    vi.mocked(tauriCore.invoke).mockImplementation(async (cmd) => {
      if (cmd === 'get_workspace_snapshot') return snap;
      throw new Error(`Unexpected command: ${cmd}`);
    });
    vi.mocked(tauriEvent.listen).mockImplementation(async (event, cb) => {
      listeners.set(event, cb as (ev: { payload: unknown }) => void);
      return () => {
        listeners.delete(event);
      };
    });

    const { container } = render(
      <WorkspaceProvider>
        <TrayApp />
      </WorkspaceProvider>,
    );
    await screen.findByTestId('tray-card-root');
    await waitFor(() => expect(listeners.has('tray://opened')).toBe(true));

    // Close tray -> shell transitions to pre-open hidden state
    act(() => {
      listeners.get('tray://closed')?.({ payload: undefined });
    });
    expect(container.querySelector('.tray-shell--closed')).toBeTruthy();

    // Open emits both focus and tray://opened back-to-back -> shell mounts once without double animation
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    const shellAfterFocus = container.querySelector('.tray-shell--open');
    expect(shellAfterFocus).toBeTruthy();

    act(() => {
      listeners.get('tray://opened')?.({ payload: undefined });
    });
    const shellAfterEvent = container.querySelector('.tray-shell--open');
    expect(shellAfterEvent).toBe(shellAfterFocus);
  });
});

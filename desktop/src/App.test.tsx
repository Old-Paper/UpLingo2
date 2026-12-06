import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import {
  InMemoryDesktopBridge,
  resetDefaultMockBridge,
  type WorkspaceSnapshotDto,
} from './api';
import { PREFERENCE_KEYS } from './state/preferences';
import App from './App';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

describe('App M2-1 Sketchbook Shell, Navigation & Startup Diagnostics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-delta-scheme');
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('launches non-blocking on first launch outside Tauri, opens BYOK wizard on demand, and renders 6-tab navigation shell', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);

    render(<App />);

    expect(await screen.findByTestId('runtime-status')).toHaveTextContent(
      '当前处于独立 Web 预览环境（内存模拟工作区），未连接 Tauri 原生宿主。',
    );
    expect(tauriCore.invoke).not.toHaveBeenCalled();

    // Non-blocking cold start: BYOK wizard stays closed until user opens it via goto-configure-key
    const dialog = screen.getByTestId('byok-wizard-dialog');
    expect(dialog).not.toHaveAttribute('open');

    fireEvent.click(await screen.findByTestId('goto-configure-key'));
    await waitFor(() => {
      expect(dialog).toHaveAttribute('open');
    });

    // Dismiss via "暂不配密钥" -> "直接进入工作区"
    fireEvent.click(screen.getByTestId('gateway-option-none'));
    fireEvent.click(screen.getByTestId('wizard-skip-gateway-finish'));

    await waitFor(() => {
      expect(dialog).not.toHaveAttribute('open');
    });

    // Verify 6 navigation entries
    expect(screen.getByTestId('nav-item-today')).toHaveAttribute('aria-current', 'page');
    for (const tab of ['schedule', 'review', 'accounts', 'benchmarks', 'settings'] as const) {
      expect(screen.getByTestId(`nav-item-${tab}`)).toBeInTheDocument();
    }

    // Navigate via clicks & keyboard shortcuts
    fireEvent.click(screen.getByTestId('nav-item-review'));
    expect(screen.getByTestId('review-page')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '2', metaKey: true });
    expect(screen.getByTestId('schedule-page')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '5', ctrlKey: true });
    expect(screen.getByTestId('benchmark-page')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
  });

  it('does not auto-open BYOK wizard when onboardingCompleted is already true', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');

    render(<App />);

    await screen.findByTestId('runtime-status');
    expect(screen.getByTestId('byok-wizard-dialog')).not.toHaveAttribute('open');

    // Reopen via KeySetupPrompt
    fireEvent.click(screen.getByTestId('goto-configure-key'));
    expect(screen.getByTestId('byok-wizard-dialog')).toHaveAttribute('open');
  });

  it('displays non-blocking startupStatus diagnostic banner when ready=false and allows directory inspection', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');

    const baseBridge = new InMemoryDesktopBridge();
    const brokenSnapshot: WorkspaceSnapshotDto = {
      ...baseBridge.buildWorkspaceSnapshot(),
      startupStatus: {
        ready: false,
        startupError: 'state.json 校验和不匹配，已拒绝覆盖磁盘',
      },
      safeDataDir: '/mock/broken-root',
    };
    const openDirSpy = vi.fn();

    window.__INCHWISE_MOCK_BRIDGE__ = {
      invoke: async (cmd) => {
        if (cmd === 'get_workspace_snapshot') return brokenSnapshot;
        if (cmd === 'get_safe_data_dir') {
          return {
            rootDir: '/mock/broken-root',
            backupsDir: '/mock/broken-root/backups',
            isIsolatedRoot: true,
          };
        }
        return baseBridge.invoke(cmd);
      },
      listen: baseBridge.listen.bind(baseBridge),
      openLocalDirectory: openDirSpy,
    };

    render(<App />);

    const banner = await screen.findByTestId('startup-error-banner');
    expect(banner).toHaveTextContent('state.json 校验和不匹配');
    expect(banner).toHaveTextContent('/mock/broken-root');

    fireEvent.click(screen.getByTestId('open-backup-dir-btn'));
    await waitFor(() => {
      expect(openDirSpy).toHaveBeenCalledWith('/mock/broken-root/backups');
    });

    // Non-blocking: user can still switch tabs
    fireEvent.click(screen.getByTestId('nav-item-accounts'));
    expect(screen.getByRole('heading', { level: 1, name: '账号与绑定管理' })).toBeInTheDocument();
  });

  it('shows persist warning banner when lastPersistWarning is set and navigates to backup settings', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');

    const baseBridge = new InMemoryDesktopBridge();
    const warnSnapshot: WorkspaceSnapshotDto = {
      ...baseBridge.buildWorkspaceSnapshot(),
      lastPersistWarning: '上次备份轮转跳过旧文件',
    };

    window.__INCHWISE_MOCK_BRIDGE__ = {
      invoke: async (cmd, args) => {
        if (cmd === 'get_workspace_snapshot') return warnSnapshot;
        return baseBridge.invoke(cmd, args);
      },
      listen: baseBridge.listen.bind(baseBridge),
    };

    render(<App />);

    const banner = await screen.findByTestId('persist-warning-banner');
    expect(banner).toHaveTextContent('上次备份轮转跳过旧文件');

    fireEvent.click(screen.getByTestId('check-backups-btn'));
    await waitFor(() => {
      expect(banner).toHaveTextContent('当前可用备份 1 份');
    });

    fireEvent.click(screen.getByTestId('goto-backup-restore-btn'));
    expect(screen.getByRole('heading', { level: 2, name: '数据目录与备份恢复' })).toBeInTheDocument();
    expect(await screen.findByText(/state-2026-11-26-090000\.json/)).toBeInTheDocument();
  });

  it('ignores stale out-of-order snapshot responses under StrictMode in Tauri runtime', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');

    const baseBridge = new InMemoryDesktopBridge();
    const baseSnap = baseBridge.buildWorkspaceSnapshot();
    let resolveFirst!: (val: WorkspaceSnapshotDto) => void;
    let callCount = 0;

    vi.mocked(tauriCore.invoke).mockImplementation((cmd) => {
      if (cmd === 'get_workspace_snapshot') {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<WorkspaceSnapshotDto>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve({ ...baseSnap, revision: 99 });
      }
      if (cmd === 'get_safe_data_dir') {
        return Promise.resolve({
          rootDir: '/tauri/root',
          backupsDir: '/tauri/root/backups',
          isIsolatedRoot: true,
        });
      }
      return Promise.reject(new Error(`Unexpected command: ${cmd}`));
    });

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    const status = await screen.findByTestId('runtime-status');
    await waitFor(() => {
      expect(status).toHaveTextContent('rev 99');
    });

    resolveFirst({ ...baseSnap, revision: 1 });
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByTestId('runtime-status')).toHaveTextContent('rev 99');
    expect(screen.getByTestId('runtime-status')).not.toHaveTextContent('rev 1)');
  });
});

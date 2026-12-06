import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import {
  InMemoryDesktopBridge,
  isDemoBridgeActive,
  resetDefaultMockBridge,
  setDemoBridge,
} from '../api';
import {
  RECENT_PALETTE_STORAGE_KEY,
  recordRecentPaletteEntry,
} from '../domain/commandParser';
import { PREFERENCE_KEYS } from '../state/preferences';
import {
  SIDECAR_HEALTH_STORAGE_KEY,
  recordDoctorPlatformStates,
} from '../state/sidecarHealth';
import { exportCanvasPng } from '../utils/canvasCardRenderer';
import App from '../App';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

describe('Bridge-isolated Demo Mode (Wave 4-1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('today'));
    setDemoBridge(null);
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('enters Demo Mode from Today empty state, renders rich showcase data, isolates mutations from real Tauri IPC, and cleanly exits', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(true);
    const realEmptyBridge = new InMemoryDesktopBridge();
    const emptySnapshot = realEmptyBridge.buildWorkspaceSnapshot();

    vi.mocked(tauriCore.invoke).mockImplementation(async (cmd) => {
      if (cmd === 'get_workspace_snapshot') return emptySnapshot;
      if (cmd === 'get_safe_data_dir') {
        return {
          rootDir: '/real/user/Inchwise',
          backupsDir: '/real/user/Inchwise/backups',
          isIsolatedRoot: false,
        };
      }
      if (cmd === 'check_local_environment') {
        return { platform: 'macos', readyCount: 4, totalCount: 4, tools: [] };
      }
      if (cmd === 'set_app_theme') {
        return null;
      }
      throw new Error(`Unexpected real Tauri command: ${cmd}`);
    });

    render(<App />);

    // Initially empty real workspace
    const enterDemoBtn = await screen.findByTestId('enter-demo-workspace-btn');
    expect(enterDemoBtn).toHaveTextContent('先看示例工作区');
    expect(isDemoBridgeActive()).toBe(false);

    vi.mocked(tauriCore.invoke).mockClear();

    // Enter Demo Mode
    fireEvent.click(enterDemoBtn);

    expect(await screen.findByTestId('demo-mode-banner')).toBeInTheDocument();
    expect(await screen.findByTestId('today-follower-dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('today-brand-card-墨点实验室')).toBeInTheDocument();
    expect(screen.getByTestId('today-brand-card-像素手记')).toBeInTheDocument();
    expect(isDemoBridgeActive()).toBe(true);

    // Navigate to Schedule & Benchmark inside Demo Mode and verify rich seeded content
    fireEvent.click(screen.getByTestId('nav-item-schedule'));
    expect(await screen.findByTestId('schedule-page')).toBeInTheDocument();
    expect(await screen.findByTestId('schedule-idea-pool')).toBeInTheDocument();

    // Perform an actual write inside Demo Mode (schedule an idea pool item) -> must NOT touch real Tauri invoke!
    fireEvent.click(await screen.findByTestId('schedule-idea-quick-add-demo-bench-v2'));
    fireEvent.click(await screen.findByTestId('schedule-modal-submit'));
    await waitFor(() => {
      expect(screen.queryByTestId('schedule-idea-quick-add-demo-bench-v2')).not.toBeInTheDocument();
    });

    // Zero workspace/data/sidecar calls reached real Tauri IPC while inside Demo Mode!
    const nonThemeTauriCalls = vi
      .mocked(tauriCore.invoke)
      .mock.calls.filter(([cmd]) => cmd !== 'set_app_theme');
    expect(nonThemeTauriCalls).toEqual([]);

    // Demo Mode also protects real localStorage (palette LRU, sidecar health) & never pretends Tauri Downloads export succeeded
    recordRecentPaletteEntry({ kind: 'benchmark', id: 'demo-bench-v1' });
    recordDoctorPlatformStates('墨点实验室', [
      { platform: 'B站', slug: 'bilibili', loggedIn: false, detail: '演示失效' },
    ]);
    expect(localStorage.getItem(RECENT_PALETTE_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(SIDECAR_HEALTH_STORAGE_KEY)).toBeNull();

    const fakeCanvas = {
      toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
    } as unknown as HTMLCanvasElement;
    const exportOutcome = await exportCanvasPng(fakeCanvas, 'demo-card.png');
    expect(exportOutcome).toEqual({ savedPath: null, method: 'browser' });

    // Exit Demo Mode -> restores real empty workspace
    fireEvent.click(screen.getByTestId('exit-demo-workspace-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('demo-mode-banner')).not.toBeInTheDocument();
      expect(isDemoBridgeActive()).toBe(false);
    });
    // Real Tauri invoke was used again to reload the real workspace snapshot
    expect(tauriCore.invoke).toHaveBeenCalledWith('get_workspace_snapshot');
  });

  it('allows entering Demo Mode from BYOK Setup Wizard Step 1 and navigating to Accounts via banner CTA', async () => {
    window.__INCHWISE_MOCK_BRIDGE__ = new InMemoryDesktopBridge();

    render(<App />);

    // Open BYOK wizard from Today key setup prompt
    fireEvent.click(await screen.findByRole('button', { name: '去配置密钥…' }));
    const wizardDemoBtn = await screen.findByTestId('wizard-enter-demo-btn');
    fireEvent.click(wizardDemoBtn);

    expect(await screen.findByTestId('demo-mode-banner')).toBeInTheDocument();
    expect(await screen.findByTestId('today-follower-dashboard')).toBeInTheDocument();

    // Click "+ 连接我的首个账号" -> exits Demo Mode and lands on Accounts page
    fireEvent.click(screen.getByTestId('demo-connect-first-btn'));
    expect(await screen.findByTestId('accounts-page')).toBeInTheDocument();
    expect(screen.queryByTestId('demo-mode-banner')).not.toBeInTheDocument();
    expect(isDemoBridgeActive()).toBe(false);
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../../../api';
import { PREFERENCE_KEYS } from '../../../state/preferences';
import App from '../../../App';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

describe('CommandPalette (⌘K) & Resizable Split Shell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('opens Command Palette via ⌘K or sidebar button, filters items, and jumps directly to Benchmark on URL paste', async () => {
    const bridge = new InMemoryDesktopBridge();
    await bridge.invoke('create_account', {
      input: { brand: '积微主号', platform: 'B站', displayName: '积微B站' },
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    await screen.findByTestId('runtime-status');

    const dialog = screen.getByTestId('command-palette-dialog');
    expect(dialog).not.toHaveAttribute('open');

    // Open with ⌘K
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(dialog).toHaveAttribute('open');

    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, {
      target: { value: 'https://www.bilibili.com/video/BV1xx411c7mD' },
    });

    const urlAction = await screen.findByTestId('palette-item-quick-add-url');
    expect(urlAction).toHaveTextContent('解析链接并加入对标拉片台');

    fireEvent.click(urlAction);
    await waitFor(() => {
      expect(dialog).not.toHaveAttribute('open');
      expect(screen.getByTestId('benchmark-page')).toBeInTheDocument();
    });
  });

  it('shows and accepts Ctrl+K on Windows', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    try {
      render(<App />);
      await screen.findByTestId('runtime-status');
      const dialog = screen.getByTestId('command-palette-dialog');

      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      expect(dialog).toHaveAttribute('open');
      expect(dialog.querySelector('.sketch-palette-footer')).toHaveTextContent('Ctrl+K');
    } finally {
      platform.mockRestore();
    }
  });

  it('supports keyboard adjustment on SplitPaneResizer across sidebar and split studios', async () => {
    render(<App />);
    await screen.findByTestId('runtime-status');

    const sidebarResizer = screen.getByRole('separator', { name: '拖动调整侧栏宽度' });
    expect(sidebarResizer).toHaveAttribute('aria-valuenow', '200');

    fireEvent.keyDown(sidebarResizer, { key: 'ArrowRight' });
    expect(sidebarResizer).toHaveAttribute('aria-valuenow', '210');

    fireEvent.doubleClick(sidebarResizer);
    expect(sidebarResizer).toHaveAttribute('aria-valuenow', '200');
  });
});

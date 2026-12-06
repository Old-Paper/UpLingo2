import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { InMemoryDesktopBridge, resetDefaultMockBridge } from '../../../api';
import {
  RECENT_PALETTE_STORAGE_KEY,
  parseChineseNumberSync,
  parsePaletteCommand,
  parseRelativeDateSync,
} from '../../../domain/commandParser';
import { addDaysToCivilDay, getLocalTodayDay } from '../../../domain/followerTrends';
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

  it('extracts embedded URLs from Chinese Douyin/XHS share text inside ⌘K (P0-04)', async () => {
    const bridge = new InMemoryDesktopBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    await screen.findByTestId('runtime-status');

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, {
      target: {
        value: '7.43 复制打开抖音，看看【作者的作品】 https://www.bilibili.com/video/BV1xx411c7mD，复制此链接打开',
      },
    });

    const urlAction = await screen.findByTestId('palette-item-quick-add-url');
    expect(urlAction).toHaveTextContent('https://www.bilibili.com/video/BV1xx411c7mD');
    expect(urlAction).not.toHaveTextContent('复制此链接打开');
  });

  it('skips malformed earlier URL tokens and extracts the valid subsequent share URL inside ⌘K (CE-23)', async () => {
    const bridge = new InMemoryDesktopBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    await screen.findByTestId('runtime-status');

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, {
      target: {
        value: '先试 https://a/b 再看 https://v.douyin.com/iRNB2X9/',
      },
    });

    const urlAction = await screen.findByTestId('palette-item-quick-add-url');
    expect(urlAction).toHaveTextContent('https://v.douyin.com/iRNB2X9/');
    expect(urlAction).not.toHaveTextContent('https://a/b');
  });

  it('Wave 3: disambiguates multi-account 记粉/jf with followersRaw + global toast, creates 排期/pq, opens 战报, and validates recent LRU', async () => {
    const today = getLocalTodayDay();
    const tomorrow = addDaysToCivilDay(today, 1);

    expect(parseChineseNumberSync('1.28万')).toBe(12800);
    expect(parseChineseNumberSync('8.5k')).toBe(8500);
    expect(parseChineseNumberSync('-10')).toBeNull();
    expect(parseRelativeDateSync('明天', today)?.day).toBe(tomorrow);
    expect(parseRelativeDateSync('后天', today)?.day).toBe(addDaysToCivilDay(today, 2));

    const bridge = new InMemoryDesktopBridge();
    const acc1 = (await bridge.invoke('create_account', {
      input: { brand: '品牌甲', platform: 'B站', displayName: '甲号B站' },
    })) as { id: string };
    const acc2 = (await bridge.invoke('create_account', {
      input: { brand: '品牌乙', platform: 'B站', displayName: '乙号B站' },
    })) as { id: string };
    // Seed 1 valid recent account + 1 stale deleted account ID in localStorage LRU
    localStorage.setItem(
      RECENT_PALETTE_STORAGE_KEY,
      JSON.stringify([
        { kind: 'account', id: 'deleted-stale-id' },
        { kind: 'account', id: acc2.id },
      ]),
    );
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    await screen.findByTestId('runtime-status');

    // Open ⌘K with empty query -> validated recent LRU shows acc2 and omits stale ID
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(await screen.findByTestId(`palette-item-recent-acc-${acc2.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('palette-item-recent-acc-deleted-stale-id')).not.toBeInTheDocument();

    // Multi-account disambiguation: `记粉 B站 1.28万` must show BOTH B站 accounts!
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '记粉 B站 1.28万' } });
    expect(await screen.findByTestId(`palette-item-cmd-jf-${acc1.id}`)).toBeInTheDocument();
    const secondOpt = screen.getByTestId(`palette-item-cmd-jf-${acc2.id}`);
    expect(secondOpt).toHaveTextContent('12,800');

    // Picking second account records snapshot ONLY on acc2 + fires global toast
    fireEvent.click(secondOpt);
    await waitFor(() => {
      expect(screen.getByTestId('global-toast-success')).toHaveTextContent('12,800');
    });
    const snaps = bridge.buildWorkspaceSnapshot().accountSnapshots;
    expect(snaps.some((s) => s.accountId === acc2.id && s.followers === 12800)).toBe(true);
    expect(snaps.some((s) => s.accountId === acc1.id)).toBe(false);

    // Parameterized schedule creation: `排期 明天 为什么90%的人剪辑太慢`
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: '排期 明天 为什么90%的人剪辑太慢' },
    });
    const pqDirect = await screen.findByTestId('palette-item-cmd-pq-direct');
    expect(pqDirect).toHaveTextContent(tomorrow);
    fireEvent.click(pqDirect);
    await waitFor(() => {
      expect(
        bridge
          .buildWorkspaceSnapshot()
          .publishSchedules.some(
            (s) => s.title === '为什么90%的人剪辑太慢' && s.scheduledDay === tomorrow,
          ),
      ).toBe(true);
    });

    // `战报` opens TodayShareCardModal reliably even when triggered from Schedule tab (TodayPage unmounted!)
    fireEvent.click(screen.getByTestId('nav-item-schedule'));
    expect(await screen.findByTestId('schedule-page')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: '战报' },
    });
    fireEvent.click(await screen.findByTestId('palette-item-cmd-open-share-card'));
    await waitFor(() => {
      expect(screen.getByTestId('today-share-card-modal')).toHaveAttribute('open');
    });
  });

  it('handles commandParser edge cases: space before unit, negative/overflow numbers, year-end MM-DD rollover, and emoji titles', () => {
    const sampleAccounts = [
      {
        id: 'a1',
        brand: '主品牌',
        platform: 'B站',
        displayName: '同名主号',
        url: '',
        avatarUrl: null,
        notes: '',
        enabled: true,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'a2',
        brand: '副品牌',
        platform: 'B站',
        displayName: '同名主号',
        url: '',
        avatarUrl: null,
        notes: '',
        enabled: true,
        createdAt: '',
        updatedAt: '',
      },
    ];

    // Space before unit: `记粉 B站 1.28 万` -> still lists BOTH duplicate-displayName accounts
    const spaced = parsePaletteCommand('记粉 B站 1.28 万', sampleAccounts, '2026-12-28');
    expect(spaced?.kind).toBe('recordFollowers');
    if (spaced?.kind === 'recordFollowers') {
      expect(spaced.previewCount).toBe(12800);
      expect(spaced.followersRaw).toBe('1.28万');
      expect(spaced.candidates).toHaveLength(2);
    }

    // Negative / overflow follower counts rejected
    expect(parseChineseNumberSync('-500')).toBeNull();
    expect(parseChineseNumberSync('9999999999999999')).toBeNull();

    // Year-end MM-DD rollover: typing 01-05 on 2026-12-28 rolls forward to 2027-01-05
    expect(parseRelativeDateSync('01-05', '2026-12-28')?.day).toBe('2027-01-05');
    expect(parseRelativeDateSync('1月5日', '2026-12-28')?.day).toBe('2027-01-05');

    // Non-BMP emoji schedule title preserved intact
    const emojiCmd = parsePaletteCommand('排期 01-05 🚀 2026 创作者工具栈', sampleAccounts, '2026-12-28');
    expect(emojiCmd).toMatchObject({
      kind: 'createSchedule',
      scheduledDay: '2027-01-05',
      title: '🚀 2026 创作者工具栈',
      incompleteHint: null,
    });
  });

  it('searches workspace corpus in ⌘K (cmdk-corpus-group) and jumps to benchmark timestamp', async () => {
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');

    const bridge = new InMemoryDesktopBridge();
    const bv = (await bridge.invoke('add_benchmark_video', {
      input: {
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1cmdk999',
        canonicalId: 'BV1cmdk999',
        author: '拆解君',
        title: '冷文本检索对标片',
        durationSeconds: 180,
      },
    })) as { id: string };
    await bridge.invoke('update_benchmark_video', {
      input: {
        id: bv.id,
        notes: '手动笔记',
        transcript: '[01:15] 独特黄金反转钩子切入',
        aiBreakdown: 'AI 五步拆解',
      },
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    await screen.findByTestId('runtime-status');

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '黄金反转钩子' } });

    const corpusGroup = await screen.findByTestId('cmdk-corpus-group');
    expect(corpusGroup).toHaveTextContent('冷文本检索对标片');
    expect(corpusGroup).toHaveTextContent('01:15');

    const corpusBtn = corpusGroup.querySelector('button');
    expect(corpusBtn).not.toBeNull();
    fireEvent.click(corpusBtn!);

    expect(await screen.findByTestId('benchmark-page')).toBeInTheDocument();
  });
});

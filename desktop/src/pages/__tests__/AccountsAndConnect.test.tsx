import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import {
  InMemoryDesktopBridge,
  resetDefaultMockBridge,
  type GatewayCandidate,
} from '../../api';
import { getLocalTodayDay, addDaysToCivilDay } from '../../domain/followerTrends';
import { PREFERENCE_KEYS } from '../../state/preferences';
import App from '../../App';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

async function setupAccountsBridge() {
  const bridge = new InMemoryDesktopBridge();
  await bridge.invoke('save_credentials', {
    input: { monidApiKey: { action: 'set', value: 'monid_sample_key_9999' } },
  });

  const accB = (await bridge.invoke('create_account', {
    input: {
      brand: '积微主号',
      platform: 'B站',
      displayName: '积微B站',
      followerBindingId: 'b-100',
    },
  })) as { id: string; brand: string; displayName: string };

  const accDy = (await bridge.invoke('create_account', {
    input: {
      brand: '积微主号',
      platform: '抖音',
      displayName: '积微抖音',
    },
  })) as { id: string; brand: string; displayName: string };

  const accOther = (await bridge.invoke('create_account', {
    input: {
      brand: '副品牌',
      platform: '小红书',
      displayName: '副品牌小红书',
    },
  })) as { id: string; brand: string; displayName: string };

  return { bridge, accB, accDy, accOther };
}

describe('AccountsPage & AccountConnectModal (FI-12b) comprehensive behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(PREFERENCE_KEYS.onboardingCompleted, 'true');
    localStorage.setItem(PREFERENCE_KEYS.activeTab, JSON.stringify('accounts'));
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-delta-scheme');
    delete window.__INCHWISE_MOCK_BRIDGE__;
    resetDefaultMockBridge();
    vi.mocked(tauriCore.isTauri).mockReturnValue(false);
    vi.mocked(tauriEvent.listen).mockResolvedValue(() => {});
  });

  it('supports brand tree selection, inline rename_brand with conflict guard, and AccountConnectModal create/connect/edit + WeChat/X flows', async () => {
    const { bridge } = await setupAccountsBridge();
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);

    expect(await screen.findByTestId('brand-tree-item-积微主号')).toBeInTheDocument();

    // Rename brand with conflict error -> then valid rename
    fireEvent.click(screen.getByTestId('rename-brand-btn-积微主号'));
    const renameInput = screen.getByTestId('rename-brand-input');
    fireEvent.change(renameInput, { target: { value: '副品牌' } });
    fireEvent.click(screen.getByTestId('rename-brand-save-btn'));
    expect(await screen.findByTestId('rename-brand-error')).toHaveTextContent('目标品牌名称已存在');

    fireEvent.change(renameInput, { target: { value: '积微核心' } });
    fireEvent.click(screen.getByTestId('rename-brand-save-btn'));
    expect(await screen.findByTestId('brand-tree-item-积微核心')).toBeInTheDocument();

    // Open AccountConnectModal in create mode: already-added B站 & 抖音 are disabled
    fireEvent.click(screen.getByTestId('accounts-header-create-btn'));
    const modal = screen.getByTestId('account-connect-modal');
    expect(modal).toHaveAttribute('open');
    expect(screen.getByTestId('platform-tile-B站')).toBeDisabled();
    expect(screen.getByTestId('platform-tile-抖音')).toBeDisabled();
    expect(screen.getByTestId('platform-tile-X')).not.toBeDisabled();

    // Select X -> lookup button hidden, handle normalized to https://x.com/...
    fireEvent.click(screen.getByTestId('platform-tile-X'));
    expect(screen.queryByTestId('connect-lookup-btn')).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId('connect-social-handle-input'), {
      target: { value: '@inchwise_x' },
    });
    expect(screen.getByTestId('connect-url-input')).toHaveValue('https://x.com/inchwise_x');

    // Select 视频号 -> WeChat sidecar quick entry creates local account & shows guide
    fireEvent.click(screen.getByTestId('platform-tile-视频号'));
    expect(screen.getByTestId('wechat-sidecar-quick-entry')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('open-wechat-sidecar-btn'));

    expect(await screen.findByTestId('sidecar-guide-card')).toBeInTheDocument();
    await waitFor(() => {
      expect(modal).not.toHaveAttribute('open');
    });
  });

  it('invalidates stale resolve_gateway_account responses via requestSeqRef on rapid lookups, platform switch, and close', async () => {
    const { bridge } = await setupAccountsBridge();
    let resolveSlow!: (val: GatewayCandidate[]) => void;
    let callCount = 0;
    const baseInvoke = bridge.invoke.bind(bridge);

    window.__INCHWISE_MOCK_BRIDGE__ = {
      listen: bridge.listen.bind(bridge),
      invoke: async (cmd, args) => {
        if (cmd === 'resolve_gateway_account') {
          callCount += 1;
          if (callCount === 1) {
            return new Promise<GatewayCandidate[]>((resolve) => {
              resolveSlow = resolve;
            });
          }
          return [
            {
              id: 'fast-uid-2',
              name: '快速结果账号',
              handle: '@fast_creator',
              avatarUrl: null,
              followers: 8888,
              profileUrl: 'https://example.com/@fast',
            },
          ];
        }
        return baseInvoke(cmd, args);
      },
    };

    render(<App />);
    await screen.findByTestId('accounts-header-create-btn');

    fireEvent.click(screen.getByTestId('accounts-header-create-btn'));
    fireEvent.click(screen.getByTestId('platform-tile-YouTube'));

    const lookupInput = screen.getByTestId('connect-lookup-input');
    const lookupBtn = screen.getByTestId('connect-lookup-btn');

    // First slow lookup
    fireEvent.change(lookupInput, { target: { value: 'slow-query' } });
    fireEvent.click(lookupBtn);

    // Second fast lookup before first resolves
    fireEvent.change(lookupInput, { target: { value: 'fast-query' } });
    fireEvent.click(lookupBtn);

    const preview = await screen.findByTestId('connect-candidate-preview');
    expect(preview).toHaveTextContent('快速结果账号');

    // Now slow first response arrives -> MUST NOT overwrite fast result!
    resolveSlow([
      {
        id: 'stale-uid-1',
        name: '过期慢请求结果',
        handle: '@stale',
        avatarUrl: null,
        followers: 100,
        profileUrl: null,
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByTestId('connect-candidate-preview')).toHaveTextContent('快速结果账号');
    expect(screen.getByTestId('connect-candidate-preview')).not.toHaveTextContent('过期慢请求结果');

    // Switch platform clears candidates and invalidates pending draft
    fireEvent.click(screen.getByTestId('platform-tile-TikTok'));
    expect(screen.queryByTestId('connect-candidate-preview')).not.toBeInTheDocument();
  });

  it('handles pending snapshot conflict detection, force approve, reject, and scan_agent_inbox', async () => {
    const { bridge, accB } = await setupAccountsBridge();
    const today = getLocalTodayDay();

    // Active snapshot captured later
    await bridge.invoke('record_account_snapshot', {
      input: {
        accountId: accB.id,
        date: today,
        followers: 15000,
        capturedAt: `${today}T14:00:00Z`,
        source: 'manual',
      },
    });

    // Queue inbox batch with an older capturedAt -> creates newerActiveConflict!
    bridge.queueAgentInboxBatch(
      [
        {
          accountId: accB.id,
          date: today,
          followers: 14800,
          capturedAt: `${today}T09:00:00Z`,
          source: 'agent:browser',
          submittedBy: 'sidecar',
        },
      ],
      ['corrupt-drop.json'],
      ['ok-drop.json'],
    );

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    // Empty pending queue is completely hidden
    expect(await screen.findByTestId('brand-account-tree')).toBeInTheDocument();
    expect(screen.queryByTestId('pending-review-section')).not.toBeInTheDocument();

    // Scan inbox via Sidecar guide card
    fireEvent.click(screen.getByTestId('accounts-toggle-sidecar-btn'));
    const scanBtn = await screen.findByTestId('sidecar-scan-inbox-btn');
    fireEvent.click(scanBtn);

    expect(await screen.findByTestId('pending-count-badge')).toHaveTextContent('待确认 1 条');
    expect(screen.getByTestId('inbox-rejected-files')).toHaveTextContent('corrupt-drop.json');

    const pendingList = await bridge.invoke('list_pending_snapshots');
    const pendingId = (pendingList as Array<{ snapshot: { id: string } }>)[0].snapshot.id;
    expect(screen.getByTestId(`conflict-alert-${pendingId}`)).toBeInTheDocument();

    // Force approve overwrites active snapshot with previousValuesNote audit trail
    fireEvent.click(screen.getByTestId(`force-approve-${pendingId}`));
    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('待确认 0 条');
    });

    expect(await screen.findByTestId(`snapshot-audit-${today}`)).toHaveTextContent(
      '覆盖前',
    );
  });

  it('supports cross-page Cmd/Ctrl+Z delete undo while respecting editable element and modal dialog guards', async () => {
    const { bridge, accB, accDy } = await setupAccountsBridge();
    const today = getLocalTodayDay();
    await bridge.invoke('record_account_snapshot', {
      input: { accountId: accB.id, date: today, followers: 12000, source: 'manual' },
    });
    window.__INCHWISE_MOCK_BRIDGE__ = bridge;

    render(<App />);
    await screen.findByTestId('account-detail-header');

    // Delete active account (accB) via overflow menu.
    // The accounts page is lazily loaded, so the tree can be replaced by a remount
    // right after a query resolves. Clicking a detached node silently does nothing,
    // so retry the open until the menu actually exists instead of asserting once.
    await waitFor(() => {
      if (!screen.queryByTestId('account-delete-btn')) {
        fireEvent.click(screen.getByTestId('account-more-menu-btn'));
      }
      expect(screen.getByTestId('account-delete-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('account-delete-btn'));
    fireEvent.click(screen.getByTestId('account-confirm-delete-btn'));

    const undoToast = await screen.findByTestId('account-undo-toast');
    expect(undoToast).toHaveTextContent('积微B站');

    // Switch to Today page -> toast remains & editable input must NOT hijack Cmd+Z
    fireEvent.click(screen.getByTestId('nav-item-today'));
    expect(screen.getByTestId('account-undo-toast')).toBeInTheDocument();

    // Open BYOK wizard dialog -> Cmd+Z inside open <dialog> must NOT trigger account undo
    fireEvent.click(screen.getByTestId('nav-item-settings'));
    fireEvent.click(screen.getByTestId('settings-tab-connections'));
    fireEvent.click(screen.getByTestId('reopen-wizard-btn'));
    expect(screen.getByTestId('byok-wizard-dialog')).toHaveAttribute('open');
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(screen.queryByTestId('account-undo-feedback')).not.toBeInTheDocument();

    // Close wizard dialog
    fireEvent.click(screen.getByRole('button', { name: '关闭引导向导' }));

    // Focus an <input> on Accounts page -> Ctrl+Z on input must NOT trigger account undo
    fireEvent.click(screen.getByTestId('nav-item-accounts'));
    const followersInput = await screen.findByTestId('manual-followers-input');
    fireEvent.keyDown(followersInput, { key: 'z', ctrlKey: true });
    expect(screen.getByTestId('account-undo-toast')).toBeInTheDocument();

    // Press Cmd+Z on window (non-editable, no dialog open) -> restores accB and its snapshot!
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() => {
      expect(screen.getByTestId('account-undo-feedback')).toHaveTextContent('已恢复账号「积微B站」');
    });
    expect(await screen.findByTestId(`snapshot-row-${today}`)).toBeInTheDocument();

    // Verify single-slot tombstone: deleting accB then accDy overwrites accB's undoId
    fireEvent.click(screen.getByTestId('account-more-menu-btn'));
    fireEvent.click(screen.getByTestId('account-delete-btn'));
    fireEvent.click(screen.getByTestId('account-confirm-delete-btn'));
    await screen.findByTestId('account-undo-toast');

    // Delete second account accDy
    fireEvent.click(screen.getByTestId(`brand-platform-row-${accDy.id}`));
    fireEvent.click(screen.getByTestId('account-more-menu-btn'));
    fireEvent.click(screen.getByTestId('account-delete-btn'));
    fireEvent.click(screen.getByTestId('account-confirm-delete-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('account-undo-toast')).toHaveTextContent('积微抖音');
    });
  });

  it('validates manual snapshot Chinese numbers, pagination (14 rows), CSV import preview/commit, and work cover fallback', async () => {
    const { bridge, accB } = await setupAccountsBridge();
    const today = getLocalTodayDay();

    // Seed 16 days of snapshots to verify 14-row pagination toggle
    for (let i = 1; i <= 16; i++) {
      const day = addDaysToCivilDay(today, -i);
      await bridge.invoke('record_account_snapshot', {
        input: { accountId: accB.id, date: day, followers: 10000 + i * 10, source: 'manual' },
      });
    }

    bridge.seedFollowerWorks(accB.id, [
      {
        id: 'w-acc-1',
        title: '账号作品裂图兜底',
        url: null,
        publishedAt: `${today}T09:00:00Z`,
        fetchedAt: `${today}T10:00:00Z`,
        views: 25000,
        likes: 900,
        comments: 40,
        shares: 12,
        collects: 80,
        previousValues: null,
        pageIndex: 0,
        coverUrl: 'https://example.com/404.jpg',
      },
    ]);

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    // Snapshot history is cleanly collapsed by default -> expand to inspect pagination.
    // The accounts page is lazily loaded, so a late snapshot update can remount the
    // tree; re-query the section each time instead of holding a detached node.
    await screen.findByTestId('snapshot-history-section');
    fireEvent.click(screen.getByTestId('snapshots-disclosure-toggle'));
    await waitFor(() => {
      expect(
        within(screen.getByTestId('snapshot-history-section')).getAllByRole('row'),
      ).toHaveLength(15); // 1 header + 14 rows
    });
    fireEvent.click(screen.getByTestId('snapshots-toggle-all-btn'));
    await waitFor(() => {
      expect(
        within(screen.getByTestId('snapshot-history-section')).getAllByRole('row'),
      ).toHaveLength(17);
    });

    // Work cover error fallback
    const workImg = screen.getByAltText('账号作品裂图兜底');
    fireEvent.error(workImg);
    expect(screen.getByTestId('account-work-fallback-w-acc-1')).toBeInTheDocument();

    // Manual form is cleanly collapsed by default on bound accounts -> expand via "+ 手工补录"
    expect(screen.queryByTestId('manual-followers-input')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('account-toggle-manual-btn'));

    // Manual form: reject invalid plain decimal -> accept 1.2w + collapsible extra fields
    fireEvent.change(screen.getByTestId('manual-followers-input'), {
      target: { value: '1.5' },
    });
    fireEvent.click(screen.getByTestId('manual-submit-btn'));
    expect(await screen.findByTestId('manual-error-feedback')).toHaveTextContent(
      '需要整数或带「万/w/千/k」单位',
    );

    fireEvent.click(screen.getByTestId('manual-toggle-more-btn'));
    fireEvent.change(screen.getByTestId('manual-followers-input'), {
      target: { value: '1.2w' },
    });
    fireEvent.change(screen.getByTestId('manual-views-input'), {
      target: { value: '8.5万' },
    });
    fireEvent.click(screen.getByTestId('manual-submit-btn'));
    expect(await screen.findByTestId(`snapshot-row-${today}`)).toHaveTextContent('12,000');

    // CSV import: preview unclosed quote error -> valid TSV/CSV preview & commit
    fireEvent.click(screen.getByTestId('accounts-open-csv-btn'));
    const csvArea = screen.getByTestId('csv-textarea');
    fireEvent.change(csvArea, { target: { value: '日期,粉丝\n2026-11-01,"未闭合' } });
    fireEvent.click(screen.getByTestId('csv-preview-btn'));
    expect(await screen.findByTestId('csv-error-feedback')).toHaveTextContent('未闭合的双引号');

    fireEvent.change(csvArea, {
      target: { value: `日期,粉丝,播放\n${today},1.5万,12万\n2026-10-01,2.5千,1万` },
    });
    fireEvent.click(screen.getByTestId('csv-preview-btn'));
    const previewRes = await screen.findByTestId('csv-preview-result');
    expect(previewRes).toHaveTextContent('新增 1 天');
    expect(previewRes).toHaveTextContent('覆盖 1 天');

    fireEvent.click(screen.getByTestId('csv-commit-btn'));
    expect(await screen.findByTestId('csv-ok-feedback')).toHaveTextContent('成功导入 2 条快照');
  });

  it('resets searching when create-mode brand switch auto-moves off taken platform, syncs displayName across candidates, and clears CSV preview on mapping change', async () => {
    const { bridge, accB } = await setupAccountsBridge();
    let resolveSlow!: (val: GatewayCandidate[]) => void;
    let lookupMode: 'slow' | 'multi' = 'slow';
    const baseInvoke = bridge.invoke.bind(bridge);

    window.__INCHWISE_MOCK_BRIDGE__ = {
      listen: bridge.listen.bind(bridge),
      invoke: async (cmd, args) => {
        if (cmd === 'resolve_gateway_account') {
          if (lookupMode === 'slow') {
            return new Promise<GatewayCandidate[]>((resolve) => {
              resolveSlow = resolve;
            });
          }
          return [
            {
              id: 'cand-1',
              name: 'CandidateOne',
              handle: '@cand_one',
              avatarUrl: null,
              followers: 1000,
              profileUrl: 'https://example.com/1',
            },
            {
              id: 'cand-2',
              name: 'CandidateTwo',
              handle: '@cand_two',
              avatarUrl: null,
              followers: 2000,
              profileUrl: 'https://example.com/2',
            },
          ];
        }
        return baseInvoke(cmd, args);
      },
    };

    render(<App />);
    await screen.findByTestId('accounts-header-create-btn');

    // 1. Open create modal on 副品牌 (B站 is free), trigger slow lookup, switch brand to 积微主号 (B站 is taken)
    fireEvent.click(screen.getByTestId('accounts-header-create-btn'));
    fireEvent.change(screen.getByTestId('connect-brand-select'), {
      target: { value: '副品牌' },
    });
    fireEvent.click(screen.getByTestId('platform-tile-B站'));
    fireEvent.change(screen.getByTestId('connect-lookup-input'), {
      target: { value: 'slow-brand-switch' },
    });
    fireEvent.click(screen.getByTestId('connect-lookup-btn'));
    expect(screen.getByTestId('connect-lookup-btn')).toHaveAttribute('aria-busy', 'true');

    // Switch to 积微主号 where B站 is already taken -> auto-switches to available platform and resets searching!
    fireEvent.change(screen.getByTestId('connect-brand-select'), {
      target: { value: '积微主号' },
    });
    await waitFor(() => {
      expect(screen.getByTestId('connect-lookup-btn')).toHaveAttribute('aria-busy', 'false');
    });
    expect(screen.getByTestId('connect-lookup-btn')).toHaveTextContent('查找');

    // Late response from cancelled request stays ignored and button remains idle
    resolveSlow([
      {
        id: 'late-uid',
        name: 'LateName',
        handle: '@late',
        avatarUrl: null,
        followers: 1,
        profileUrl: null,
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.getByTestId('connect-lookup-btn')).toHaveAttribute('aria-busy', 'false');
    expect(screen.queryByTestId('connect-candidate-preview')).not.toBeInTheDocument();

    // 2. Multi-candidate switch syncs auto-filled displayName, while preserving manual user edits
    lookupMode = 'multi';
    fireEvent.change(screen.getByTestId('connect-lookup-input'), {
      target: { value: 'multi-query' },
    });
    fireEvent.click(screen.getByTestId('connect-lookup-btn'));
    expect(await screen.findByTestId('candidate-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('connect-display-name-input')).toHaveValue('CandidateOne');

    fireEvent.change(screen.getByTestId('candidate-switcher'), {
      target: { value: '1' },
    });
    expect(screen.getByTestId('connect-display-name-input')).toHaveValue('CandidateTwo');

    // Manual edit overrides auto-sync
    fireEvent.change(screen.getByTestId('connect-display-name-input'), {
      target: { value: '用户自定义名' },
    });
    fireEvent.change(screen.getByTestId('candidate-switcher'), {
      target: { value: '0' },
    });
    expect(screen.getByTestId('connect-display-name-input')).toHaveValue('用户自定义名');

    fireEvent.click(screen.getByRole('button', { name: '关闭绑定弹窗' }));

    // Edit mode checkbox has explicit label association
    fireEvent.click(screen.getByTestId(`brand-platform-row-${accB.id}`));
    fireEvent.click(screen.getByTestId('account-more-menu-btn'));
    fireEvent.click(screen.getByTestId('account-edit-btn'));
    expect(
      screen.getByLabelText('启用该账号（参与「今天」总览统计与一键刷新）'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭绑定弹窗' }));

    // 3. CsvImportPanel clears stale preview when column mapping <select> changes
    fireEvent.click(screen.getByTestId('accounts-open-csv-btn'));
    fireEvent.change(screen.getByTestId('csv-textarea'), {
      target: { value: '日期,粉丝,播放\n2026-11-20,1000,5000' },
    });
    fireEvent.click(screen.getByTestId('csv-preview-btn'));
    expect(await screen.findByTestId('csv-preview-result')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('csv-map-views'), {
      target: { value: '' },
    });
    expect(screen.queryByTestId('csv-preview-result')).not.toBeInTheDocument();
  });

  it('prevents redundant same-frame IPC requests in PendingReviewSection and enforces AccountFollowerChart hit-target radius >= 25', async () => {
    const { bridge, accB } = await setupAccountsBridge();
    const today = getLocalTodayDay();
    const yesterday = addDaysToCivilDay(today, -1);

    await bridge.invoke('record_account_snapshot', {
      input: { accountId: accB.id, date: yesterday, followers: 14000, source: 'manual' },
    });
    await bridge.invoke('record_account_snapshot', {
      input: { accountId: accB.id, date: today, followers: 14500, source: 'manual' },
    });

    // The active snapshot above was stamped with the wall clock. A fixed `${today}T18:00:00Z`
    // would look *older* than it on a UTC runner after 18:00, turning this pending row into a
    // conflict row (force-approve) and hiding the plain approve button the test clicks.
    bridge.queueAgentInboxBatch(
      [
        {
          accountId: accB.id,
          date: today,
          followers: 14900,
          capturedAt: new Date(Date.now() + 60_000).toISOString(),
          source: 'agent:browser',
          submittedBy: 'sidecar',
        },
      ],
      [],
      ['same-frame.json'],
    );

    let approveCalls = 0;
    const origInvoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (cmd, args) => {
      if (cmd === 'approve_pending_snapshot') {
        approveCalls += 1;
      }
      return origInvoke(cmd, args);
    };

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    // Verify AccountFollowerChart hit-target circle radius >= 25 for narrow viewport >= 24px target
    const chartCard = await screen.findByTestId('account-chart-line');
    const hitCircles = chartCard.querySelectorAll('g[role="button"] circle[fill="transparent"]');
    expect(hitCircles.length).toBeGreaterThanOrEqual(2);
    for (const c of hitCircles) {
      expect(Number(c.getAttribute('r'))).toBeGreaterThanOrEqual(25);
    }

    // Scan inbox via Sidecar guide card to load a pending snapshot, then click Approve twice synchronously in the same frame
    fireEvent.click(screen.getByTestId('accounts-toggle-sidecar-btn'));
    fireEvent.click(await screen.findByTestId('sidecar-scan-inbox-btn'));
    expect(await screen.findByTestId('pending-count-badge')).toHaveTextContent('待确认 1 条');
    const pendingList = (await origInvoke('list_pending_snapshots')) as Array<{ snapshot: { id: string } }>;
    const pendingId = pendingList[0].snapshot.id;
    const approveBtn = await screen.findByTestId(`approve-pending-${pendingId}`);

    fireEvent.click(approveBtn);
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('待确认 0 条');
    });
    expect(approveCalls).toBe(1);
  });

  it('prevents same-frame duplicate batch approve/reject and concurrent single-item mutations via batchBusyRef', async () => {
    const { bridge, accB } = await setupAccountsBridge();
    const today = getLocalTodayDay();
    const day1 = addDaysToCivilDay(today, -3);
    const day2 = addDaysToCivilDay(today, -4);

    bridge.queueAgentInboxBatch(
      [
        {
          accountId: accB.id,
          date: day1,
          followers: 15100,
          capturedAt: `${day1}T10:00:00Z`,
          source: 'agent:browser',
          submittedBy: 'sidecar',
        },
        {
          accountId: accB.id,
          date: day2,
          followers: 15200,
          capturedAt: `${day2}T10:00:00Z`,
          source: 'agent:browser',
          submittedBy: 'sidecar',
        },
      ],
      [],
      ['batch.json'],
    );

    let approveCalls = 0;
    let rejectCalls = 0;
    const origInvoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (cmd, args) => {
      if (cmd === 'approve_pending_snapshot') approveCalls += 1;
      if (cmd === 'reject_pending_snapshot') rejectCalls += 1;
      return origInvoke(cmd, args);
    };

    window.__INCHWISE_MOCK_BRIDGE__ = bridge;
    render(<App />);

    fireEvent.click(await screen.findByTestId('accounts-toggle-sidecar-btn'));
    fireEvent.click(await screen.findByTestId('sidecar-scan-inbox-btn'));
    expect(await screen.findByTestId('pending-count-badge')).toHaveTextContent('待确认 2 条');

    const pendingList = (await origInvoke('list_pending_snapshots')) as Array<{ snapshot: { id: string } }>;
    const firstId = pendingList[0].snapshot.id;

    // Same-frame double click on batch approve + concurrent batch reject & single approve
    const batchApproveBtn = screen.getByTestId('batch-approve-btn');
    const batchRejectBtn = screen.getByTestId('batch-reject-btn');
    const singleApproveBtn = screen.getByTestId(`approve-pending-${firstId}`);
    fireEvent.click(batchApproveBtn);
    fireEvent.click(batchApproveBtn);
    fireEvent.click(batchRejectBtn);
    fireEvent.click(singleApproveBtn);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('待确认 0 条');
    });
    expect(approveCalls).toBe(2);
    expect(rejectCalls).toBe(0);
  });
});

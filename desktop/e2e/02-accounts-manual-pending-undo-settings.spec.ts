import { expect, test } from '@playwright/test';
import { installMockBridge, localCivilDay } from './helpers/mockHarness';

test.describe('E2E 02: Accounts, connect modal, manual snapshots, pending conflicts, undo & settings backup', () => {
  test('completes full accounts & settings workflow', async ({ page }) => {
    const today = localCivilDay(0);
    const yesterday = localCivilDay(-1);
    await installMockBridge(page, {
      onboardingCompleted: true,
      monidKey: 'monid_live_e2e_mock_1234',
      accounts: [
        {
          id: 'acc-seed-1',
          brand: '种子品牌',
          platform: '抖音',
          displayName: '种子抖音号',
        },
      ],
      snapshots: [
        {
          id: 'snap-active-1',
          accountId: 'acc-seed-1',
          date: today,
          followers: 5000,
          status: 'active',
          capturedAt: `${today}T10:00:00.000Z`,
        },
        {
          id: 'snap-pending-conflict',
          accountId: 'acc-seed-1',
          date: today,
          followers: 5200,
          status: 'pending',
          capturedAt: `${today}T08:00:00.000Z`,
        },
        {
          id: 'snap-pending-reject',
          accountId: 'acc-seed-1',
          date: yesterday,
          followers: 4900,
          status: 'pending',
          capturedAt: `${yesterday}T08:00:00.000Z`,
        },
      ],
    });

    await page.goto('/');
    await page.getByTestId('nav-item-accounts').click();
    await expect(page.getByRole('heading', { level: 1, name: '账号与绑定管理' })).toBeVisible();

    // 1. Pending conflict review alert -> force approve (5,200) & reject pending (4,900)
    await expect(page.getByTestId('pending-count-badge')).toContainText('待确认 2 条');
    await expect(page.getByTestId('conflict-alert-snap-pending-conflict')).toBeVisible();
    await page.getByTestId('force-approve-snap-pending-conflict').click();
    await expect(page.getByTestId('conflict-alert-snap-pending-conflict')).toHaveCount(0);
    await expect(page.getByTestId(`snapshot-row-${today}`)).toContainText('5,200');

    await page.getByTestId('reject-pending-snap-pending-reject').click();
    await expect(page.getByTestId('pending-item-snap-pending-reject')).toHaveCount(0);
    await expect(page.getByTestId('pending-count-badge')).toContainText('待确认 0 条');
    await expect(page.getByTestId(`snapshot-row-${yesterday}`)).toHaveCount(0);

    // 2. Open unified connect modal, inspect all 8 platform tiles & sidecar quick entries
    await page.getByTestId('accounts-header-create-btn').click();
    const modal = page.getByTestId('account-connect-modal');
    await expect(modal).toBeVisible();
    for (const plat of ['B站', '小红书', '抖音', '视频号', 'YouTube', 'X', 'Instagram', 'TikTok']) {
      await expect(page.getByTestId(`platform-tile-${plat}`)).toBeVisible();
    }

    // Check 视频号 & X/Instagram sidecar quick entry
    await page.getByTestId('platform-tile-视频号').click();
    await expect(page.getByTestId('open-wechat-sidecar-btn')).toBeVisible();
    await page.getByTestId('platform-tile-X').click();
    await expect(page.getByTestId('open-social-sidecar-btn')).toBeVisible();

    // Create & bind B站 account via lookup preview card
    await page.getByTestId('platform-tile-B站').click();
    await page.getByRole('button', { name: '新建品牌' }).click();
    await page.getByTestId('connect-brand-input').fill('测试新品牌');
    await page.getByTestId('connect-lookup-input').fill('4028192');
    await page.getByTestId('connect-lookup-btn').click();
    await expect(page.getByTestId('connect-candidate-preview')).toContainText('积微测试创作者');
    await page.getByTestId('connect-confirm-btn').click();
    await expect(page.getByTestId('account-detail-header')).toContainText('积微测试创作者');

    // 3. Bound account keeps manual form collapsed by default; expand and record "1.2万" -> 12,000
    await expect(page.getByTestId('manual-followers-input')).toHaveCount(0);
    await page.getByTestId('account-toggle-manual-btn').click();
    await page.getByTestId('manual-followers-input').fill('1.2万');
    await page.getByTestId('manual-submit-btn').click();
    await expect(page.getByTestId(`snapshot-row-${today}`)).toContainText('12,000');

    // 4. Delete newly created account via overflow menu and undo with Meta+z / Control+z
    await page.getByTestId('account-more-menu-btn').click();
    await page.getByTestId('account-delete-btn').click();
    await page.getByTestId('account-confirm-delete-btn').click();
    const undoToast = page.getByTestId('account-undo-toast');
    await expect(undoToast).toBeVisible();
    await expect(undoToast).toContainText('积微测试创作者');
    await expect(undoToast).not.toContainText('undefined');
    const undoShortcut = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
    await page.keyboard.press(undoShortcut);
    const undoFeedback = page.getByTestId('account-undo-feedback');
    await expect(undoFeedback).toContainText('已恢复账号「积微测试创作者」');
    await expect(undoFeedback).not.toContainText('undefined');
    await expect(page.getByTestId('account-detail-header')).toContainText('积微测试创作者');

    // 5. Settings: toggle tray icon, appearance delta scheme, and backup/restore
    await page.getByTestId('nav-item-settings').click();
    await page.getByTestId('tray-icon-toggle').click();
    await expect(page.getByTestId('tray-icon-toggle')).toHaveText('已关闭');
    const trayCalls = await page.evaluate(() =>
      (window as unknown as {
        __INCHWISE_E2E_LOG__: Array<{ cmd: string; args: Record<string, unknown> }>;
      }).__INCHWISE_E2E_LOG__.filter((entry) => entry.cmd === 'set_tray_visible'),
    );
    expect(trayCalls).toHaveLength(1);
    expect(trayCalls[0].args).toEqual({ visible: false });

    await page.getByTestId('settings-tab-appearance').click();
    await page.getByTestId('delta-scheme-green-up').click();
    await expect(page.locator('html')).toHaveAttribute('data-delta-scheme', 'green-up');

    await page.getByTestId('settings-tab-advanced').click();
    await page.getByTestId('create-backup-btn').click();
    const backupMsg = page.getByTestId('backup-ok-feedback');
    await expect(backupMsg).toContainText('已创建备份：');
    const text = (await backupMsg.textContent()) ?? '';
    const m = /已创建备份：([^\s]+)/.exec(text);
    expect(m).not.toBeNull();
    const createdFile = m![1];

    await page.getByTestId(`restore-backup-btn-${createdFile}`).click();
    await expect(page.getByTestId('restore-confirm-dialog')).toHaveAttribute('open', '');
    await page.getByTestId('restore-confirm-btn').click();
    await expect(page.getByTestId('backup-ok-feedback')).toContainText('已从备份');
  });
});

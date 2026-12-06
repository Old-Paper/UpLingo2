import { expect, test } from '@playwright/test';
import { installMockBridge } from './helpers/mockHarness';

test.describe('E2E 01: Non-blocking cold launch & on-demand 2-step BYOK onboarding', () => {
  test('starts without blocking modal, opens via goto-configure-key, tests skip, Monid & AI, completes and stays dismissed across reload', async ({
    page,
  }) => {
    await installMockBridge(page, { onboardingCompleted: false });
    await page.goto('/');

    const dialog = page.getByTestId('byok-wizard-dialog');
    // Non-blocking cold start: main workspace is immediately accessible without a blocking modal
    await expect(dialog).not.toHaveAttribute('open', '');

    // Today empty state shows calm in-place "去配置密钥…"
    const gotoBtn = page.getByTestId('goto-configure-key');
    await expect(gotoBtn).toBeVisible();
    await gotoBtn.click();
    await expect(dialog).toHaveAttribute('open', '');

    // Option "暂不配密钥" -> "直接进入工作区"
    await page.getByTestId('gateway-option-none').click();
    await page.getByTestId('wizard-skip-gateway-finish').click();
    await expect(dialog).not.toHaveAttribute('open', '');

    // Reopen via goto-configure-key and configure Monid + AI
    await gotoBtn.click();
    await expect(dialog).toHaveAttribute('open', '');

    // Step 1: select Monid, enter mock key, test connection, advance
    await page.getByTestId('gateway-option-monid').click();
    await page.getByLabel('Monid API Key').fill('monid_live_e2e_mock_1234');
    await page.getByTestId('test-gateway-btn').click();
    await expect(page.getByTestId('gateway-test-feedback')).toContainText('Monid 连接成功');
    await page.getByTestId('wizard-next-step').click();

    // Step 2: test AI and complete wizard
    await page.getByLabel('API Key').fill('sk-e2e-mock-5678');
    await page.getByTestId('test-ai-btn').click();
    await expect(page.getByTestId('ai-test-feedback')).toContainText('AI 模型连通成功');
    await page.getByTestId('wizard-complete').click();
    await expect(dialog).not.toHaveAttribute('open', '');

    // Reload: onboarding stays completed and wizard does not auto-open
    await page.reload();
    await expect(page.getByTestId('runtime-status')).toBeVisible();
    await expect(page.getByTestId('byok-wizard-dialog')).not.toHaveAttribute('open', '');
  });
});

import { mkdirSync } from 'node:fs';
import { test } from '@playwright/test';
import {
  assertAccountsSplitTopAligned,
  assertPageLayoutInvariants,
  attachConsoleErrorCollector,
} from './helpers/layoutInvariants';
import { buildDemoMultiBrandSeed, installMockBridge } from './helpers/mockHarness';

const SCREENSHOT_DIR = '/tmp/inchwise_m2_3_screenshots';

test.describe('E2E 05: Light/Dark visual theme screenshots & layout invariants', () => {
  test.beforeAll(() => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`captures all 6 views in ${scheme} theme with layout/INV-01 invariants`, async ({
      browser,
    }) => {
      // 1. BYOK Wizard (1280x820)
      {
        const ctx = await browser.newContext({
          viewport: { width: 1280, height: 820 },
          colorScheme: scheme,
        });
        const page = await ctx.newPage();
        const collector = attachConsoleErrorCollector(page);
        await installMockBridge(page, {
          onboardingCompleted: false,
          themeOverride: 'system',
        });
        await page.goto('/');
        await page.getByTestId('goto-configure-key').click();
        await page.getByTestId('byok-wizard-dialog').waitFor({ state: 'visible' });
        await page.getByTestId('gateway-option-monid').click();
        await assertPageLayoutInvariants(page, `byok_wizard_${scheme}`, {
          modalOpen: true,
          collector,
        });
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/01_byok_wizard_${scheme}.png`,
        });
        await ctx.close();
      }

      // 2. Today Overview, Accounts Page, Connect Modal, Settings Page (1280x820)
      {
        const ctx = await browser.newContext({
          viewport: { width: 1280, height: 820 },
          colorScheme: scheme,
        });
        const page = await ctx.newPage();
        const collector = attachConsoleErrorCollector(page);
        await installMockBridge(page, {
          ...buildDemoMultiBrandSeed(),
          themeOverride: 'system',
        });
        await page.goto('/');
        await page.getByTestId('today-follower-dashboard').waitFor({ state: 'visible' });
        await page.waitForTimeout(150);
        await assertPageLayoutInvariants(page, `today_${scheme}`, { collector });
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/02_today_overview_${scheme}.png`,
        });

        if (scheme === 'light') {
          await page.getByTestId('sidebar-command-palette-btn').click();
          await page.getByTestId('command-palette-dialog').waitFor({ state: 'visible' });
          await page.waitForTimeout(150);
          await assertPageLayoutInvariants(page, 'command_palette_light', {
            modalOpen: true,
            collector,
          });
          await page.screenshot({
            path: `${SCREENSHOT_DIR}/02b_command_palette_light.png`,
          });
          await page.keyboard.press('Escape');
        }

        await page.getByTestId('nav-item-accounts').click();
        await page.getByTestId('account-detail-header').waitFor({ state: 'visible' });
        await page.waitForTimeout(150);
        await assertPageLayoutInvariants(page, `accounts_${scheme}`, { collector });
        await assertAccountsSplitTopAligned(page, `accounts_${scheme}`);
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/03a_accounts_page_${scheme}.png`,
        });

        await page.getByTestId('accounts-header-create-btn').click();
        await page.getByTestId('account-connect-modal').waitFor({ state: 'visible' });
        await page.waitForTimeout(150);
        await assertPageLayoutInvariants(page, `connect_modal_${scheme}`, {
          modalOpen: true,
          collector,
        });
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/03b_connect_modal_${scheme}.png`,
        });
        await page.keyboard.press('Escape');

        await page.getByTestId('nav-item-settings').click();
        await page.getByTestId('settings-tab-connections').click();
        await page.getByTestId('settings-datasource-card').waitFor({ state: 'visible' });
        await page.waitForTimeout(150);
        await assertPageLayoutInvariants(page, `settings_connections_${scheme}`, { collector });
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/04_settings_page_${scheme}.png`,
        });

        await page.getByTestId('settings-tab-general').click();
        await page.getByTestId('settings-scheduler-card').waitFor({ state: 'visible' });
        await assertPageLayoutInvariants(page, `settings_general_${scheme}`, { collector });

        await page.getByTestId('settings-tab-advanced').click();
        await page.getByTestId('create-backup-btn').waitFor({ state: 'visible' });
        await assertPageLayoutInvariants(page, `settings_advanced_${scheme}`, { collector });

        await ctx.close();
      }

      // 3. Tray Card (344x460)
      {
        const ctx = await browser.newContext({
          viewport: { width: 344, height: 460 },
          colorScheme: scheme,
        });
        const page = await ctx.newPage();
        const collector = attachConsoleErrorCollector(page);
        await installMockBridge(page, {
          ...buildDemoMultiBrandSeed(),
          themeOverride: 'system',
        });
        await page.goto('/tray.html');
        await page.getByTestId('tray-card-root').waitFor({ state: 'visible' });
        await page.waitForTimeout(150);
        await assertPageLayoutInvariants(page, `tray_${scheme}`, { collector });
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/05_tray_card_${scheme}.png`,
        });
        await ctx.close();
      }
    });
  }
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildM3FullWorkbenchSeed, installMockBridge } from './helpers/mockHarness';

const SCREENSHOT_DIR =
  process.env.INCHWISE_E2E_SCREENSHOT_DIR ||
  (process.platform === 'win32'
    ? path.join(os.tmpdir(), 'inchwise_sidecar_single_login_screenshots')
    : '/tmp/inchwise_sidecar_single_login_screenshots');

interface E2eLogEntry {
  cmd: string;
  args: Record<string, unknown>;
  at: number;
}

function attachErrorCollector(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
}

async function getSidecarLoginCalls(page: Page): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(() => {
    const raw = (window as unknown as { __INCHWISE_E2E_LOG__?: E2eLogEntry[] }).__INCHWISE_E2E_LOG__;
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry) => entry.cmd === 'sidecar_login').map((entry) => entry.args);
  });
}

test.describe('E2E 09: Sidecar single-platform scan login & quick entries', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('single-platform login opens only target platform, whole-brand fallback opens all, and modal quick entries open only current platform', async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    await installMockBridge(page, buildM3FullWorkbenchSeed());
    await page.goto('/');

    // 1. Navigate to 账号页 and expand 浏览器免密同步
    await page.getByTestId('nav-item-accounts').click();
    await page.getByTestId('accounts-toggle-sidecar-btn').click();
    await expect(page.getByTestId('sidecar-guide-card')).toBeVisible();

    const channelsBtn = page.getByTestId('sidecar-login-platform-btn-积微工坊-channels');
    const bilibiliBtn = page.getByTestId('sidecar-login-platform-btn-积微工坊-bilibili');
    const loginAllBtn = page.getByTestId('sidecar-login-btn-积微工坊');
    await expect(channelsBtn).toBeVisible();
    await expect(bilibiliBtn).toBeVisible();
    await expect(loginAllBtn).toContainText('全部重新扫码');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-sidecar-panel-single-platform-buttons.png'),
      fullPage: false,
    });

    // 2. Click single-platform 视频号 button -> only ['channels'] is requested
    await channelsBtn.click();
    const feedback = page.getByTestId('sidecar-feedback');
    await expect(feedback).toContainText('已在品牌「积微工坊」专用 Chrome 打开 视频号 的登录页');
    await expect(feedback).not.toContainText('B站');
    await expect(feedback).not.toContainText('已添加平台');

    let loginCalls = await getSidecarLoginCalls(page);
    expect(loginCalls).toHaveLength(1);
    expect(loginCalls[0]).toEqual({
      brand: '积微工坊',
      targetBrand: '积微工坊',
      only: ['channels'],
    });

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-sidecar-single-platform-channels-feedback.png'),
      fullPage: false,
    });

    // 3. Click whole-brand fallback -> no `only` restriction
    await loginAllBtn.click();
    await expect(feedback).toContainText('已在品牌「积微工坊」专用 Chrome 打开已添加平台的登录页');

    loginCalls = await getSidecarLoginCalls(page);
    expect(loginCalls).toHaveLength(2);
    expect(loginCalls[1]).toEqual({
      brand: '积微工坊',
      targetBrand: '积微工坊',
    });

    // 4. Add account -> 视频号 quick entry -> only ['channels']
    await page.getByTestId('accounts-header-create-btn').click();
    await expect(page.getByTestId('account-connect-modal')).toBeVisible();
    await page.getByRole('button', { name: '新建品牌' }).click();
    await page.getByTestId('connect-brand-input').fill('测试单平台品牌');
    await page.getByTestId('platform-tile-视频号').click();
    await expect(page.getByTestId('open-wechat-sidecar-btn')).toBeVisible();
    await page.getByTestId('open-wechat-sidecar-btn').click();

    await expect(page.getByTestId('account-connect-modal')).not.toHaveAttribute('open');
    await expect(page.getByTestId('account-connect-modal')).toBeHidden();
    await expect(feedback).toContainText('已在品牌「测试单平台品牌」专用 Chrome 打开 视频号 的登录页');
    await expect(feedback).not.toContainText('已添加平台');

    loginCalls = await getSidecarLoginCalls(page);
    expect(loginCalls).toHaveLength(3);
    expect(loginCalls[2]).toEqual({
      brand: '测试单平台品牌',
      targetBrand: '测试单平台品牌',
      only: ['channels'],
    });

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-wechat-quick-entry-single-platform.png'),
      fullPage: false,
    });

    // 5. Add account -> X quick entry -> only ['x']
    await page.getByTestId('accounts-header-create-btn').click();
    await expect(page.getByTestId('account-connect-modal')).toBeVisible();
    await page.getByTestId('platform-tile-X').click();
    await page.getByTestId('connect-social-handle-input').fill('@inchwise_e2e');
    await page.getByTestId('open-social-sidecar-btn').click();

    await expect(page.getByTestId('account-connect-modal')).not.toHaveAttribute('open');
    await expect(feedback).toContainText('打开 X 的登录页');

    loginCalls = await getSidecarLoginCalls(page);
    expect(loginCalls).toHaveLength(4);
    expect(loginCalls[3]).toEqual({
      brand: '测试单平台品牌',
      targetBrand: '测试单平台品牌',
      only: ['x'],
    });

    expect(errors).toEqual([]);
  });
});

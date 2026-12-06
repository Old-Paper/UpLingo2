import { mkdirSync, rmSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  assertAccountsSplitTopAligned,
  assertBenchmarkControlsSingleRow,
  assertPageLayoutInvariants,
  attachConsoleErrorCollector,
} from './helpers/layoutInvariants';
import { buildM3FullWorkbenchSeed, installMockBridge } from './helpers/mockHarness';

const SCREENSHOT_DIR = '/tmp/inchwise_m3_3_screenshots';

test.describe('E2E 08: M3 Light/Dark visual theme screenshots & layout invariants', () => {
  test.beforeAll(() => {
    rmSync(SCREENSHOT_DIR, { recursive: true, force: true });
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`captures Review, Schedule, Benchmark, and Accounts+Sidecar in ${scheme} theme`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 820 },
        colorScheme: scheme,
      });
      const page = await ctx.newPage();
      const collector = attachConsoleErrorCollector(page);
      await installMockBridge(page, {
        ...buildM3FullWorkbenchSeed(),
        themeOverride: 'system',
      });

      await page.goto('/');
      await page.getByTestId('today-follower-dashboard').waitFor({ state: 'visible' });

      // 1. Review Page (with median strip, growth chart, Range video player, AI comment insight & notes)
      await page.getByTestId('nav-item-review').click();
      await page.getByTestId('review-page').waitFor({ state: 'visible' });
      await page.getByTestId('review-row-BV1m3demo001').click();
      await page.getByTestId('review-growth-svg').waitFor({ state: 'visible' });
      await page.getByTestId('review-comments-ai-btn').click();
      await page.getByTestId('review-comments-ai-card').waitFor({ state: 'visible' });
      await expect
        .poll(() =>
          page
            .getByTestId('review-video-player')
            .evaluate((el: HTMLVideoElement) => el.readyState),
        )
        .toBeGreaterThanOrEqual(2);
      await page.evaluate(() => {
        const main = document.querySelector('main');
        if (main) main.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(200);
      await assertPageLayoutInvariants(page, `review_${scheme}`, { collector });
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/01_review_page_${scheme}.png`,
      });

      // 2. Schedule Page (calendar grid + selected day panel)
      await page.getByTestId('nav-item-schedule').click();
      await page.getByTestId('schedule-page').waitFor({ state: 'visible' });
      await page.getByTestId('schedule-calendar-grid').waitFor({ state: 'visible' });
      await page.waitForTimeout(200);
      await assertPageLayoutInvariants(page, `schedule_${scheme}`, { collector });
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/02_schedule_page_${scheme}.png`,
      });

      // 3. Benchmark Page (quick link + video player + single-row controls + timestamp pills + notes)
      await page.getByTestId('nav-item-benchmarks').click();
      await page.getByTestId('benchmark-page').waitFor({ state: 'visible' });
      await page.getByTestId('benchmark-video-player').waitFor({ state: 'visible' });
      await expect
        .poll(() =>
          page
            .getByTestId('benchmark-video-player')
            .evaluate((el: HTMLVideoElement) => el.readyState),
        )
        .toBeGreaterThanOrEqual(2);
      await page.evaluate(() => {
        const main = document.querySelector('main');
        if (main) main.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(200);
      await assertPageLayoutInvariants(page, `benchmark_${scheme}`, { collector });
      await assertBenchmarkControlsSingleRow(page, `benchmark_${scheme}`);
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/03_benchmark_page_${scheme}.png`,
      });

      // 4. Accounts + Sidecar Panel (6-platform matrix, works covers, expanded SidecarGuideCard)
      await page.getByTestId('nav-item-accounts').click();
      await page.getByTestId('account-detail-header').waitFor({ state: 'visible' });
      await assertAccountsSplitTopAligned(page, `accounts_sidecar_${scheme}`);
      await page.getByTestId('accounts-toggle-sidecar-btn').click();
      await page.getByTestId('sidecar-guide-card').waitFor({ state: 'visible' });
      await page.waitForTimeout(200);
      await assertPageLayoutInvariants(page, `accounts_sidecar_${scheme}`, { collector });
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/04_accounts_sidecar_${scheme}.png`,
      });

      await ctx.close();
    });
  }
});

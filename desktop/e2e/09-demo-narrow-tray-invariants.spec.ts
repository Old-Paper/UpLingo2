import { expect, test } from '@playwright/test';
import {
  assertAccountsSplitTopAligned,
  assertBenchmarkControlsSingleRow,
  assertPageLayoutInvariants,
  attachConsoleErrorCollector,
} from './helpers/layoutInvariants';
import {
  buildDemoMultiBrandSeed,
  buildM3FullWorkbenchSeed,
  installMockBridge,
} from './helpers/mockHarness';

test.describe('E2E 09: Adversarial narrow viewports, Tray 460px geometry, and Demo Mode 6-tab sweep', () => {
  test('Benchmark studio at 1080x720 and 900x720 has no clipped study workspace or overlapping controls', async ({
    browser,
  }) => {
    for (const vp of [
      { width: 1080, height: 720 },
      { width: 900, height: 720 },
    ]) {
      const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
      const page = await ctx.newPage();
      const collector = attachConsoleErrorCollector(page);
      await installMockBridge(page, buildM3FullWorkbenchSeed());

      await page.goto('/');
      await page.getByTestId('nav-item-benchmarks').click();
      await page.getByTestId('benchmark-video-player').waitFor({ state: 'visible' });
      await page.waitForTimeout(150);

      const label = `benchmark_${vp.width}x${vp.height}`;
      await assertPageLayoutInvariants(page, label, { collector });
      await assertBenchmarkControlsSingleRow(page, label);

      const geometry = await page.evaluate(() => {
        const studio = document.querySelector<HTMLElement>('.wb-benchmark-studio-right');
        const study = document.querySelector<HTMLElement>('.wb-benchmark-study-scroll');
        if (!studio || !study) return null;
        const sr = studio.getBoundingClientRect();
        const wr = study.getBoundingClientRect();
        return {
          studioRight: sr.right,
          studyLeft: wr.left,
          studyRight: wr.right,
          studyWidth: wr.width,
        };
      });
      expect(geometry, `${label} studio/study elements missing`).not.toBeNull();
      expect(
        geometry!.studyRight,
        `${label} study workspace clipped beyond studio right edge (${geometry!.studyRight.toFixed(1)} > ${geometry!.studioRight.toFixed(1)})`,
      ).toBeLessThanOrEqual(geometry!.studioRight + 1);
      expect(
        geometry!.studyWidth,
        `${label} study workspace too narrow (${geometry!.studyWidth.toFixed(1)}px)`,
      ).toBeGreaterThanOrEqual(300);

      // At 1080x720, enabling Focus Mode collapses the list pane and unlocks dual-column safely
      if (vp.width === 1080) {
        await page.getByTestId('benchmark-focus-toggle').click();
        await page.waitForTimeout(120);
        await assertPageLayoutInvariants(page, `${label}_focus`, { collector });
        await assertBenchmarkControlsSingleRow(page, `${label}_focus`);
        const focusGeom = await page.evaluate(() => {
          const studio = document.querySelector<HTMLElement>('.wb-benchmark-studio-right');
          const study = document.querySelector<HTMLElement>('.wb-benchmark-study-scroll');
          if (!studio || !study) return null;
          const sr = studio.getBoundingClientRect();
          const wr = study.getBoundingClientRect();
          return { studioRight: sr.right, studyRight: wr.right, studyWidth: wr.width };
        });
        expect(focusGeom!.studyRight).toBeLessThanOrEqual(focusGeom!.studioRight + 1);
        expect(focusGeom!.studyWidth).toBeGreaterThanOrEqual(320);
      }

      await ctx.close();
    }
  });

  test('Tray card at 360x460 keeps footer buttons fully inside 446px shell with brand bar + today schedule + 6 platforms', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 360, height: 460 },
      colorScheme: 'light',
    });
    const page = await ctx.newPage();
    const collector = attachConsoleErrorCollector(page);

    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mm}-${dd}`;

    const seed = buildM3FullWorkbenchSeed();
    const extraBrandAcc = {
      id: 'acc-extra-brand-x',
      brand: '灵感手账',
      platform: 'X',
      displayName: 'Sketch Studio',
      remoteId: 'x-9991',
    };
    await installMockBridge(page, {
      ...seed,
      accounts: [...(seed.accounts ?? []), extraBrandAcc],
      snapshots: [
        ...(seed.snapshots ?? []),
        {
          id: 'snap-extra-brand-1',
          accountId: extraBrandAcc.id,
          date: todayStr,
          followers: 15800,
          status: 'active',
        },
      ],
      publishSchedules: [
        ...(seed.publishSchedules ?? []),
        {
          id: 'tray-today-sched-1',
          title: '今日重点实测排期（验证托盘底部不裁剪）',
          brand: '灵感手账',
          platforms: ['X'],
          scheduledDay: todayStr,
          status: '已排期',
          notes: '',
          benchmarkVideoId: null,
          linkedWorkId: null,
          originType: null,
          benchmarkClipRange: null,
          hookArchetype: null,
          platformVariants: null,
          triageState: null,
          createdAt: `${todayStr}T00:00:00.000Z`,
          updatedAt: `${todayStr}T00:00:00.000Z`,
        },
      ],
    });

    await page.goto('/tray.html');
    await page.getByTestId('tray-card-root').waitFor({ state: 'visible' });
    await page.getByTestId('tray-brand-bar').waitFor({ state: 'visible' });
    await page.getByTestId('tray-today-schedule-bar').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);

    await assertPageLayoutInvariants(page, 'tray_360x460_6platforms', { collector });

    const trayGeom = await page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>('.tray-shell');
      const footer = document.querySelector<HTMLElement>('.tray-footer');
      const openBtn = document.querySelector<HTMLElement>('[data-testid="tray-open-main-btn"]');
      if (!shell || !footer || !openBtn) return null;
      const sr = shell.getBoundingClientRect();
      const fr = footer.getBoundingClientRect();
      const br = openBtn.getBoundingClientRect();
      return {
        shellBottom: sr.bottom,
        footerBottom: fr.bottom,
        btnBottom: br.bottom,
        btnHeight: br.height,
      };
    });
    expect(trayGeom, 'tray geometry missing').not.toBeNull();
    expect(
      trayGeom!.footerBottom,
      `tray footer clipped outside shell (${trayGeom!.footerBottom.toFixed(1)} > ${trayGeom!.shellBottom.toFixed(1)})`,
    ).toBeLessThanOrEqual(trayGeom!.shellBottom + 1);
    expect(
      trayGeom!.btnBottom,
      `tray open-main button clipped outside shell (${trayGeom!.btnBottom.toFixed(1)} > ${trayGeom!.shellBottom.toFixed(1)})`,
    ).toBeLessThanOrEqual(trayGeom!.shellBottom + 1);

    await ctx.close();
  });

  test('Demo Mode passes INV-01 & layout invariants across all 6 tabs, renders AI module bodies, and opens Share Card via Cmd+K from Schedule', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      colorScheme: 'light',
    });
    const page = await ctx.newPage();
    const collector = attachConsoleErrorCollector(page);
    await installMockBridge(page, {
      onboardingCompleted: true,
      accounts: [],
      themeOverride: 'light',
    });

    await page.goto('/');
    await page.getByTestId('enter-demo-workspace-btn').click();
    await page.getByTestId('demo-mode-banner').waitFor({ state: 'visible' });
    await page.getByTestId('today-follower-dashboard').waitFor({ state: 'visible' });
    await assertPageLayoutInvariants(page, 'demo_today', { collector });

    // Schedule tab
    await page.getByTestId('nav-item-schedule').click();
    await page.getByTestId('schedule-page').waitFor({ state: 'visible' });
    await assertPageLayoutInvariants(page, 'demo_schedule', { collector });

    // Trigger Cmd+K "战报" directly from Schedule tab -> must navigate to Today and open TodayShareCardModal
    await page.getByTestId('sidebar-command-palette-btn').click();
    await page.getByTestId('command-palette-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('command-palette-input').fill('战报');
    await page.getByTestId('command-palette-input').press('Enter');
    await page.getByTestId('today-share-bento-preview').waitFor({ state: 'visible' });
    await page.getByTestId('today-share-close-btn').click();

    // Review tab
    await page.getByTestId('nav-item-review').click();
    await page.getByTestId('review-page').waitFor({ state: 'visible' });
    await assertPageLayoutInvariants(page, 'demo_review', { collector });

    // Accounts tab
    await page.getByTestId('nav-item-accounts').click();
    await page.getByTestId('account-detail-header').waitFor({ state: 'visible' });
    await assertPageLayoutInvariants(page, 'demo_accounts', { collector });
    await assertAccountsSplitTopAligned(page, 'demo_accounts');

    // Benchmarks tab + AI tab check (module bodies must be non-empty!)
    await page.getByTestId('nav-item-benchmarks').click();
    await page.getByTestId('benchmark-page').waitFor({ state: 'visible' });
    await assertPageLayoutInvariants(page, 'demo_benchmarks', { collector });
    await page.getByTestId('study-tab-ai').click();
    const aiBodies = await page.locator('.wb-ai-module-body').allTextContents();
    expect(aiBodies.length).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < aiBodies.length; i += 1) {
      expect(aiBodies[i].trim().length, `Demo AI module #${i + 1} body is empty`).toBeGreaterThan(5);
    }

    // Settings tab (all 4 sub-tabs must satisfy INV-01)
    await page.getByTestId('nav-item-settings').click();
    await page.getByTestId('settings-tab-general').waitFor({ state: 'visible' });
    for (const subTab of ['general', 'appearance', 'connections', 'advanced']) {
      await page.getByTestId(`settings-tab-${subTab}`).click();
      await page.waitForTimeout(80);
      await assertPageLayoutInvariants(page, `demo_settings_${subTab}`, { collector });
    }

    // Exit demo mode returns to clean zero-config state
    await page.getByTestId('exit-demo-workspace-btn').click();
    await page.getByTestId('nav-item-today').click();
    await page.getByTestId('enter-demo-workspace-btn').waitFor({ state: 'visible' });
    await assertPageLayoutInvariants(page, 'after_exit_demo_today', { collector });

    await ctx.close();
  });

  test('Canvas share card respects green-up trendColorScheme when sampling computed CSS tokens', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      colorScheme: 'light',
    });
    const page = await ctx.newPage();
    const collector = attachConsoleErrorCollector(page);
    await installMockBridge(page, {
      ...buildDemoMultiBrandSeed(),
      themeOverride: 'light',
    });

    await page.goto('/');
    await page.getByTestId('today-follower-dashboard').waitFor({ state: 'visible' });

    // Switch trendColorScheme to green-up in Settings -> Appearance
    await page.getByTestId('nav-item-settings').click();
    await page.getByTestId('settings-tab-appearance').click();
    await page.getByTestId('delta-scheme-green-up').click();

    const resolvedDeltaUp = await page.evaluate(() =>
      window.getComputedStyle(document.documentElement).getPropertyValue('--sketch-delta-up').trim(),
    );
    expect(resolvedDeltaUp).toBeTruthy();

    await page.getByTestId('nav-item-today').click();
    await page.getByTestId('today-share-card-btn').click();
    await page.getByTestId('today-share-bento-preview').waitFor({ state: 'visible' });

    // Verify no errors when triggering PNG export in web preview
    await page.getByTestId('today-share-download-png-btn').click();
    await expect(page.getByTestId('today-share-status')).toContainText('PNG');
    collector.assertNoErrors('share_card_green_up');

    await ctx.close();
  });
});

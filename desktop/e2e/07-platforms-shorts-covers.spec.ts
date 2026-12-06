import { expect, test, type Page } from '@playwright/test';
import { buildM3FullWorkbenchSeed, installMockBridge } from './helpers/mockHarness';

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

test.describe('E2E 07: All 6 Platforms, YouTube Shorts, WeChat cover_url_token & TikTok CDN Covers', () => {
  test('renders all 6 gateway platforms, Shorts URL & views, WeChat token cover & hidden-plays guard, TikTok CDN cover with zero broken images', async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    const seed = buildM3FullWorkbenchSeed();
    // Ensure WeChat cover uses channels.weixin.qq.com cover_url_token and TikTok uses p16-sign-sg.tiktokcdn.com
    seed.followerWorks!['acc-wx-1'] = [
      {
        id: 'wx-demo-1',
        title: '视频号封面 Token 拼接与高清展示',
        url: 'https://channels.weixin.qq.com/sph/wx_demo_1',
        publishedAt: `${seed.snapshots!.find((s) => s.id === 's-b-0')!.date}T10:30:00Z`,
        views: null,
        likes: 620,
        comments: 49,
        shares: 38,
        collects: 150,
        coverUrl:
          'https://channels.weixin.qq.com/cgi-bin/mmfinderassistant-bin/get_cover?cover_url_token=e2e_token_demo_01',
      },
    ];
    seed.followerWorks!['acc-tt-1'] = [
      {
        id: 'tt-demo-1',
        title: 'TikTok 区域 CDN 封面加载测试',
        url: 'https://www.tiktok.com/@tiktok_mock_01/video/7550000000000000001',
        publishedAt: `${seed.snapshots!.find((s) => s.id === 's-b-0')!.date}T09:30:00Z`,
        views: 38200,
        likes: 1890,
        comments: 76,
        shares: 45,
        coverUrl: 'https://p16-sign-sg.tiktokcdn.com/obj/tos-maliva-p-0068/e2e_tiktok_demo.jpeg',
      },
    ];

    await installMockBridge(page, seed);
    await page.goto('/');

    // 1. Today page: all 6 platform cards visible
    const allPlatforms = ['B站', '小红书', '抖音', '视频号', 'YouTube', 'TikTok'] as const;
    for (const plat of allPlatforms) {
      await expect(page.getByTestId(`platform-card-${plat}`)).toBeVisible();
    }

    // RecentWorksGrid: all visible <img> covers cached & loaded cleanly (complete && naturalWidth > 0) and zero fallback placeholders
    await expect
      .poll(() => page.locator('.sketch-works-grid img').count())
      .toBeGreaterThanOrEqual(6);
    await expect
      .poll(async () =>
        page.locator('.sketch-works-grid img').evaluateAll((imgs) =>
          imgs.every((img) => {
            const el = img as HTMLImageElement;
            return el.complete && el.naturalWidth > 0;
          }),
        ),
      )
      .toBe(true);
    const todayImgResults = await page.locator('.sketch-works-grid img').evaluateAll((imgs) =>
      imgs.map((img) => ({
        src: (img as HTMLImageElement).src,
        complete: (img as HTMLImageElement).complete,
        naturalWidth: (img as HTMLImageElement).naturalWidth,
      })),
    );
    expect(todayImgResults.length).toBeGreaterThanOrEqual(6);
    for (const r of todayImgResults) {
      expect(r.complete, `image not complete: ${r.src}`).toBe(true);
      expect(r.naturalWidth, `broken image (naturalWidth=0): ${r.src}`).toBeGreaterThan(0);
    }
    await expect(page.locator('[data-testid^="work-cover-placeholder-"]')).toHaveCount(0);

    // 2. Accounts page: inspect all 6 platforms' AccountWorksCard covers & views/hidden-plays rules
    await page.getByTestId('nav-item-accounts').click();
    const accountChecks: Array<{
      accountId: string;
      workId: string;
      expectHiddenPlays: boolean;
      expectedSrcPart: string;
    }> = [
      { accountId: 'acc-bili-1', workId: 'BV1m3demo001', expectHiddenPlays: false, expectedSrcPart: 'hdslb.com' },
      { accountId: 'acc-xhs-1', workId: 'xhs-demo-1', expectHiddenPlays: true, expectedSrcPart: 'xhscdn.com' },
      { accountId: 'acc-dy-1', workId: 'dy-demo-1', expectHiddenPlays: true, expectedSrcPart: 'douyinpic.com' },
      { accountId: 'acc-wx-1', workId: 'wx-demo-1', expectHiddenPlays: true, expectedSrcPart: 'cover_url_token=e2e_token_demo_01' },
      { accountId: 'acc-yt-1', workId: 'ShtMock0001', expectHiddenPlays: false, expectedSrcPart: 'ytimg.com' },
      { accountId: 'acc-tt-1', workId: 'tt-demo-1', expectHiddenPlays: false, expectedSrcPart: 'tiktokcdn.com' },
    ];

    for (const chk of accountChecks) {
      await page.getByTestId(`brand-platform-row-${chk.accountId}`).click();
      const row = page.getByTestId(`account-work-row-${chk.workId}`);
      await expect(row).toBeVisible();
      await expect(page.getByTestId(`account-work-fallback-${chk.workId}`)).toHaveCount(0);

      const img = row.locator('img');
      await expect(img).toBeVisible();
      await expect
        .poll(async () =>
          img.evaluate((el: HTMLImageElement) => ({
            src: el.src,
            complete: el.complete,
            naturalWidth: el.naturalWidth,
          })),
        )
        .toMatchObject({
          complete: true,
        });
      const imgMeta = await img.evaluate((el: HTMLImageElement) => ({
        src: el.src,
        naturalWidth: el.naturalWidth,
      }));
      expect(imgMeta.naturalWidth).toBeGreaterThan(0);
      expect(imgMeta.src).toContain('/__e2e_media__/workCovers/');

      const cachedLogUrls = await page.evaluate(() => {
        const logs = ((window as unknown as Record<string, unknown>).__INCHWISE_E2E_LOG__ ??
          []) as Array<{ cmd: string; args?: { url?: string } }>;
        return logs
          .filter((entry) => entry.cmd === 'ensure_cached_image')
          .map((entry) => entry.args?.url ?? '');
      });
      expect(cachedLogUrls.some((u) => u.includes(chk.expectedSrcPart))).toBe(true);

      const viewsCell = row.locator('td').nth(2);
      if (chk.expectHiddenPlays) {
        await expect(viewsCell).toHaveText('—');
      } else {
        await expect(viewsCell).not.toHaveText('—');
      }
    }

    // 3. Review page: YouTube Shorts work shows Shorts URL open-external button and views (4.6万 / 45,600)
    await page.getByTestId('nav-item-review').click();
    await page.getByTestId('review-row-ShtMock0001').click();
    await expect(page.getByTestId('review-open-external-btn')).toBeVisible();
    await expect(page.getByTestId('review-detail-panel')).toContainText('Shorts');

    expect(errors).toEqual([]);
  });
});

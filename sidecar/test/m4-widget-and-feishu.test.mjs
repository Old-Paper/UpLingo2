import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { isExecutableFile, loadConfig } from '../src/config.mjs';
import { createNotifier, formatCohortCardText, formatDailyTelemetryText, toFeishuCard } from '../src/feishu.mjs';
import {
  defaultTunnelFilePath,
  detectLanHost,
  renderWidgetScript,
  startTunnelIfConfigured,
  startWidgetServer,
  timingSafeTokenEqual,
} from '../src/widget-server.mjs';

test('renderWidgetScript keeps $ patterns in the token and base URL literal', () => {
  // A hand-edited config.json can hold a token or publicUrl containing a dollar sign.
  // String.prototype.replaceAll still expands `$&`, `` $` ``, `$'` and `$$` inside a
  // plain string replacement, which spliced fragments of the template into the token
  // and made every request from the installed widget fail with 401.
  const token = "abc$&def$`ghi$'jkl$0mno";
  const baseUrl = 'http://192.168.1.9:8787/$&/x';
  const out = renderWidgetScript('inchwise-widget.js', baseUrl, token);

  assert.ok(out.includes(`const TOKEN = ${JSON.stringify(token)};`), out.slice(0, 200));
  assert.ok(out.includes(`const BASE_URL = ${JSON.stringify(baseUrl)};`), out.slice(0, 200));
  assert.ok(!out.includes('__WIDGET_TOKEN__'));
  assert.ok(!out.includes('__INCHWISE_URL__'));
  // The rest of the template is untouched.
  assert.match(out, /Script\.complete\(\)/);
});

test('Feishu cards cover awaiting_user, login-expired, schedule-mismatch, pending-queued, and cohort-review', () => {
  const cAwait = toFeishuCard('👉 评论区网络\n视频号：待你点发布（已核对定时）', { brand: '墨点实验室' });
  assert.equal(cAwait.header.template, 'orange');
  assert.match(cAwait.header.title.content, /\[墨点实验室\]/);

  const cExpire = toFeishuCard('🔑 视频号登录过期，请扫码', { brand: '莫扬' });
  assert.match(cExpire.header.title.content, /\[莫扬\]/);

  const cDrift = toFeishuCard('⚠️ 定时偏差超过 60s', { brand: '墨点实验室' });
  assert.equal(cDrift.header.template, 'yellow');

  const dailyTxt = formatDailyTelemetryText({ brand: '墨点实验室', followersQueued: 7, proposalsCount: 2, recordCount: 6 });
  const cPending = toFeishuCard(dailyTxt, { brand: '墨点实验室' });
  assert.equal(cPending.header.template, 'purple');
  assert.match(cPending.elements[0].content, /粉丝待审快照：7 条/);
  const brandCard = toFeishuCard('', { webUrl: 'https://example.invalid/widget' });
  assert.equal(brandCard.header.title.content, '积微侧车');
  assert.equal(brandCard.elements.at(-1).actions[0].text.content, '打开积微小组件看板');

  const cohortTxt = formatCohortCardText({
    episode: {
      title: '评论区网络',
      brand: '墨点实验室',
      headline: 'D+1: 4500',
      buckets: [{ bucket: 'D+1', currentViews: 4500, peerTitle: '上期', viewsRatio: 1.5 }],
    },
  });
  const cCohort = toFeishuCard(cohortTxt, { brand: '墨点实验室' });
  assert.equal(cCohort.header.template, 'purple');
  assert.match(cCohort.elements[0].content, /1\.50x/);
});

test('timingSafeTokenEqual handles unequal lengths cleanly', () => {
  assert.equal(timingSafeTokenEqual('secret-token-123', 'secret-token-123'), true);
  assert.equal(timingSafeTokenEqual('secret-token-123', 'short'), false);
  assert.equal(timingSafeTokenEqual('', ''), false);
});

test('Read-only Widget HTTP server enforces token auth, rejects writes, serves dual-brand active data & sips thumbnail', async (t) => {
  // [FORK-FIX]: This fixture uses the Swift CLI's --seed-extended-accounts flag and sips.
  if (process.platform === 'win32') {
    t.skip('The extended-accounts and sips fixture requires macOS');
    return;
  }
  const cfg = loadConfig();
  if (!isExecutableFile(cfg.inchwiseBin)) {
    t.skip('Build Inchwise or set INCHWISE_BIN to run the native widget integration');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m4-widget-'));
  const isolatedRoot = path.join(tmp, 'root');
  // A valid 8x8 PNG for sips to turn into a thumbnail.
  const validPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADElEQVQYV2NkYGD4DwABBAEAf4lX2gAAAABJRU5ErkJggg==';

  const token = 'test-readonly-widget-token-xyz';
  let serverObj = null;

  try {
    execFileSync(cfg.inchwiseBin, ['--seed-extended-accounts', '--root', isolatedRoot]);

    // Add ACTIVE follower snapshots for both brands AND one PENDING snapshot that must NOT appear. 「今日」 compares
    // today with yesterday, so the dates are this machine's real today and yesterday.
    const localDay = (offset) => {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const [yesterday, today] = [localDay(-1), localDay(0)];
    execFileSync(cfg.inchwiseBin, ['account', 'snapshot', 'add', '--account', 'acct_modian_bilibili', '--date', yesterday, '--followers', '12000', '--source', 'manual', '--root', isolatedRoot]);
    execFileSync(cfg.inchwiseBin, ['account', 'snapshot', 'add', '--account', 'acct_modian_bilibili', '--date', today, '--followers', '12345', '--source', 'manual', '--root', isolatedRoot]);
    execFileSync(cfg.inchwiseBin, ['account', 'snapshot', 'add', '--account', 'acct_moyang_bilibili', '--date', localDay(-3), '--followers', '4500', '--source', 'manual', '--root', isolatedRoot]);
    execFileSync(cfg.inchwiseBin, ['account', 'snapshot', 'add', '--account', 'acct_moyang_bilibili', '--date', today, '--followers', '4567', '--source', 'manual', '--root', isolatedRoot]);
    execFileSync(cfg.inchwiseBin, ['account', 'snapshot', 'add', '--account', 'acct_modian_youtube', '--date', today, '--followers', '999999', '--source', 'agent:maitian-chrome', '--root', isolatedRoot]);

    // 最新一期 is the newest published work on an enabled account, as a works fetch caches it, with its cover.
    const statePath = path.join(isolatedRoot, 'state.json');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const nowSeconds = Math.floor(Date.now() / 1000);
    state.followerWorks = {
      acct_modian_bilibili: [
        { id: 'BV1w4', title: '小组件标题', publishedAt: nowSeconds - 3600, fetchedAt: nowSeconds, views: 6500, likes: 320, comments: 12 },
        { id: 'BV0old', title: '上一期', publishedAt: nowSeconds - 86400 * 7, fetchedAt: nowSeconds, views: 9000, likes: 1 },
      ],
    };
    // An edited file no longer matches its stored hash; without one it loads like a state from before hashing.
    delete state.coreMeta.stateHash;
    fs.writeFileSync(statePath, JSON.stringify(state));
    const coverDir = path.join(isolatedRoot, 'covers', 'works');
    fs.mkdirSync(coverDir, { recursive: true });
    fs.writeFileSync(path.join(coverDir, 'B站-BV1w4.png'), Buffer.from(validPngB64, 'base64'));

    const testCfg = {
      ...cfg,
      web: { ...cfg.web, name: undefined, host: '127.0.0.1', port: 0, widgetToken: token },
    };
    serverObj = await startWidgetServer({
      config: testCfg,
      rootOverride: isolatedRoot,
      thumbCacheDir: path.join(tmp, 'thumbs'),
    });

    const base = serverObj.url;

    // 1. Write method rejected (405)
    const postRes = await fetch(`${base}/api/widget?t=${token}`, { method: 'POST', body: '{}' });
    assert.equal(postRes.status, 405);

    // 2. Wrong token rejected (401)
    const unauth = await fetch(`${base}/api/widget?t=wrong`);
    assert.equal(unauth.status, 401);

    // 3. Valid GET /api/widget returns active multi-brand totals ONLY (12345 + 4567 = 16912, NOT +999999)
    const okRes = await fetch(`${base}/api/widget?t=${token}`);
    assert.equal(okRes.status, 200);
    const data = await okRes.json();
    assert.equal(data.activeOnly, true);
    assert.equal(data.name, '积微');
    assert.equal(data.totalFollowers, 16912);
    assert.equal(data.siteConversion, null);
    const modian = data.brands.find((b) => b.brand === '墨点实验室');
    const moyang = data.brands.find((b) => b.brand === '莫扬');
    assert.equal(modian.totalFollowers, 12345);
    assert.equal(modian.todayDelta, 345);
    assert.equal(moyang.totalFollowers, 4567);
    // Three days since the last count is not 「今日」, and there's no count from a week back.
    assert.equal(moyang.todayDelta, null);
    assert.equal(moyang.weekDelta, null);
    assert.equal(data.latestEpisode.title, '小组件标题');
    assert.equal(data.latestEpisode.totalViews, 6500);
    assert.equal(data.latestEpisode.coverPath, undefined);
    assert.equal(data.latestEpisode.hasCover, true);

    // 4. /api/widget/img returns valid thumbnail bytes
    const imgRes = await fetch(`${base}/api/widget/img?t=${token}&w=240`);
    assert.equal(imgRes.status, 200);
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    assert.ok(imgBuf.length > 50);

    // 5. No code is served for the phone to download and run; the install page carries the whole widget instead.
    const codeRes = await fetch(`${base}/api/widget/code?t=${token}`);
    assert.equal(codeRes.status, 410);

    // 6. /widget returns installer HTML
    const pageRes = await fetch(`${base}/widget?t=${token}`);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /<title>积微 iPhone 小组件安装<\/title>/);
    assert.match(html, /积微双品牌只读小组件/);
    assert.match(html, /「积微看板」/);
    assert.match(html, /prefers-color-scheme:\s*dark/);
    assert.match(html, /prefers-reduced-motion:\s*reduce/);
    assert.match(html, /safe-area-inset-top/);
    assert.match(html, /<details id="codeDetails">/);
    const embedded = JSON.parse(html.match(/const code = (".*?");\n/s)[1]);
    assert.match(embedded, /Script\.complete\(\)/);
    assert.ok(!embedded.includes('__WIDGET_TOKEN__') && !embedded.includes('/api/widget/code') && !embedded.includes('AsyncFunction'));
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    assert.equal(typeof new AsyncFunction(embedded), 'function');

    // 7. Weak tokens can't start the gateway, whichever entry point is used.
    await assert.rejects(startWidgetServer({ config: { ...testCfg, web: { ...testCfg.web, widgetToken: 'short' } } }), /至少 24 位/);
  } finally {
    if (serverObj?.server) await new Promise((r) => serverObj.server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectLanHost prefers private IPv4 and falls back to .local on macOS', () => {
  assert.equal(
    detectLanHost({
      networkInterfaces: {
        lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
        en0: [{ address: '192.168.50.42', family: 'IPv4', internal: false }],
      },
      platform: 'darwin',
    }),
    '192.168.50.42',
  );
  assert.equal(
    detectLanHost({
      networkInterfaces: { lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] },
      hostname: () => 'Milo-MacBook',
      platform: 'darwin',
    }),
    'Milo-MacBook.local',
  );
  assert.equal(
    detectLanHost({
      networkInterfaces: { lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] },
      hostname: () => 'winbox',
      platform: 'win32',
    }),
    '127.0.0.1',
  );
});

test('startTunnelIfConfigured writes cloudflared stderr URL to app data dir and feishu notifier reads it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-tunnel-'));
  try {
    const dbPath = path.join(tmp, 'sidecar', 'data', 'hub.db');
    const env = { SIDECAR_DB: dbPath };
    const expectedTunnelFile = defaultTunnelFilePath({ env, platform: 'darwin' });
    assert.equal(expectedTunnelFile, path.join(tmp, 'sidecar', 'data', 'tunnel.json'));

    const fakeChild = new EventEmitter();
    fakeChild.stdout = new EventEmitter();
    fakeChild.stderr = new EventEmitter();
    fakeChild.unref = () => {};

    const spawned = startTunnelIfConfigured(
      { web: { tunnelEnabled: true, port: 8787 } },
      {
        hasCloudflared: true,
        env,
        platform: 'darwin',
        spawn: () => fakeChild,
      },
    );
    assert.equal(spawned, fakeChild);

    fakeChild.stderr.emit('data', Buffer.from('INF +-------------------------------------------+\nINF |  https://gentle-river-test.trycloudflare.com  |\n'));
    const saved = JSON.parse(fs.readFileSync(expectedTunnelFile, 'utf8'));
    assert.equal(saved.url, 'https://gentle-river-test.trycloudflare.com');

    const notify = createNotifier({ feishuWebhook: '' }, { env, platform: 'darwin' });
    const res = await notify('🎉 已完成发布', { brand: '测试品牌', quiet: true });
    assert.equal(res.card.elements.at(-1).actions[0].url, 'https://gentle-river-test.trycloudflare.com');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

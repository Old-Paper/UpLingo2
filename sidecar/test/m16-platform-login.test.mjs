import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_PLATFORMS, LOGIN_PAGES, SLUG_TO_CN } from '../src/config.mjs';
import { ChromeDriver } from '../src/driver.mjs';
import { followerCollectors, scrapeFollowersForProfile } from '../src/followers.mjs';
import {
  getPlatformRules,
  platformLoginCheck,
  sessionCookieHits,
} from '../src/platform-rules.mjs';

/// A driver whose browser answers with a fixed cookie jar and a fixed page, so each branch of the login check can be
/// exercised without a Chrome.
function makeDriver({ cookies = [], page = {}, onTab = null, evaluateFails = false } = {}) {
  const created = [];
  const removed = [];
  const drv = new ChromeDriver(
    { pluginDir: '/unused' },
    { brand: '测试品牌', key: 'test', chromePort: 9399, userDataDir: '/tmp/unused' },
    {
      sleep: async () => {},
      shim: {
        async launchChrome() {},
        closeConnection() {},
        chrome: {
          tabs: {
            async create({ url }) {
              created.push(url);
              return { id: 70 + created.length, url };
            },
            async get(id) {
              return { id, url: page.href || 'about:blank' };
            },
            async remove(id) {
              removed.push(id);
            },
          },
          debugger: {
            async sendCommand(_target, method) {
              if (method === 'Network.getAllCookies') return { cookies };
              throw new Error(`unexpected ${method}`);
            },
          },
        },
      },
      pluginLibs: {
        pub: { ADAPTERS: {} },
        cdp: {
          async evaluate() {
            if (evaluateFails) throw new Error('evaluate boom');
            return page;
          },
        },
      },
    },
  );
  // The collectors pace themselves through `drv.sleep`, and `withTab` waits out a fixed settle time. Neither is
  // what these tests are about, so both are shortened to nothing.
  drv.sleep = async () => {};
  drv.withTab = async (_url, fn) => fn(999);
  return drv;
}

const cookie = (name, domain, value = 'x') => ({ name, domain, value });

test('every shipped platform declares a login check the doctor can actually run', () => {
  const rules = getPlatformRules();
  for (const slug of ALL_PLATFORMS) {
    const check = platformLoginCheck(slug, rules);
    assert.ok(check, `${slug} 缺少 loginCheck 规则`);
    assert.ok(Array.isArray(check.sessionCookies) && check.sessionCookies.length > 0, `${slug} 缺少 sessionCookies`);
    assert.ok(Array.isArray(check.domains) && check.domains.length > 0, `${slug} 缺少 domains`);
    assert.ok(LOGIN_PAGES[slug], `${slug} 缺少 loginUrl`);
    assert.ok(SLUG_TO_CN[slug], `${slug} 缺少中文名`);
  }
});

test('sessionCookieHits matches only this platform\'s own domains and only non-empty values', () => {
  const jar = [
    cookie('sessionid', '.douyin.com', 'd'),
    cookie('sessionid', '.instagram.com', 'i'),
    cookie('sessionid', '.tiktok.com', 't'),
    cookie('sessionid', '.douyin.com', ''),
  ];
  assert.deepEqual(sessionCookieHits('douyin', jar).map((c) => c.domain), ['.douyin.com']);
  assert.deepEqual(sessionCookieHits('instagram', jar).map((c) => c.domain), ['.instagram.com']);
  assert.deepEqual(sessionCookieHits('tiktok', jar).map((c) => c.domain), ['.tiktok.com']);
  // A platform whose cookie is absent reports nothing, never a false hit from a lookalike domain.
  assert.deepEqual(sessionCookieHits('xhs', jar), []);
  assert.deepEqual(sessionCookieHits('nope', jar), []);
});

test('checkPlatformLogin answers from cookies without opening the login page', async () => {
  const drv = makeDriver({ cookies: [cookie('SESSDATA', '.bilibili.com'), cookie('DedeUserID', '.bilibili.com')] });
  const res = await drv.checkPlatformLogin('bilibili');
  assert.equal(res.ok, true);
  assert.equal(res.via, 'cookie');
  assert.deepEqual(res.cookieNames, ['SESSDATA', 'DedeUserID']);
});

test('checkPlatformLogin falls back to the page and reports why when signed out', async () => {
  const landed = makeDriver({
    cookies: [],
    page: { href: 'https://creator.xiaohongshu.com/login?redirectReason=401', text: '短信登录 发送验证码', hasLoggedInMark: false },
  });
  const res = await landed.checkPlatformLogin('xhs');
  assert.equal(res.ok, false);
  assert.match(res.reason, /小红书/);
  assert.match(res.reason, /没有登录/);

  const byText = makeDriver({
    cookies: [],
    page: { href: 'https://x.com/', text: '使用手机号继续 登录或注册', hasLoggedInMark: false },
  });
  assert.equal((await byText.checkPlatformLogin('x')).ok, false);
});

test('checkPlatformLogin accepts a page that shows a logged-in marker even without the session cookie', async () => {
  const drv = makeDriver({
    cookies: [],
    page: { href: 'https://www.tiktok.com/tiktokstudio', text: 'TikTok Studio Upload Analytics', hasLoggedInMark: true },
  });
  const res = await drv.checkPlatformLogin('tiktok');
  assert.equal(res.ok, true);
  assert.equal(res.via, 'page');
});

test('checkPlatformLogin never throws: a broken page read becomes a readable failure', async () => {
  const drv = makeDriver({ cookies: [], evaluateFails: true });
  const res = await drv.checkPlatformLogin('youtube');
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.match(res.reason, /读不到/);
});

test('a platform with no logged-in marker is never called signed in just because the page has a body', async () => {
  // The page reports `hasLoggedInMark: false` — exactly what the injected expression now yields when the platform
  // declared no selector. Previously the selector defaulted to 'body', which always exists, so every such platform
  // read as signed in and its signed-out scrape looked like "structure changed".
  const drv = makeDriver({
    cookies: [],
    page: { href: 'https://studio.youtube.com/', text: '登录 以查看您的频道', hasLoggedInMark: false },
  });
  const res = await drv.checkPlatformLogin('youtube');
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.match(res.reason, /暂时无法确认登录状态/);
});

test('checkLogin now runs a native check for every shipped platform instead of skipping them', async () => {
  const drv = makeDriver({
    cookies: [cookie('SESSDATA', '.bilibili.com'), cookie('auth_token', '.x.com')],
  });
  const res = await drv.checkLogin(['bilibili', 'x', 'threads']);
  assert.equal(res.bilibili.ok, true);
  assert.equal(res.x.ok, true);
  // Unknown ids stay skipped: an unrecognised platform is not an expired login.
  assert.equal(res.threads.skipped, true);
  assert.equal(res.threads.ok, false);
});

test('scrapeFollowersForProfile explains an empty read instead of returning a bare null', async () => {
  const drv = makeDriver({
    cookies: [],
    page: { href: 'https://creator.xiaohongshu.com/login', text: '短信登录', hasLoggedInMark: false },
  });
  const out = await scrapeFollowersForProfile(drv, { brand: '测试品牌' }, { only: ['xhs'] });
  assert.ok(out.xhs);
  assert.ok(!('null' in out.xhs));
  assert.equal(out.xhs.notLoggedIn, true);
  assert.match(out.xhs.error, /小红书/);
});

test('the 小红书 reader reports a signed-out API payload as a login problem, not a TypeError', async () => {
  // The creator console answers 401 with no `data` when signed out; the reader must not read `data.thirty` blind.
  const drv = new ChromeDriver(
    { pluginDir: '/unused' },
    { brand: '测试品牌', key: 'test', chromePort: 9399, userDataDir: '/tmp/unused' },
    {
      sleep: async () => {},
      shim: {
        async launchChrome() {},
        closeConnection() {},
        chrome: {
          tabs: {
            async create({ url }) { return { id: 90, url }; },
            async get(id) { return { id, url: 'https://creator.xiaohongshu.com/statistics/fans-data' }; },
            async remove() {},
          },
          debugger: { async sendCommand() { return { cookies: [] }; } },
        },
      },
      pluginLibs: {
        pub: { ADAPTERS: {} },
        cdp: {
          async evaluate() {
            return { error: '接口返回 HTTP 401', unauthorized: true };
          },
        },
      },
    },
  );
  drv.sleep = async () => {};
  drv.withTab = async (_url, fn) => fn(90);
  await assert.rejects(
    () => followerCollectors.xhs(drv),
    /小红书没有登录/,
  );
});

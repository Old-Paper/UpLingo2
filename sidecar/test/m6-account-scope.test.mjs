import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ALL_PLATFORMS, loadConfig } from '../src/config.mjs';
import { collectBrandTelemetry } from '../src/collectors.mjs';
import { accountPlatforms, matchAccountId, platformSlug } from '../src/inchwise-bridge.mjs';
import { openSidecarDB } from '../src/db.mjs';
import { createHub } from '../src/hub.mjs';

const acc = (id, brand, platform, enabled = true) => ({ id, brand, platform, enabled });
const accounts = [
  acc('m_b', '墨点实验室', 'B站'), acc('m_y', '墨点实验室', 'YouTube'), acc('m_d', '墨点实验室', '抖音'), acc('m_x', '墨点实验室', '小红书'),
  acc('y_b', '莫扬Moyang', 'bilibili'), acc('y_y', '莫扬Moyang', 'YouTube'), acc('y_off', '莫扬Moyang', '抖音', false),
  acc('y_gzh', '莫扬Moyang', '公众号'),
];

test('platform names match the way the app spells them, and a brand covers only what it added', () => {
  assert.equal(platformSlug('B站'), 'bilibili');
  assert.equal(platformSlug('Bilibili'), 'bilibili');
  assert.equal(platformSlug('xiaohongshu'), 'xhs');
  assert.equal(platformSlug('Twitter'), 'x');
  assert.equal(platformSlug('公众号'), null);
  assert.equal(matchAccountId(accounts, '莫扬Moyang', 'bilibili'), 'y_b');
  assert.deepEqual(accountPlatforms(accounts, '墨点实验室'), ['bilibili', 'xhs', 'douyin', 'youtube']);
  // A switched-off 抖音 and a 公众号 (no browser page) add nothing.
  assert.deepEqual(accountPlatforms(accounts, '莫扬Moyang'), ['bilibili', 'youtube']);
  assert.deepEqual(accountPlatforms(accounts, '没有的品牌'), []);
});

function hubWith(fetchAccounts) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m6-'));
  const opened = [];
  const checked = [];
  const db = openSidecarDB(path.join(tmp, 'hub.db'));
  const hub = createHub({
    config: loadConfig(),
    db,
    notify: async () => {},
    fetchAccounts,
    createDriver: () => ({
      async ensure() {},
      async openForLogin(urls) { opened.push(...urls); },
      async checkLogin(ids) { checked.push(...ids); return Object.fromEntries(ids.map((id) => [id, { ok: true }])); },
      async close() {},
    }),
  });
  return { hub, opened, checked, done: () => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

test('登录 and 登录体检 open only the platforms the brand has accounts on', async () => {
  const h = hubWith(() => accounts);
  try {
    const res = await h.hub.login({ brand: '莫扬', targetBrand: '莫扬Moyang' });
    assert.deepEqual(res.platforms, ['bilibili', 'youtube']);
    assert.equal(h.opened.length, 2);
    assert.ok(h.opened.some((u) => u.includes('bilibili.com')) && h.opened.some((u) => u.includes('youtube.com')));
    const doc = await h.hub.doctor({ brand: '莫扬' });
    assert.deepEqual(h.checked, ['bilibili', 'youtube']);
    assert.equal(doc.lines.length, 2);
  } finally { h.done(); }
});

test('登录 with only opens strictly the requested single platform and handles unknown/empty only safely', async () => {
  const multiAccounts = [
    ...accounts,
    acc('m_ch', '墨点实验室', '视频号'),
  ];
  const h = hubWith(() => multiAccounts);
  try {
    const single = await h.hub.login({ brand: '墨点实验室', only: ['channels'] });
    assert.deepEqual(single.platforms, ['channels']);
    assert.equal(h.opened.length, 1);
    assert.ok(h.opened[0].includes('channels.weixin.qq.com'), `expected channels URL, got ${h.opened[0]}`);
    assert.ok(
      h.opened.every((u) => !u.includes('bilibili.com') && !u.includes('douyin.com') && !u.includes('xiaohongshu.com') && !u.includes('youtube.com')),
      `must not open other platforms of same brand, got ${h.opened.join(', ')}`,
    );

    h.opened.length = 0;
    const unknown = await h.hub.login({ brand: '墨点实验室', only: ['nonexistent-platform'] });
    assert.deepEqual(unknown.platforms, []);
    assert.equal(h.opened.length, 0);

    const empty = await h.hub.login({ brand: '墨点实验室', only: [] });
    assert.deepEqual(empty.platforms, []);
    assert.equal(h.opened.length, 0);

    const notOwned = await h.hub.login({ brand: '莫扬', targetBrand: '莫扬Moyang', only: ['channels'] });
    assert.deepEqual(notOwned.platforms, []);
    assert.equal(h.opened.length, 0);
  } finally { h.done(); }
});

test('a brand with no accounts opens nothing; an unreadable 积微 still lets you log in everywhere', async () => {
  const none = hubWith(() => []);
  try {
    const res = await none.hub.login({ brand: '墨点实验室' });
    assert.deepEqual(res.platforms, []);
    assert.equal(none.opened.length, 0);
    const doc = await none.hub.doctor({ brand: '墨点实验室' });
    assert.equal(none.checked.length, 0);
    assert.match(doc.lines[0], /还没有添加/);
  } finally { none.done(); }
  const broken = hubWith(() => { throw new Error('找不到积微可执行文件'); });
  try {
    const res = await broken.hub.login({ brand: '墨点实验室' });
    assert.equal(res.platforms.length, ALL_PLATFORMS.length);
  } finally { broken.done(); }
});

test('collecting reads only the added platforms, and skips the browser when there are none', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m6c-'));
  const db = openSidecarDB(path.join(tmp, 'hub.db'));
  try {
    const empty = await collectBrandTelemetry({
      config: loadConfig(), db, brand: '墨点实验室', accounts: [], notify: async () => {},
      drvFactory: () => { throw new Error('must not open Chrome'); },
    });
    assert.equal(empty.noAccounts, true);
    assert.deepEqual(empty.followers, {});

    const visited = [];
    const res = await collectBrandTelemetry({
      config: loadConfig(), db, brand: '莫扬', targetBrand: '莫扬Moyang', accounts, notify: async () => {},
      drvFactory: () => ({
        sleep: async () => {},
        async ensure() {},
        async withTab(url, fn) { visited.push(url); return fn(1); },
        async evaluate() { return null; },
        async close() {},
      }),
    });
    assert.deepEqual(res.platforms, ['bilibili', 'youtube']);
    assert.deepEqual(Object.keys(res.followers).sort(), ['bilibili', 'youtube']);
    assert.ok(visited.every((u) => /bilibili|youtube/.test(u)), `opened ${visited.join(', ')}`);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('an unreadable 积微 makes 登录体检 say so instead of alerting on platforms the brand never added', async () => {
  const broken = hubWith(() => { throw new Error('找不到积微可执行文件'); });
  try {
    const doc = await broken.hub.doctor({ brand: '墨点实验室' });
    assert.equal(broken.checked.length, 0);
    assert.equal(doc.accountsUnknown, true);
    assert.match(doc.lines[0], /没读到积微的账号列表/);
  } finally { broken.done(); }
});

test('a brand name finds its own browser: explicit entries stay, 「莫扬」 is the 莫扬Moyang browser, and a vague name is refused', async () => {
  const { resolveBrandProfile, sameBrowser } = await import('../src/config.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m6p-'));
  const write = (profiles) => {
    const file = path.join(tmp, `c${Math.random()}.json`);
    fs.writeFileSync(file, JSON.stringify({ profiles }));
    return loadConfig(file);
  };
  try {
    const custom = write({ 莫扬Moyang: { key: 'mine', chromePort: 9400 } });
    assert.equal(custom.profiles['莫扬Moyang'].key, 'mine', 'a built-in name with its own key keeps it');
    assert.equal(custom.profiles['莫扬Moyang'].chromePort, 9400);

    const two = write({ 莫扬工作室: { key: 'studio', chromePort: 9500 } });
    assert.equal(resolveBrandProfile('莫扬', two).key, 'moyang', 'the old name goes to the built-in browser, not the first 「莫扬…」');
    assert.ok(sameBrowser('莫扬', two.profiles['莫扬Moyang'], two), 'an episode stored as 「莫扬」 is the renamed browser\'s');
    assert.ok(!sameBrowser('墨点实验室', two.profiles['莫扬Moyang'], two));

    const vague = write({ 莫扬甲: { key: 'a', chromePort: 9501 }, 莫扬乙: { key: 'b', chromePort: 9502 } });
    assert.throws(() => resolveBrandProfile('扬', vague), /多个/);
    assert.equal(resolveBrandProfile('莫扬甲', vague).key, 'a');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collecting every browser never lets two of them write to the same 积微 brand', async () => {
  const { collectAll } = await import('../src/collectors.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m6d-'));
  const file = path.join(tmp, 'c.json');
  fs.writeFileSync(file, JSON.stringify({ profiles: { 莫扬Moyang: { key: 'moyang', chromePort: 9334 }, 莫扬工作室: { key: 'studio', chromePort: 9500 } } }));
  const config = loadConfig(file);
  const db = openSidecarDB(path.join(tmp, 'hub.db'));
  const opened = [];
  try {
    const res = await collectAll({
      config, db, accounts: [acc('y_b', '莫扬', 'B站')], notify: async () => {},
      drvFactory: (p) => { opened.push(p.key); return { sleep: async () => {}, async ensure() {}, async withTab(_u, fn) { return fn(1); }, async evaluate() { return null; }, async close() {} }; },
    });
    assert.match(res['莫扬Moyang'].skipped, /同一个账号分组/);
    assert.match(res['莫扬工作室'].skipped, /同一个账号分组/);
    assert.ok(!opened.includes('moyang') && !opened.includes('studio'), `opened ${opened}`);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

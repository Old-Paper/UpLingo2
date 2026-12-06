import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultSidecarDbPath, openSidecarDB } from '../src/db.mjs';
import { ChromeDriver } from '../src/driver.mjs';
import { youtubeReplayJoinRequest } from '../src/follower-pages.mjs';
import { followerCollectors, resolveFollowerSeries } from '../src/followers.mjs';
import {
  OVERRIDE_FILENAME,
  canonicalJsonBytes,
  getPlatformRules,
  loadBuiltInPlatformRules,
} from '../src/platform-rules.mjs';

test('follower-pages.mjs contains zero window.fetch or XHR prototype monkeypatching', () => {
  const src = fs.readFileSync(new URL('../src/follower-pages.mjs', import.meta.url), 'utf8');
  assert.equal(/window\.fetch\s*=/.test(src), false);
  assert.equal(/XMLHttpRequest\.prototype/.test(src), false);
});

test('ChromeDriver.captureNetworkRequests captures matching CDP requests and cleanups Network.disable', async () => {
  const listeners = new Set();
  const commands = [];
  let tabClosed = false;
  const shim = {
    async launchChrome() {},
    closeConnection() {},
    chrome: {
      tabs: {
        async create() { return { id: 77 }; },
        async remove() { tabClosed = true; },
      },
      debugger: {
        onDetach: { addListener() {} },
        onEvent: {
          addListener(fn) { listeners.add(fn); },
          removeListener(fn) { listeners.delete(fn); },
        },
        async sendCommand({ tabId }, method, params) {
          commands.push({ tabId, method, params });
          if (method === 'Network.getRequestPostData') {
            return { postData: JSON.stringify({ context: { client: { hl: 'en' } } }) };
          }
          if (method === 'Network.getResponseBody') {
            return { body: '{"ok":true}', base64Encoded: false };
          }
          return {};
        },
      },
    },
  };

  const drv = new ChromeDriver({}, {}, { shim, pluginLibs: { pub: null, cdp: { evaluate: async () => null } } });
  const { requests } = await drv.captureNetworkRequests(77, {
    urlPattern: /\/youtubei\/v1\/yta_web\/join/,
    collectResponseBody: true,
    timeoutMs: 1000,
    triggerFn: async () => {
      for (const fn of listeners) {
        fn({ tabId: 77 }, 'Network.requestWillBeSent', {
          requestId: 'req-ignored',
          request: { url: 'https://studio.youtube.com/favicon.ico', method: 'GET', headers: {} },
        });
        fn({ tabId: 77 }, 'Network.requestWillBeSent', {
          requestId: 'req-1',
          request: {
            url: 'https://studio.youtube.com/youtubei/v1/yta_web/join?alt=json',
            method: 'POST',
            headers: { Authorization: 'SAPISIDHASH test', host: 'studio.youtube.com' },
            hasPostData: true,
          },
        });
        fn({ tabId: 77 }, 'Network.responseReceived', {
          requestId: 'req-1',
          response: { status: 200, headers: { 'content-type': 'application/json' } },
        });
        fn({ tabId: 77 }, 'Network.loadingFinished', { requestId: 'req-1' });
      }
    },
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers.Authorization, 'SAPISIDHASH test');
  assert.match(requests[0].postData, /context/);
  assert.equal(requests[0].responseBody, '{"ok":true}');
  assert.equal(listeners.size, 0);
  assert.equal(commands.some((c) => c.method === 'Network.enable'), true);
  assert.equal(commands.some((c) => c.method === 'Network.disable'), true);
  assert.equal(tabClosed, false);
});

test('youtubeReplayJoinRequest sanitizes restricted headers and builds daily/lifetime subscriber series', async () => {
  const prevFetch = globalThis.fetch;
  let capturedInit = null;
  let capturedUrl = '';
  globalThis.fetch = async (url, init) => {
    capturedUrl = url;
    capturedInit = init;
    return {
      ok: true,
      json: async () => ({
        results: [
          {
            key: 'daily',
            value: {
              resultTable: {
                dimensionColumns: [{ dateIds: { values: [20261118, 20261119] } }],
                metricColumns: [{ counts: { values: [2, -1] } }],
              },
            },
          },
          {
            key: 'lifetime',
            value: {
              resultTable: {
                metricColumns: [{ counts: { values: [500] } }],
              },
            },
          },
        ],
      }),
    };
  };

  try {
    const out = await youtubeReplayJoinRequest({
      url: 'https://studio.youtube.com/youtubei/v1/yta_web/join',
      headers: {
        ':authority': 'studio.youtube.com',
        host: 'studio.youtube.com',
        cookie: 'SECRET=1',
        'content-length': '123',
        Authorization: 'SAPISIDHASH ok',
      },
      postBody: JSON.stringify({ context: { client: { hl: 'zh-CN' } }, connectors: ['old'] }),
      channel: 'UC123',
      days: 30,
    });
    assert.equal(capturedUrl, 'https://studio.youtube.com/youtubei/v1/yta_web/join');
    assert.equal(capturedInit.headers.host, undefined);
    assert.equal(capturedInit.headers.cookie, undefined);
    assert.equal(capturedInit.headers[':authority'], undefined);
    assert.equal(capturedInit.headers.Authorization, 'SAPISIDHASH ok');
    const sentBody = JSON.parse(capturedInit.body);
    assert.equal(sentBody.connectors, undefined);
    assert.equal(sentBody.nodes.length, 2);
    assert.equal(out.lifetime, 500);
    assert.deepEqual(out.days, [
      { day: '2026-11-18', net: 2 },
      { day: '2026-11-19', net: -1 },
    ]);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('followerCollectors.youtube uses CDP captureNetworkRequests + replay when driver supports CDP sniffing', async () => {
  let step = 0;
  const mockDrv = {
    sleep: async () => {},
    async withTab(_url, fn) { return fn(99); },
    async captureNetworkRequests(_tabId, { triggerFn }) {
      let sent = false;
      await triggerFn(() => sent);
      sent = true;
      return {
        requests: [{
          url: 'https://studio.youtube.com/youtubei/v1/yta_web/join',
          headers: { Authorization: 'SAPISIDHASH 1' },
          postData: JSON.stringify({ context: {} }),
        }],
      };
    },
    async evaluate(_tabId, expr) {
      step += 1;
      if (step === 1) return 'Current subscribers\n1,200';
      if (expr.includes('youtubeFindChannelInfo')) return { channel: 'UC_CDP' };
      if (expr.includes('youtubeNavigateAnalyticsStep')) return true;
      if (expr.includes('youtubeReplayJoinRequest')) {
        return { lifetime: 1200, days: [{ day: '2026-11-19', net: 5 }, { day: '2026-11-20', net: 3 }] };
      }
      return null;
    },
  };

  const raw = await followerCollectors.youtube(mockDrv);
  assert.equal(raw.total, 1200);
  const series = resolveFollowerSeries(raw, '2026-11-21');
  assert.deepEqual(series, [
    { day: '2026-11-21', total: 1200 },
    { day: '2026-11-20', total: 1200 },
    { day: '2026-11-19', total: 1197 },
  ]);
});

test('platform-rules verifies Ed25519 signatures and rejects tampered payloads, symlinks, and prototype pollution', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-rules-'));
  const overridePath = path.join(tmpDir, OVERRIDE_FILENAME);
  const builtIn = loadBuiltInPlatformRules();

  try {
    const patchRules = {
      version: 2,
      platforms: {
        tiktok: {
          loginUrl: 'https://www.tiktok.com/creator-center',
          follower: { countSelector: '[data-e2e="new-followers"]' },
        },
      },
    };
    const sig = crypto.sign(null, canonicalJsonBytes(patchRules), privateKey).toString('base64');
    fs.writeFileSync(overridePath, JSON.stringify({ signature: sig, rules: patchRules }), 'utf8');

    const loaded = getPlatformRules({ dataDir: tmpDir, publicKeyPem });
    assert.equal(loaded.platforms.tiktok.loginUrl, 'https://www.tiktok.com/creator-center');
    assert.equal(loaded.platforms.tiktok.follower.countSelector, '[data-e2e="new-followers"]');
    assert.equal(loaded.platforms.bilibili.loginUrl, builtIn.platforms.bilibili.loginUrl);

    // Tamper payload without re-signing -> silent fallback
    fs.writeFileSync(overridePath, JSON.stringify({
      signature: sig,
      rules: { ...patchRules, platforms: { tiktok: { loginUrl: 'https://evil.example/' } } },
    }), 'utf8');
    const afterTamper = getPlatformRules({ dataDir: tmpDir, publicKeyPem });
    assert.equal(afterTamper.platforms.tiktok.loginUrl, builtIn.platforms.tiktok.loginUrl);

    // Prototype pollution string signed with matching key -> still rejected
    const pollutedRaw = '{"rules":{"version":2,"platforms":{"__proto__":{"polluted":true}}},"signature":"' + sig + '"}';
    fs.writeFileSync(overridePath, pollutedRaw, 'utf8');
    const afterProto = getPlatformRules({ dataDir: tmpDir, publicKeyPem });
    assert.equal(Object.prototype.hasOwnProperty.call(afterProto.platforms, '__proto__'), false);

    // Symlink -> rejected
    const realTarget = path.join(tmpDir, 'real.json');
    fs.writeFileSync(realTarget, JSON.stringify({ signature: sig, rules: patchRules }), 'utf8');
    fs.rmSync(overridePath);
    fs.symlinkSync(realTarget, overridePath);
    const afterSymlink = getPlatformRules({ dataDir: tmpDir, publicKeyPem });
    assert.equal(afterSymlink.platforms.tiktok.loginUrl, builtIn.platforms.tiktok.loginUrl);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('defaultSidecarDbPath and openSidecarDB default to unified OS Application Support / APPDATA sidecar/data/hub.db', () => {
  const macDefault = defaultSidecarDbPath({ platform: 'darwin', env: {} });
  assert.equal(macDefault.endsWith(path.join('Library', 'Application Support', 'Inchwise', 'sidecar', 'data', 'hub.db')), true);

  const winDefault = defaultSidecarDbPath({
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
  });
  assert.equal(winDefault, 'C:\\Users\\demo\\AppData\\Roaming\\Inchwise\\sidecar\\data\\hub.db');

  const tmpSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-sidecar-db-'));
  const prevSupport = process.env.INCHWISE_SUPPORT;
  const prevDb = process.env.SIDECAR_DB;
  process.env.INCHWISE_SUPPORT = tmpSupport;
  delete process.env.SIDECAR_DB;
  try {
    const dbWrap = openSidecarDB();
    dbWrap.setMeta('probe', 'ok');
    assert.equal(dbWrap.getMeta('probe'), 'ok');
    dbWrap.close();

    const expectedPath = path.join(tmpSupport, 'Inchwise', 'sidecar', 'data', 'hub.db');
    assert.equal(fs.existsSync(expectedPath), true);
    // [FORK-FIX]: Windows has no POSIX permission bits, so stat() cannot report 0o700/0o600.
    if (process.platform !== 'win32') {
      const dirMode = fs.statSync(path.dirname(expectedPath)).mode & 0o777;
      const dbMode = fs.statSync(expectedPath).mode & 0o777;
      assert.equal(dirMode, 0o700);
      assert.equal(dbMode, 0o600);
    }
  } finally {
    if (prevSupport === undefined) delete process.env.INCHWISE_SUPPORT;
    else process.env.INCHWISE_SUPPORT = prevSupport;
    if (prevDb === undefined) delete process.env.SIDECAR_DB;
    else process.env.SIDECAR_DB = prevDb;
    fs.rmSync(tmpSupport, { recursive: true, force: true });
  }
});

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { onAbort } from './abort.mjs';
import { createChromeShim } from './chrome-shim.mjs';
import { ALL_PLATFORMS, SLUG_TO_CN } from './config.mjs';
import { getPlatformRules, platformLoginCheck, sessionCookieHits } from './platform-rules.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function sleepJitter(baseMs, jitterRatio = 0.25) {
  const ratio = Math.max(0, Math.min(0.9, Number(jitterRatio) || 0));
  const delta = Math.round(baseMs * ratio * (Math.random() * 2 - 1));
  return sleep(Math.max(50, baseMs + delta));
}

export class ChromeDriver {
  constructor(config, profileCfg, deps = {}) {
    this.config = config;
    this.profileCfg = profileCfg;
    this.deps = deps;
    this.shim = deps.shim || createChromeShim(profileCfg, deps);
    this.pluginLibs = deps.pluginLibs || null;
  }

  async loadPlugin() {
    if (this.pluginLibs) {
      globalThis.chrome = this.shim.chrome;
      return this.pluginLibs;
    }
    const pubPath = this.config.pluginDir ? path.join(this.config.pluginDir, 'lib/publish.js') : '';
    const cdpPath = this.config.pluginDir ? path.join(this.config.pluginDir, 'lib/cdp.js') : '';
    if (!pubPath || !fs.existsSync(pubPath) || !fs.existsSync(cdpPath)) {
      globalThis.chrome = this.shim.chrome;
      this.pluginLibs = {
        pub: null,
        cdp: {
          evaluate: async (tabId, expression) => {
            const res = await this.shim.chrome.debugger.sendCommand(
              { tabId },
              'Runtime.evaluate',
              { expression, awaitPromise: true, returnByValue: true },
            );
            if (res?.exceptionDetails) {
              const msg = res.exceptionDetails.exception?.description
                || res.exceptionDetails.text
                || 'Runtime.evaluate failed';
              throw new Error(msg);
            }
            return res?.result?.value;
          },
        },
      };
      return this.pluginLibs;
    }
    globalThis.chrome = this.shim.chrome;
    const pub = await import(pathToFileURL(pubPath).href);
    const cdp = await import(pathToFileURL(cdpPath).href);
    this.pluginLibs = { pub, cdp };
    return this.pluginLibs;
  }

  async ensure(opts = {}) {
    globalThis.chrome = this.shim.chrome;
    await this.shim.launchChrome(opts);
  }

  async evaluate(tabId, expr) {
    const libs = await this.loadPlugin();
    return libs.cdp.evaluate(tabId, expr);
  }

  async sendCommand(tabId, method, params = {}) {
    await this.ensure();
    return this.shim.chrome.debugger.sendCommand({ tabId }, method, params);
  }

  async captureNetworkRequests(
    tabId,
    { urlPattern, triggerFn, timeoutMs = 15000, collectResponseBody = false } = {},
  ) {
    await this.ensure();
    const dbg = this.shim.chrome.debugger;
    const matcher = urlPattern instanceof RegExp
      ? (u) => urlPattern.test(String(u || ''))
      : (u) => String(u || '').includes(String(urlPattern || ''));

    const pending = new Map();
    const completed = [];
    const waiters = [];
    const notify = () => {
      while (waiters.length) {
        const resolve = waiters.shift();
        resolve();
      }
    };

    const finalizeRecord = async (rec) => {
      if (rec._finalized) return;
      if (rec.hasPostData && !rec.postData) {
        const postRes = await dbg.sendCommand(
          { tabId },
          'Network.getRequestPostData',
          { requestId: rec.requestId },
        ).catch(() => null);
        if (postRes?.postData) rec.postData = postRes.postData;
      }
      if (collectResponseBody && !rec._bodyFetched) {
        rec._bodyFetched = true;
        const bodyRes = await dbg.sendCommand(
          { tabId },
          'Network.getResponseBody',
          { requestId: rec.requestId },
        ).catch(() => null);
        if (bodyRes) {
          rec.responseBody = bodyRes.base64Encoded
            ? Buffer.from(bodyRes.body || '', 'base64').toString('utf8')
            : (bodyRes.body || '');
        }
      }
      if (!rec._finalized) {
        rec._finalized = true;
        completed.push({
          requestId: rec.requestId,
          url: rec.url,
          method: rec.method,
          headers: rec.headers,
          postData: rec.postData,
          status: rec.status,
          responseHeaders: rec.responseHeaders,
          responseBody: rec.responseBody,
        });
        notify();
      }
    };

    const onEvent = (source, method, params = {}) => {
      if (source?.tabId !== tabId) return;
      if (method === 'Network.requestWillBeSent') {
        const req = params.request || {};
        if (!matcher(req.url)) return;
        const inlinePostData = req.postData
          ?? (Array.isArray(req.postDataEntries) ? req.postDataEntries.map((e) => e.bytes || '').join('') : '');
        const rec = {
          requestId: params.requestId,
          url: req.url,
          method: req.method || 'GET',
          headers: req.headers || {},
          hasPostData: Boolean(req.hasPostData),
          postData: inlinePostData,
          status: null,
          responseHeaders: {},
          responseBody: null,
          _bodyFetched: false,
          _finalized: false,
        };
        pending.set(params.requestId, rec);
        if (!collectResponseBody && (!rec.hasPostData || rec.postData)) {
          finalizeRecord(rec).catch(() => {});
        }
      } else if (method === 'Network.responseReceived') {
        const rec = pending.get(params.requestId);
        if (!rec) return;
        rec.status = params.response?.status ?? rec.status;
        rec.responseHeaders = params.response?.headers || rec.responseHeaders;
      } else if (method === 'Network.loadingFinished') {
        const rec = pending.get(params.requestId);
        if (!rec) return;
        finalizeRecord(rec).catch(() => {});
      }
    };

    dbg.onEvent?.addListener(onEvent);
    await dbg.sendCommand({ tabId }, 'Network.enable', {}).catch(() => {});
    try {
      const deadline = Date.now() + Math.max(200, Number(timeoutMs) || 15000);
      const triggerResult = typeof triggerFn === 'function'
        ? await triggerFn(() => completed.length > 0)
        : undefined;
      while (completed.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            const idx = waiters.indexOf(done);
            if (idx >= 0) waiters.splice(idx, 1);
            resolve();
          }, Math.min(250, Math.max(10, deadline - Date.now())));
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          waiters.push(done);
        });
      }
      if (completed.length === 0 && pending.size > 0) {
        for (const rec of pending.values()) {
          if (!rec._finalized) await finalizeRecord(rec).catch(() => {});
        }
      }
      return { requests: completed, triggerResult };
    } finally {
      dbg.onEvent?.removeListener(onEvent);
      await dbg.sendCommand({ tabId }, 'Network.disable', {}).catch(() => {});
    }
  }

  async withTab(url, fn, { wait = 8000 } = {}) {
    await this.ensure();
    const t = await this.shim.chrome.tabs.create({ url, active: false });
    // Stopped mid-read: close this tab too, or it keeps reading in a Chrome someone else may take next.
    const forget = onAbort(() => this.shim.chrome.tabs.remove(t.id));
    try {
      await sleep(wait);
      return await fn(t.id);
    } finally {
      forget();
      await this.shim.chrome.tabs.remove(t.id).catch(() => {});
    }
  }

  /// Every cookie this Chrome holds, in one round trip, whatever tab is open (`Network.getAllCookies` is
  /// browser-scoped). `null` when the command is unavailable, so a caller can tell "no cookies" from "can't tell".
  async readAllCookies(tabId) {
    const dbg = this.shim.chrome?.debugger;
    if (typeof dbg?.sendCommand !== 'function') return null;
    const send = (id) => dbg.sendCommand({ tabId: id }, 'Network.getAllCookies', {});
    try {
      if (tabId != null) return (await send(tabId))?.cookies || [];
    } catch {
      // A tab that is gone (or was never attached) still tells us the browser is reachable: retry on a blank one.
    }
    let probe = null;
    try {
      probe = await this.shim.chrome.tabs.create({ url: 'about:blank', active: false });
      return (await send(probe.id))?.cookies || [];
    } catch {
      return null;
    } finally {
      if (probe) await this.shim.chrome.tabs.remove(probe.id).catch(() => {});
    }
  }

  /// Login state of one platform: its session cookies first (one cheap round trip, no page load), then the page
  /// itself only when the cookies are inconclusive. Never throws: a failure reads as "not signed in, here's why".
  async checkPlatformLogin(slug) {
    const rules = getPlatformRules();
    const check = platformLoginCheck(slug, rules);
    if (!check) return { ok: false, skipped: true, reason: '该平台还没有配置登录检测规则' };
    const url = rules.platforms?.[slug]?.loginUrl;
    if (!url) return { ok: false, skipped: true, reason: '该平台还没有配置登录页' };

    const sleepFn = this.deps.sleep || ((ms) => sleepJitter(ms, 0.25));
    const loggedOutUrlRe = check.loggedOutUrlRegex ? new RegExp(check.loggedOutUrlRegex, 'i') : null;
    const loggedOutTextRe = check.loggedOutTextRegex ? new RegExp(check.loggedOutTextRegex, 'i') : null;
    const loggedInTextRe = check.loggedInTextRegex ? new RegExp(check.loggedInTextRegex, 'i') : null;

    const cookies = await this.readAllCookies();
    const hits = sessionCookieHits(slug, cookies, rules);
    if (hits.length) return { ok: true, via: 'cookie', cookieNames: hits.map((c) => c.name) };

    // No session cookie: open the page once and decide from where it lands and what it shows.
    let t = null;
    try {
      t = await this.shim.chrome.tabs.create({ url, active: false });
      const forget = onAbort(() => this.shim.chrome.tabs.remove(t.id));
      try {
        let last = null;
        for (let i = 0; i < 6; i++) {
          await sleepFn(i === 0 ? 2500 : 1800);
          const tabInfo = this.shim.chrome.tabs.get
            ? await this.shim.chrome.tabs.get(t.id).catch(() => null)
            : null;
          const state = await this.evaluate(t.id, `(() => {
            const text = (document.body && document.body.innerText) || '';
            const sel = ${JSON.stringify(check.loggedInSelector || '')};
            return {
              href: String(location.href || ''),
              text: text.slice(0, 4000),
              // No selector means the platform declared no marker: that is "no evidence", not "signed in".
              hasLoggedInMark: sel ? Boolean(document.querySelector(sel)) : false,
            };
          })()`).catch(() => null);
          if (!state) continue;
          last = { ...state, tabUrl: String(tabInfo?.url || '') };
          if (loggedOutUrlRe && (loggedOutUrlRe.test(state.href) || loggedOutUrlRe.test(last.tabUrl))) {
            return { ok: false, reason: `${SLUG_TO_CN[slug] || slug} 没有登录（跳到了登录页）` };
          }
          if (loggedOutTextRe && loggedOutTextRe.test(state.text)) {
            return { ok: false, reason: `${SLUG_TO_CN[slug] || slug} 没有登录（页面显示登录框）` };
          }
          // The page settled somewhere real and holds a logged-in marker: signed in, cookie name just changed.
          if (state.hasLoggedInMark || loggedInTextRe?.test(state.text)) {
            return { ok: true, via: 'page' };
          }
        }
        if (cookies == null) {
          return { ok: false, reason: `${SLUG_TO_CN[slug] || slug} 登录状态读不到（浏览器调试通道不可用）` };
        }
        return {
          ok: false,
          reason: `${SLUG_TO_CN[slug] || slug} 没有登录（没找到会话 Cookie${last?.href ? `，页面停在 ${last.href}` : ''}）`,
        };
      } finally {
        forget();
        await this.shim.chrome.tabs.remove(t.id).catch(() => {});
      }
    } catch (e) {
      return { ok: false, reason: `${SLUG_TO_CN[slug] || slug} 登录检查失败：${String(e.message || e).slice(0, 120)}` };
    }
  }

  async checkTikTokLogin() {
    return this.checkPlatformLogin('tiktok');
  }

  async checkLogin(ids) {
    const libs = await this.loadPlugin();
    await this.ensure();
    const adapters = libs.pub?.ADAPTERS || {};
    const pluginIds = ids.filter((id) => Boolean(adapters[id]));
    const nativeIds = ids.filter((id) => !adapters[id]);
    const out = pluginIds.length > 0
      ? await libs.pub.preflight(pluginIds, { keepTabs: false })
      : {};
    for (const id of nativeIds) {
      // Every platform we ship rules for answers for itself now; an unknown id stays skipped rather than alarming.
      out[id] = ALL_PLATFORMS.includes(id)
        ? await this.checkPlatformLogin(id)
        : { ok: false, skipped: true, reason: '外部发布插件暂不支持该平台登录体检' };
    }
    return out;
  }

  async openForLogin(urls) {
    await this.ensure({ foreground: true });
    for (const u of urls) {
      await this.shim.chrome.tabs.create({ url: u, active: true });
    }
  }

  async close() {
    this.shim.closeConnection();
  }

  /// Quits the Chrome only if this run started it (see chrome-shim `shutdownIfLaunched`).
  /// `force: false` leaves it running while `shouldKeepAlive()` says a sign-in window is live.
  async shutdownIfStarted({ force = true, shouldKeepAlive = null } = {}) {
    if (this.shim.shutdownIfLaunched) return this.shim.shutdownIfLaunched({ force, shouldKeepAlive });
    this.shim.closeConnection();
    return true;
  }
}

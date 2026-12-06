#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { onAbort } from './abort.mjs';
import { ALL_PLATFORMS, LOGIN_PAGES, SLUG_TO_CN, ensureBrandProfile, loadConfig, resolveBrandProfile } from './config.mjs';
import { openSidecarDB } from './db.mjs';
import { ChromeDriver, sleep } from './driver.mjs';
import { createNotifier } from './feishu.mjs';
import { accountPlatforms, fetchInchwiseAccounts, resolveTargetBrand } from './inchwise-bridge.mjs';
import { clearLoginWindow, loginWindowActive, loginWindowMs, markLoginWindow } from './login-window.mjs';

/// How long 登录 waits for a running collect/comments job to release the brand's Chrome before giving up.
/// Kept under the app's 45s login timeout, so waiting here still ends with a message instead of a killed process.
const LOGIN_LEASE_WAIT_MS = 30 * 1000;

export function createHub({ config = loadConfig(), db = openSidecarDB(), createDriver, notify, fetchAccounts, loginWindowCheck = loginWindowActive } = {}) {
  const sendNote = notify || createNotifier(config);
  const drvFactory = createDriver || ((profileCfg) => new ChromeDriver(config, profileCfg));
  const loadAccounts = fetchAccounts || (() => fetchInchwiseAccounts(config));

  /// The platforms a brand's browser is for: the ones it has accounts on in 积微 (`only` narrows it further). When
  /// 积微 can't be read at all, every platform, as before, so logging in never waits on it.
  function accountScope(profile, { targetBrand = null, only = null } = {}) {
    let platforms = ALL_PLATFORMS;
    let accountBrand = targetBrand || profile.brand;
    let known = false;
    try {
      const accounts = loadAccounts();
      accountBrand = targetBrand || resolveTargetBrand(accounts, profile.brand) || profile.brand;
      platforms = accountPlatforms(accounts, accountBrand);
      known = true;
    } catch {}
    if (only) platforms = platforms.filter((id) => only.includes(id));
    return { platforms, accountBrand, known };
  }

  const noAccountsText = (scope) => `积微里「${scope.accountBrand}」还没有添加浏览器助手能打开的平台账号（${ALL_PLATFORMS.map((id) => SLUG_TO_CN[id]).join('、')}），先在「账号」页添加`;

  async function doctor({ brand, targetBrand = null, only = null, notify: shouldNotify = false } = {}) {
    const profile = resolveBrandProfile(brand, config);
    const scope = accountScope(profile, { targetBrand, only });
    if (!scope.known) {
      // Without 积微's accounts every platform would be checked, and the ones this brand doesn't use would raise
      // login alerts for nothing.
      const text = '没读到积微的账号列表，这次没有检查登录（打开积微后再试）。';
      console.log(`[${profile.brand}:${profile.chromePort}]\n${text}`);
      return { brand: profile.brand, profile, ok: false, bad: [], lines: [text], platforms: [], accountsUnknown: true };
    }
    if (!scope.platforms.length) {
      const text = `${noAccountsText(scope)}，没有检查登录。`;
      console.log(`[${profile.brand}:${profile.chromePort}]\n${text}`);
      return { brand: profile.brand, profile, ok: true, bad: [], lines: [text], platforms: [] };
    }
    // A sign-in window is live: its Chrome is the user's. 体检 opens its own tabs in that same window (cookies are
    // read browser-wide), so it waits for the sign-in to be over rather than disturb the page being signed in on.
    if (await loginWindowCheck(db, profile)) {
      const text = `「${profile.brand}」正在登录，这次没有检查登录，免得把登录页顶掉。`;
      console.log(`[${profile.brand}:${profile.chromePort}]\n${text}`);
      return { brand: profile.brand, profile, ok: true, bad: [], lines: [text], platforms: [], skipped: 'login_window' };
    }
    const drv = drvFactory({ ...profile, chromeBin: config.chromeBin });
    try {
      await drv.ensure();
      const res = await drv.checkLogin(scope.platforms);
      const lines = scope.platforms.map((id) => {
        const item = res[id];
        if (item?.ok) return `${SLUG_TO_CN[id]}：✅ 已登录`;
        if (item?.skipped) return `${SLUG_TO_CN[id]}：⚠️ ${item.reason || '暂不支持体检'}`;
        return `${SLUG_TO_CN[id]}：❌ ${item?.reason || '未登录'}`;
      });
      const bad = scope.platforms.filter((id) => !res[id]?.ok && !res[id]?.skipped);
      console.log(`[${profile.brand}:${profile.chromePort}]\n${lines.join('\n')}`);
      if (shouldNotify || bad.length) {
        await sendNote(`🩺 登录体检（${profile.brand} · 端口 ${profile.chromePort}）\n${lines.join('\n')}`, { brand: profile.brand });
      }
      return { brand: profile.brand, profile, ok: bad.length === 0, bad, lines, platforms: scope.platforms };
    } finally {
      await drv.close().catch(() => {});
    }
  }

  async function login({ brand, targetBrand = null, only = null } = {}) {
    const profile = resolveBrandProfile(brand, config);
    const scope = accountScope(profile, { targetBrand, only });
    const result = { brand: profile.brand, chromePort: profile.chromePort, userDataDir: profile.userDataDir, platforms: scope.platforms };
    if (!scope.platforms.length) {
      console.log(`${noAccountsText(scope)}，没有打开登录页。`);
      return result;
    }
    const drv = drvFactory({ ...profile, chromeBin: config.chromeBin });
    // Take the brand's Chrome in turn: a collect or comments run already driving it would have its tabs in the same
    // window, and its cleanup would close the window we are about to open. The user just clicked 登录, so wait for
    // a running job to finish instead of refusing: a collect run takes a few seconds to a minute.
    const windowMs = loginWindowMs(config);
    const leaseOwner = `login:${process.pid}:${Date.now()}`;
    const deadline = Date.now() + LOGIN_LEASE_WAIT_MS;
    while (db.acquireLease && !db.acquireLease(profile.key, leaseOwner, windowMs)) {
      if (Date.now() >= deadline) {
        throw new Error(`品牌「${profile.brand}」的专用 Chrome 正在被采集或拉评论的任务使用，等它跑完再点登录`);
      }
      await sleep(500);
    }
    const forgetLease = onAbort(() => db.releaseLease?.(profile.key, leaseOwner));
    try {
      // A sign-in window is live until this moment: unattended runs (collect / comments / doctor) that start
      // meanwhile must neither share this Chrome's tabs nor close it, or the page the user is signing in on
      // disappears and the window comes back showing whatever the other run opened first (B站, typically).
      markLoginWindow(db, profile.key, Date.now() + windowMs);
      await drv.openForLogin(scope.platforms.map((id) => LOGIN_PAGES[id]));
    } catch (err) {
      // No page was opened, so nothing is being signed in on: don't block collecting for the next few minutes.
      clearLoginWindow(db, profile.key);
      throw err;
    } finally {
      // Not `shutdownIfStarted`: the browser stays up on purpose so the user can finish signing in.
      await drv.close();
      db.releaseLease?.(profile.key, leaseOwner);
      forgetLease();
    }
    const names = scope.platforms.map((id) => SLUG_TO_CN[id]).join('、');
    console.log(`已在品牌「${profile.brand}」专用 Chrome（端口 ${profile.chromePort}）打开 ${names} 的登录页，只开积微里录入了账号的平台`);
    return result;
  }

  return { doctor, login, db, config, sleep };
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const opt = (k) => {
    const i = args.indexOf(k);
    if (i >= 0) return args[i + 1] ?? null;
    const eq = args.find((a) => a.startsWith(`${k}=`));
    return eq ? eq.slice(k.length + 1) : null;
  };
  const supportDirArg = opt('--support-dir');
  if (supportDirArg) {
    process.env.INCHWISE_SUPPORT = supportDirArg;
  }
  const rootArg = opt('--root');
  if (rootArg) {
    process.env.INCHWISE_ROOT = rootArg;
  }

  let cfg = loadConfig();
  const brandArg = opt('--brand');
  if (brandArg && ['doctor', 'login', 'collect', 'comments'].includes(cmd)) {
    cfg = (await ensureBrandProfile(brandArg)).config;
  }
  const db = openSidecarDB();
  const hub = createHub({ config: cfg, db });

  try {
    if (cmd === 'doctor') {
      await hub.doctor({ brand: opt('--brand'), targetBrand: opt('--target-brand'), only: opt('--only') ? opt('--only').split(',') : null, notify: args.includes('--notify') });
    } else if (cmd === 'login') {
      await hub.login({ brand: opt('--brand'), targetBrand: opt('--target-brand'), only: opt('--only') ? opt('--only').split(',') : null });
    } else if (cmd === 'collect') {
      // The app stops a run that takes too long: quit the Chrome this run started on the way out.
      const { killLaunchedChrome } = await import('./chrome-shim.mjs');
      const { runAbortCleanups } = await import('./abort.mjs');
      for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => { runAbortCleanups().finally(() => { killLaunchedChrome(); process.exit(143); }); });
      }
      const { collectAll } = await import('./collectors.mjs').catch(() => ({ collectAll: null }));
      if (!collectAll) throw new Error('collectors 模块尚未初始化');
      const res = await collectAll({ config: cfg, db, brand: opt('--brand'), targetBrand: opt('--target-brand') });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'comments') {
      const { killLaunchedChrome } = await import('./chrome-shim.mjs');
      const { runAbortCleanups } = await import('./abort.mjs');
      for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => { runAbortCleanups().finally(() => { killLaunchedChrome(); process.exit(143); }); });
      }
      const { collectComments } = await import('./comments.mjs');
      const brands = opt('--brand') ? [opt('--brand')] : Object.keys(cfg.profiles);
      const out = {};
      for (const b of brands) {
        out[b] = await collectComments({
          config: cfg, db, brand: b, targetBrand: opt('--brand') ? opt('--target-brand') : null,
          work: opt('--work'), only: opt('--only') ? opt('--only').split(',') : null,
        });
      }
      console.log(JSON.stringify(out, null, 2));
      // Nothing written anywhere and something failed: say so in the exit status too, not only in the JSON.
      const platforms = Object.values(out).flatMap((r) => Object.values(r.platforms || {}));
      if (platforms.every((p) => !p.files) && platforms.some((p) => p.errors?.length)) process.exitCode = 2;
    } else if (cmd === 'web' || cmd === 'widget-preview') {
      const { startWidgetServer, fetchInchwiseWidgetSummary } = await import('./widget-server.mjs');
      if (cmd === 'widget-preview') {
        console.log(JSON.stringify(fetchInchwiseWidgetSummary(cfg), null, 2));
      } else {
        // A weak token or a taken port rejects here and reaches main()'s error path.
        await startWidgetServer({ config: cfg });
        await new Promise(() => {});
      }
    } else {
      console.log('用法：hub doctor [--brand 品牌] [--target-brand 积微品牌] | login [--brand 品牌] [--target-brand 积微品牌] | collect [--brand 品牌] | comments [--brand 品牌] [--target-brand 积微品牌] [--work 平台:作品ID] | web | widget-preview');
    }
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('Sidecar 出错：', e.message);
    process.exit(1);
  });
}

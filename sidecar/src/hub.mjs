#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { onAbort } from './abort.mjs';
import { ALL_PLATFORMS, SLUG_TO_CN, ensureBrandProfile, loadConfig, resolveBrandProfile } from './config.mjs';
import { openSidecarDB } from './db.mjs';
import { ChromeDriver, sleep } from './driver.mjs';
import { createNotifier } from './feishu.mjs';
import { accountPlatforms, fetchInchwiseAccounts, resolveTargetBrand } from './inchwise-bridge.mjs';
import { clearLoginWindow, loginWindowActive, loginWindowMs, markLoginWindow } from './login-window.mjs';
import { buildLoginPages, getPlatformRules } from './platform-rules.mjs';

// Give an active read time to release the brand's Chrome before starting navigation.
const LOGIN_LEASE_WAIT_MS = 30 * 1000;

export function createHub({ config = loadConfig(), db = openSidecarDB(), createDriver, notify, fetchAccounts, loginWindowCheck = loginWindowActive } = {}) {
  const sendNote = notify || createNotifier(config);
  const drvFactory = createDriver || ((profileCfg) => new ChromeDriver(config, profileCfg));
  const loadAccounts = fetchAccounts || (() => fetchInchwiseAccounts(config));

  // [FORK-FIX]: Failed account reads must not turn a scoped login into every platform.
  function accountScope(profile, { targetBrand = null, only = null } = {}) {
    let platforms = [];
    let accountBrand = targetBrand || profile.brand;
    let error = null;
    try {
      const accounts = loadAccounts();
      accountBrand = targetBrand || resolveTargetBrand(accounts, profile.brand) || profile.brand;
      platforms = accountPlatforms(accounts, accountBrand);
    } catch (err) {
      error = err;
    }
    if (only) platforms = platforms.filter((id) => only.includes(id));
    return { platforms, accountBrand, error };
  }

  const noAccountsText = (scope) => `积微里「${scope.accountBrand}」还没有添加浏览器助手能打开的平台账号（${ALL_PLATFORMS.map((id) => SLUG_TO_CN[id]).join('、')}），先在「账号」页添加`;

  async function doctor({ brand, targetBrand = null, only = null, notify: shouldNotify = false } = {}) {
    const profile = resolveBrandProfile(brand, config);
    const scope = accountScope(profile, { targetBrand, only });
    if (scope.error) {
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
    if (scope.error) throw new Error(`读取「${scope.accountBrand}」的积微账号列表失败：${scope.error.message}`);
    const result = { brand: profile.brand, chromePort: profile.chromePort, userDataDir: profile.userDataDir, platforms: scope.platforms };
    if (!scope.platforms.length) {
      const error = only
        ? `「${scope.accountBrand}」没有匹配所选平台的可用账号，没有打开登录页。`
        : `${noAccountsText(scope)}，没有打开登录页。`;
      return { ...result, error };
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
    const opened = [];
    const failures = [];
    const hadLoginWindow = Boolean(db.loginKeepAliveActive?.(profile.key));
    try {
      markLoginWindow(db, profile.key, Date.now() + windowMs);
      const pages = buildLoginPages(getPlatformRules());
      const results = await drv.openForLogin(scope.platforms.map((id) => pages[id]));
      for (const [index, navigation] of results.entries()) {
        const slug = scope.platforms[index];
        if (navigation.status === 'fulfilled') opened.push(slug);
        else failures.push(`${SLUG_TO_CN[slug]}：${navigation.reason?.message || navigation.reason}`);
      }
      if (!opened.length) throw new Error(failures.join('；'));
    } catch (err) {
      if (!hadLoginWindow) clearLoginWindow(db, profile.key);
      await drv.shutdownIfStarted?.().catch(() => {});
      throw err;
    } finally {
      await drv.close().catch(() => {});
      db.releaseLease?.(profile.key, leaseOwner);
      forgetLease();
    }
    const names = opened.map((id) => SLUG_TO_CN[id]).join('、');
    const message = `已在品牌「${profile.brand}」专用浏览器打开 ${names} 的登录页`;
    console.log(failures.length ? `${message}\n未打开：${failures.join('；')}` : message);
    return { ...result, platforms: opened, failures };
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
      const only = opt('--only');
      const result = await hub.login({ brand: opt('--brand'), targetBrand: opt('--target-brand'), only: only === null ? null : only.split(',').filter(Boolean) });
      if (result.error) throw new Error(result.error);
    } else if (cmd === 'collect') {
      // The app stops a run that takes too long: quit the Chrome this run started on the way out.
      const { killLaunchedChrome } = await import('./chrome-shim.mjs');
      const { runAbortCleanups } = await import('./abort.mjs');
      for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => { runAbortCleanups().finally(() => { killLaunchedChrome(); process.exit(143); }); });
      }
      const { collectAll } = await import('./collectors.mjs').catch(() => ({ collectAll: null }));
      if (!collectAll) throw new Error('collectors 模块尚未初始化');
      const only = opt('--only');
      const res = await collectAll({
        config: cfg, db, brand: opt('--brand'), targetBrand: opt('--target-brand'),
        only: only === null ? null : only.split(',').filter(Boolean),
      });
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

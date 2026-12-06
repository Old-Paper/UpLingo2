import { onAbort } from './abort.mjs';
import { loadConfig, resolveBrandProfile } from './config.mjs';
import { openSidecarDB } from './db.mjs';
import { ChromeDriver } from './driver.mjs';
import { createNotifier } from './feishu.mjs';
import { scrapeFollowersForProfile } from './followers.mjs';
import { loginWindowActive } from './login-window.mjs';
import {
  accountPlatforms,
  fetchInchwiseAccounts,
  matchAccountId,
  matchingAccounts,
  resolveTargetBrand,
  submitFollowerSnapshot,
} from './inchwise-bridge.mjs';

export async function collectBrandTelemetry({
  config = loadConfig(),
  db = openSidecarDB(),
  brand,
  targetBrand = null,
  rootOverride,
  drvFactory,
  notify,
  only = null,
  skip = [],
  now = new Date(),
  accounts: givenAccounts = null,
  loginWindowCheck = loginWindowActive,
} = {}) {
  const profile = resolveBrandProfile(brand, config);
  const sendNote = notify || createNotifier(config);
  const accounts = givenAccounts || fetchInchwiseAccounts(config, { rootOverride });
  // The 积微 brand these pages belong to (the 账号 page names it; else it's worked out from the profile's name).
  const accountBrand = targetBrand || resolveTargetBrand(accounts, profile.brand) || profile.brand;
  // Only the platforms this brand has accounts on: the others have nowhere to go, so their pages aren't opened.
  const platforms = accountPlatforms(accounts, accountBrand).filter((id) => (!only || only.includes(id)) && !skip.includes(id));
  if (!platforms.length) {
    return { brand: profile.brand, accountBrand, platforms, noAccounts: true, followers: {} };
  }
  // A sign-in window is open: don't share its Chrome. Its tabs would land in the window the user is signing in on,
  // and the run's own cleanup would close it (see the finally block). Skipping is what keeps that window intact.
  if (await loginWindowCheck(db, profile)) {
    return {
      brand: profile.brand,
      accountBrand,
      platforms,
      skipped: 'login_window',
      note: '「' + profile.brand + '」正在登录，这次没有采集，免得把登录页顶掉',
      followers: {},
    };
  }
  // The same Chrome a 填表 run may be using: take it in turn, so collecting never closes it under that run.
  const leaseOwner = `collect:${process.pid}:${Date.now()}`;
  if (db.acquireLease && !db.acquireLease(profile.key, leaseOwner)) {
    throw new Error(`品牌「${profile.brand}」的专用 Chrome 正被另一个任务使用，这次没有采集`);
  }
  const forget = onAbort(() => db.releaseLease?.(profile.key, leaseOwner));
  let drv;
  try {
    drv = (drvFactory || ((p) => new ChromeDriver(config, p)))({ ...profile, chromeBin: config.chromeBin });
    await drv.ensure();

    // 1. Scrape brand followers & queue strictly as pending agent snapshots in Inchwise
    const scrapedFollowers = await scrapeFollowersForProfile(drv, profile, { only: platforms });
    const followerResults = {};
    for (const [slug, res] of Object.entries(scrapedFollowers)) {
      if (!res || res.error) {
        followerResults[slug] = res || { status: 'missing' };
        continue;
      }
      const accountId = matchAccountId(accounts, accountBrand, slug);
      if (!accountId) {
        const ambiguous = matchingAccounts(accounts, accountBrand, slug).length > 1;
        followerResults[slug] = { total: res.total, skippedReason: ambiguous ? 'ambiguous_cutloom_account' : 'no_matching_cutloom_account' };
        continue;
      }
      // Each day read goes into 积微 at once (see submitFollowerSnapshot): 「今天」 and its curve follow.
      const queuedDays = [];
      // Oldest first, so a day is judged against the days before it (the zero guard looks back, not forward).
      for (const point of [...(res.series || [])].sort((a, b) => (a.day < b.day ? -1 : 1))) {
        const out = submitFollowerSnapshot(config, {
          accountId,
          date: point.day,
          followers: point.total,
          profileKey: profile.key,
          capturedAt: res.observedAt,
          rootOverride,
        });
        queuedDays.push({ date: point.day, followers: point.total, status: out.unchanged ? 'kept' : (out.status || 'pending') });
      }
      followerResults[slug] = { accountId, total: res.total, queued: queuedDays, ...(res.historyError ? { historyError: res.historyError } : {}) };
    }

    const days = Object.values(followerResults).flatMap((x) => x.queued || []);
    const updated = days.filter((d) => d.status === 'active').length;
    const waiting = days.filter((d) => d.status === 'pending').length;
    if (updated > 0 || waiting > 0) {
      const lines = ['📥 浏览器助手采集完成'];
      if (updated) lines.push(`粉丝数：更新了 ${updated} 天，积微「今天」已同步`);
      if (waiting) lines.push(`粉丝数：${waiting} 天和手填的数不同，在「账号」页待审`);
      await sendNote(lines.join('\n'), { brand: profile.brand });
    }

    return { brand: profile.brand, accountBrand, platforms, followers: followerResults };
  } finally {
    // Collecting runs unattended: don't leave a debugging port on the signed-in Chrome it opened. But if the user
    // is signing in right now, leave the browser up: closing it mid-sign-in is what made the login page they just
    // opened disappear and come back as another platform.
    const keepAlive = () => {
      try { return Boolean(db.loginKeepAliveActive?.(profile.key)); } catch { return false; }
    };
    await (drv?.shutdownIfStarted
      ? drv.shutdownIfStarted({ force: false, shouldKeepAlive: keepAlive })
      : drv?.close())?.catch(() => {});
    db.releaseLease?.(profile.key, leaseOwner);
    forget();
  }
}

export async function collectAll({ config = loadConfig(), db = openSidecarDB(), brand = null, ...rest } = {}) {
  const brands = brand ? [brand] : Object.keys(config.profiles);
  const results = {};
  // Every browser at once: two of them pairing with the same 积微 brand would write two counts to one account.
  // The one named exactly like the brand keeps it; otherwise none does (better unrecorded than mixed up).
  let claimed = null;
  if (!brand && !rest.targetBrand) {
    try {
      const accounts = rest.accounts || fetchInchwiseAccounts(config, { rootOverride: rest.rootOverride });
      const target = Object.fromEntries(brands.map((b) => [b, resolveTargetBrand(accounts, resolveBrandProfile(b, config).brand)]));
      claimed = Object.fromEntries(brands.map((b) => {
        const rivals = brands.filter((o) => target[o] && target[o] === target[b]);
        return [b, rivals.length <= 1 || resolveBrandProfile(b, config).brand === target[b]];
      }));
    } catch {}
  }
  for (const b of brands) {
    if (claimed && !claimed[b]) {
      results[b] = { brand: b, skipped: '和另一个浏览器对上了积微里同一个账号分组，这次没有采集，免得写错账号', followers: {} };
      continue;
    }
    try {
      results[b] = await collectBrandTelemetry({ config, db, brand: b, ...rest });
    } catch (err) {
      if (brand) throw err;
      results[b] = { brand: b, error: err.message || String(err), followers: {} };
    }
  }
  return results;
}

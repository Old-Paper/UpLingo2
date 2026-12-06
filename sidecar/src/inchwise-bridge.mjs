import { execFileSync } from 'node:child_process';
import { ALL_PLATFORMS, brandProfileKey, isExecutableFile, resolveDataRoot, resolveInchwiseBin } from './config.mjs';

export function resolveInchwiseRoot(config, rootOverride) {
  return rootOverride || config.inchwiseRoot || resolveDataRoot();
}

export function runInchwiseCLI(config, cliArgs, { rootOverride } = {}) {
  const bin = config.inchwiseBin || resolveInchwiseBin();
  if (!isExecutableFile(bin)) {
    throw new Error(`找不到积微可执行文件：${bin}`);
  }
  const fullArgs = [...cliArgs];
  const effectiveRoot = rootOverride || config.inchwiseRoot;
  if (effectiveRoot && !fullArgs.includes('--root')) {
    fullArgs.push('--root', effectiveRoot);
  }
  const isWin = process.platform === 'win32';
  const execOpts = {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    ...(isWin ? { windowsHide: true } : {}),
  };
  // The sidecar process receives INCHWISE_ROOT so it can resolve its own
  // support files. Passing that environment variable through to the native
  // CLI would turn an ordinary export into an isolated-workspace invocation.
  // The native CLI deliberately rejects an isolated root that is the real
  // user-data directory. Keep an explicit root override when one was asked
  // for, and clear inherited root selectors for normal app data access.
  const childEnv = { ...process.env };
  if (effectiveRoot) {
    childEnv.INCHWISE_ROOT = effectiveRoot;
    delete childEnv.CUTLOOM_ROOT;
  } else {
    delete childEnv.INCHWISE_ROOT;
    delete childEnv.CUTLOOM_ROOT;
  }
  execOpts.env = childEnv;
  if (isWin && /\.(cmd|bat)$/i.test(bin)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return execFileSync(comspec, ['/d', '/s', '/c', bin, ...fullArgs], execOpts);
  }
  const stdout = execFileSync(bin, fullArgs, execOpts);
  return stdout;
}

export function fetchInchwiseAccounts(config, opts = {}) {
  const raw = runInchwiseCLI(config, ['--export', 'accounts'], opts);
  const parsed = JSON.parse(raw);
  return parsed.accounts || [];
}

/// The sidecar's slug for a platform as 积微 spells it, with the same aliases the app accepts (PanelUI
/// displayPlatformName): 「B站」「bilibili」 → bilibili, 「twitter」 → x. null for one the sidecar has no pages for.
export function platformSlug(name) {
  const key = String(name || '').trim().toLowerCase();
  const aliases = {
    bilibili: ['bilibili', 'b站', 'b'],
    youtube: ['youtube', 'yt'],
    douyin: ['douyin', '抖音'],
    xhs: ['xiaohongshu', 'xhs', '小红书'],
    channels: ['shipinhao', 'channels', '视频号', 'wechatchannels', 'wechat_channels'],
    x: ['x', 'twitter'],
    instagram: ['instagram', 'ig'],
    tiktok: ['tiktok'],
  };
  return Object.keys(aliases).find((slug) => aliases[slug].includes(key)) || null;
}

/// Each account's works as 复盘 lists them (`--export account-works`): ids, titles, links and the comment count the
/// platform last reported.
export function fetchInchwiseAccountWorks(config, opts = {}) {
  const raw = runInchwiseCLI(config, ['--export', 'account-works'], opts);
  return JSON.parse(raw).accounts || [];
}

export function matchingAccounts(accounts, brand, platformSlugOrName) {
  const slug = platformSlug(platformSlugOrName);
  return accounts.filter((a) => a.enabled && a.brand === brand && slug && platformSlug(a.platform) === slug);
}

/// The platforms this brand has enabled accounts for in 积微, in the sidecar's order: the only pages logging in,
/// the 登录体检 and collecting open. A platform the brand never added stays closed.
export function accountPlatforms(accounts, brand) {
  return ALL_PLATFORMS.filter((slug) => matchingAccounts(accounts, brand, slug).length > 0);
}

/// Which 积微 brand a browser profile's captures belong to: the one named exactly like it, else the single brand whose
/// name contains it or is contained in it (「莫扬」 ↔ 「莫扬Moyang」), as the 账号 page pairs them. Two such brands, or
/// none: null — better unrecorded than written to the wrong group of accounts.
export function resolveTargetBrand(accounts, profileBrand) {
  const brands = [...new Set(accounts.filter((a) => a.enabled).map((a) => a.brand))];
  if (brands.includes(profileBrand)) return profileBrand;
  const fold = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
  const target = fold(profileBrand);
  if (!target) return null;
  const near = brands.filter((b) => fold(b) && (fold(b).includes(target) || target.includes(fold(b))));
  return near.length === 1 ? near[0] : null;
}

/// The one enabled account of this brand on this platform. Two of them (积微 allows it) and nothing here says which
/// one the browser was signed in to, so null: better unrecorded than put on the wrong account.
export function matchAccountId(accounts, brand, platformSlugOrName) {
  const hits = matchingAccounts(accounts, brand, platformSlugOrName);
  return hits.length === 1 ? hits[0].id : null;
}

/// Strictly submits via `--source agent:maitian-chrome` so Inchwise holds the snapshot in `pending` review.
export function submitPendingFollowerSnapshot(config, {
  accountId,
  date,
  followers,
  source = 'agent:maitian-chrome',
  capturedAt = null,
  rootOverride,
} = {}) {
  if (!accountId) throw new Error('submitPendingFollowerSnapshot 缺少 accountId');
  const safeSource = String(source || '').startsWith('agent:') ? source : `agent:${source || 'maitian-chrome'}`;
  const stdout = runInchwiseCLI(
    config,
    [
      'account', 'snapshot', 'add',
      '--account', accountId,
      '--date', date,
      '--followers', String(Math.round(followers)),
      '--source', safeSource,
      ...(capturedAt ? ['--captured-at', capturedAt] : []),
    ],
    { rootOverride }
  );
  return JSON.parse(stdout);
}

/// A follower count read from the platform's own creator back-end in the brand's signed-in browser
/// (`--source browser:<profile>`): 积微 takes it at once — except over a day you typed in (that one waits in 待审), or
/// over a past day that already has a count. `unchanged` says the day was left as it was.
export function submitFollowerSnapshot(config, { accountId, date, followers, profileKey, capturedAt = null, rootOverride } = {}) {
  if (!accountId) throw new Error('submitFollowerSnapshot 缺少 accountId');
  const rawKey = String(profileKey || '').trim();
  const key = /^[a-z0-9-]{1,40}$/.test(rawKey) && /[a-z0-9]/.test(rawKey)
    ? rawKey
    : brandProfileKey(rawKey || 'chrome');
  const stdout = runInchwiseCLI(config, [
    'account', 'snapshot', 'add',
    '--account', accountId,
    '--date', date,
    '--followers', String(Math.round(followers)),
    '--source', `browser:${key}`,
    ...(capturedAt ? ['--captured-at', capturedAt] : []),
  ], { rootOverride });
  return JSON.parse(stdout);
}

export function fetchWidgetSummary(config, opts = {}) {
  const stdout = runInchwiseCLI(config, ['--export', 'widget-summary'], opts);
  return JSON.parse(stdout);
}

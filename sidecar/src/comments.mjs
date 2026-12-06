import fs from 'node:fs';
import { onAbort } from './abort.mjs';
import path from 'node:path';
import { SLUG_TO_CN, loadConfig, resolveBrandProfile } from './config.mjs';
import { bilibiliPage, douyinPage, xhsPage, xhsTokensPage, youtubePage } from './comment-pages.mjs';
import {
  accountPlatforms,
  fetchInchwiseAccounts,
  fetchInchwiseAccountWorks,
  matchAccountId,
  resolveInchwiseRoot,
  resolveTargetBrand,
} from './inchwise-bridge.mjs';
import { openSidecarDB } from './db.mjs';
import { ChromeDriver } from './driver.mjs';
import { loginWindowActive } from './login-window.mjs';

/// The platforms whose comments the signed-in pages can read. 视频号, X and Instagram aren't read yet.
export const COMMENT_PLATFORMS = ['bilibili', 'douyin', 'xhs', 'youtube'];

export const DEFAULT_LIMITS = { maxPages: 25, maxReplyPages: 10, pause: 700, xhsRounds: 40, xhsPause: 1600, budgetMs: 150000 };

/// How long the Chrome lease is taken for; each finished work renews it, so a long pull keeps it and a stuck one lets go.
const LEASE_MS = 20 * 60000;

const call = (fn, arg) => `(${fn.toString()})(${JSON.stringify(arg)})`;

/// B站 sends a few characters as HTML entities (「O&#39;Eat」).
export function decodeEntities(text) {
  return String(text || '').replace(/&(#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()];
    if (named) return named;
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/// YouTube's 「3天前」 / 「2 weeks ago」 as a date that far back from `now`: roughly right, and marked as such.
export function approximateTime(text, now = new Date()) {
  const t = String(text || '').replace(/[（(].*?[)）]/g, '').trim().toLowerCase();
  if (!t) return null;
  if (/刚刚|just now/.test(t)) return now.toISOString();
  const m = t.match(/(\d+)\s*(秒|分钟|小时|天|周|个月|月|年|second|minute|hour|day|week|month|year)/);
  if (!m) return null;
  const unit = { 秒: 1, second: 1, 分钟: 60, minute: 60, 小时: 3600, hour: 3600, 天: 86400, day: 86400, 周: 604800, week: 604800,
    个月: 2592000, 月: 2592000, month: 2592000, 年: 31536000, year: 31536000 }[m[2]];
  return new Date(now.getTime() - Number(m[1]) * unit * 1000).toISOString();
}

function tidy(comment, slug, now) {
  const c = { ...comment, text: slug === 'bilibili' ? decodeEntities(comment.text) : comment.text };
  if (!c.time && c.timeText) {
    c.time = approximateTime(c.timeText, now);
    c.timeApproximate = c.time != null;
  }
  if (Array.isArray(c.replies)) c.replies = c.replies.map((r) => tidy(r, slug, now));
  else delete c.replies;
  return c;
}

/// A file name for an id: only letters, digits and `_.-`, and never `.` or `..` (which would leave the folder).
/// WorkComments.safeName in the app does the same.
export const safeName = (s) => {
  const name = String(s || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120) || '_';
  return /^\.+$/.test(name) ? name.replace(/\./g, '_') : name;
};

/// An error to show and log: the reason, without what the page sent back (a JSON error quotes the body, and a
/// body can hold commenters' names).
export function briefError(e) {
  const text = String((e && e.message) || e || '').replace(/(["'“「])[^]*?(["'”」]|$)/g, '…').replace(/\s+/g, ' ').trim();
  return (text || '没读到').slice(0, 60);
}

/// Where one work's comments live: inside 积微's own folder, readable by this macOS user only. Commenters' names
/// stay here — nothing sends them to the widget or 飞书.
export function commentFilePath(root, accountId, workId) {
  const base = path.resolve(root, 'comments');
  const file = path.join(base, safeName(accountId), `${safeName(workId)}.json`);
  if (path.dirname(path.dirname(file)) !== base) throw new Error('评论文件的位置不在 comments 文件夹里');
  return file;
}

function readCommentFile(root, accountId, workId) {
  try { return JSON.parse(fs.readFileSync(commentFilePath(root, accountId, workId), 'utf8')); } catch { return null; }
}

export function writeCommentFile(root, record) {
  const file = commentFilePath(root, record.accountId, record.workId);
  for (const dir of [path.join(root, 'comments'), path.dirname(file)]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  return file;
}

/// Reads each listed work's comments through the platform's signed-in page, one work after another.
export const commentReaders = {
  // Each reader hands every work to `onRead` as soon as it's read, so a pull that is stopped keeps what it got.
  async bilibili(drv, works, limits, onRead) {
    return drv.withTab('https://www.bilibili.com/', async (tab) => {
      const out = {};
      for (const w of works) {
        out[w.id] = await drv.evaluate(tab, call(bilibiliPage, { id: w.id, ...limits })).catch((e) => ({ error: briefError(e) }));
        await onRead?.(w, out[w.id]);
      }
      return out;
    }, { wait: 4000 });
  },
  async douyin(drv, works, limits, onRead) {
    return drv.withTab('https://creator.douyin.com/creator-micro/interactive/comment', async (tab) => {
      const out = {};
      for (const w of works) {
        out[w.id] = await drv.evaluate(tab, call(douyinPage, { id: w.id, ...limits })).catch((e) => ({ error: briefError(e) }));
        await onRead?.(w, out[w.id]);
      }
      return out;
    }, { wait: 7000 });
  },
  async youtube(drv, works, limits, onRead) {
    const out = {};
    for (const w of works) {
      out[w.id] = await drv.withTab(`https://www.youtube.com/watch?v=${encodeURIComponent(w.id)}`,
        (tab) => drv.evaluate(tab, call(youtubePage, limits)), { wait: 6000 }).catch((e) => ({ error: briefError(e) }));
      await onRead?.(w, out[w.id]);
    }
    return out;
  },
  async xhs(drv, works, limits, onRead) {
    const found = await drv.withTab('https://creator.xiaohongshu.com/new/note-manager',
      (tab) => drv.evaluate(tab, call(xhsTokensPage, { ids: works.map((w) => w.id), maxPages: 30, pause: limits.pause })), { wait: 6000 })
      .catch((e) => ({ error: briefError(e), tokens: {} }));
    const out = {};
    for (const w of works) {
      const t = found.tokens && found.tokens[w.id];
      if (!t) {
        out[w.id] = { error: found.error ? `笔记列表没读到（${found.error}）` : '创作中心的笔记列表里没有这条' };
        await onRead?.(w, out[w.id]);
        continue;
      }
      const url = `https://www.xiaohongshu.com/explore/${encodeURIComponent(w.id)}?xsec_token=${encodeURIComponent(t.token)}&xsec_source=${encodeURIComponent(t.source)}`;
      out[w.id] = await drv.withTab(url, (tab) => drv.evaluate(tab, call(xhsPage, { id: w.id, maxRounds: limits.xhsRounds, pause: limits.xhsPause })),
        { wait: 6000 }).catch((e) => ({ error: briefError(e) }));
      await onRead?.(w, out[w.id]);
    }
    return out;
  },
};

const countAll = (comments) => comments.reduce((n, c) => n + 1 + (c.replies || []).length, 0);

/// Pulls the comments of a brand's works on the platforms it has accounts for in 积微, and writes one file per work.
/// `work` narrows it to one 「platform:workId」 (as 复盘 names a work, e.g. 「B站:BV1…」 or 「bilibili:BV1…」).
export async function collectComments({
  config = loadConfig(),
  db = openSidecarDB(),
  brand,
  targetBrand = null,
  work = null,
  only = null,
  rootOverride,
  drvFactory,
  readers = commentReaders,
  accounts: givenAccounts = null,
  works: givenWorks = null,
  limits = DEFAULT_LIMITS,
  now = new Date(),
  loginWindowCheck = loginWindowActive,
} = {}) {
  const profile = resolveBrandProfile(brand, config);
  const accounts = givenAccounts || fetchInchwiseAccounts(config, { rootOverride });
  const accountBrand = targetBrand || resolveTargetBrand(accounts, profile.brand) || profile.brand;
  let workSlug = null;
  let workId = null;
  if (work != null) {
    // 「B站:BV1…」 or 「bilibili:BV1…」; anything else is refused before Chrome opens, not read as 「every work」.
    const [workPlatform, ...rest] = String(work).split(':');
    workId = rest.join(':').trim();
    workSlug = Object.keys(SLUG_TO_CN).find((s) => s === workPlatform || SLUG_TO_CN[s] === workPlatform) || null;
    if (!workSlug || !COMMENT_PLATFORMS.includes(workSlug) || !workId) throw new Error(`没认出要拉哪条作品的评论：${String(work).slice(0, 60)}`);
  }
  const platforms = accountPlatforms(accounts, accountBrand)
    .filter((id) => COMMENT_PLATFORMS.includes(id) && (!only || only.includes(id)) && (!workSlug || id === workSlug));
  const result = { brand: profile.brand, accountBrand, platforms: {} };
  if (!platforms.length) return { ...result, noAccounts: true };
  // A sign-in window is open: its Chrome is the user's, not ours to open tabs in or close afterwards.
  if (await loginWindowCheck(db, profile)) {
    return { ...result, skipped: 'login_window', note: '「' + profile.brand + '」正在登录，这次没有拉评论，免得把登录页顶掉' };
  }

  const root = resolveInchwiseRoot(config, rootOverride);
  const allWorks = givenWorks || fetchInchwiseAccountWorks(config, { rootOverride });
  const leaseOwner = `comments:${process.pid}:${Date.now()}`;
  if (db.acquireLease && !db.acquireLease(profile.key, leaseOwner, LEASE_MS)) {
    throw new Error(`品牌「${profile.brand}」的专用 Chrome 正被另一个任务使用，这次没有拉评论`);
  }
  const forget = onAbort(() => db.releaseLease?.(profile.key, leaseOwner));
  let drv = null;
  try {
    drv = (drvFactory || ((p) => new ChromeDriver(config, p)))({ ...profile, chromeBin: config.chromeBin });
    await drv.ensure();
    for (const slug of platforms) {
      const accountId = matchAccountId(accounts, accountBrand, slug);
      const summary = { accountId, works: 0, comments: 0, files: 0, truncated: 0, errors: [] };
      result.platforms[slug] = summary;
      if (!accountId) { summary.errors.push('积微里同平台有多个账号，分不清是哪个'); continue; }
      // A count of 0 from the platform: nothing to read, unless the work is under a week old (that 0 may be from
      // before anyone commented). An unknown count (YouTube's list has none): read it.
      const recent = (w) => w.publishedAt && now.getTime() - Date.parse(w.publishedAt) < 7 * 86400e3;
      const works = (allWorks.find((a) => a.accountId === accountId)?.works || [])
        .filter((w) => (workId ? w.id === workId : w.comments !== 0 || recent(w)));
      summary.works = works.length;
      if (!works.length) continue;
      const done = new Set();
      const save = (w, got) => {
        if (done.has(w.id)) return;
        done.add(w.id);
        // Still ours? A run that outlives its lease stops rather than share Chrome with whoever took it.
        if (db.acquireLease && !db.acquireLease(profile.key, leaseOwner, LEASE_MS)) {
          throw new Error(`品牌「${profile.brand}」的专用 Chrome 被另一个任务接手了，评论拉到一半停下`);
        }
        const label = String(w.title || w.id).slice(0, 40);
        // A page's own error text can quote its response (and commenters' names in it): only the gist goes out.
        if (!got || got.error) { summary.errors.push(`${label}：${got && got.error ? briefError(got.error) : '没读到'}`.slice(0, 120)); return; }
        const comments = (got.comments || []).map((c) => tidy(c, slug, now));
        const before = readCommentFile(root, accountId, w.id);
        const had = countAll((before && before.comments) || []);
        // Nothing came back but the platform didn't say there's nothing, or a read that broke off found less than
        // last time: keep the fuller file from before.
        if (had && ((!comments.length && !got.closed && got.total !== 0) || (got.truncated && countAll(comments) < had))) {
          summary.errors.push(`${label}：${comments.length ? '这次只读到一部分' : '这次一条也没读到'}，留着上次拉到的`);
          return;
        }
        try {
          writeCommentFile(root, {
            schemaVersion: 'inchwise-comments.v1',
            platform: SLUG_TO_CN[slug],
            accountId,
            workId: w.id,
            title: w.title || '',
            fetchedAt: now.toISOString(),
            total: got.total ?? null,
            truncated: !!got.truncated,
            closed: !!got.closed,
            comments,
          });
        } catch (e) {
          summary.errors.push(`${label}：评论文件没写进去（${briefError(e)}）`.slice(0, 120));
          return;
        }
        summary.files += 1;
        summary.comments += countAll(comments);
        if (got.truncated) summary.truncated += 1;
      };
      let read = {};
      try {
        read = await readers[slug](drv, works, limits, save) || {};
      } catch (e) {
        if (/接手了/.test(e.message)) throw e;
        read = Object.fromEntries(works.map((w) => [w.id, { error: briefError(e) }]));
      }
      for (const w of works) save(w, read[w.id]);
    }
    // Failed: nothing written on any platform, and something went wrong (a platform with nothing to read doesn't count).
    const all = Object.values(result.platforms);
    result.failed = all.every((p) => p.files === 0) && all.some((p) => p.errors.length > 0);
    return result;
  } finally {
    // Same rule as collecting: never close the browser under a live sign-in window.
    const keepAlive = () => {
      try { return Boolean(db.loginKeepAliveActive?.(profile.key)); } catch { return false; }
    };
    if (drv) {
      await (drv.shutdownIfStarted
        ? drv.shutdownIfStarted({ force: false, shouldKeepAlive: keepAlive })
        : drv.close()).catch(() => {});
    }
    db.releaseLease?.(profile.key, leaseOwner);
    forget();
  }
}

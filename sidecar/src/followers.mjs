import { ALL_PLATFORMS, SLUG_TO_CN } from './config.mjs';
import { sleepJitter } from './driver.mjs';
import {
  douyinFansPage,
  youtubeFindChannelInfo,
  youtubeNavigateAnalyticsStep,
  youtubeReplayJoinRequest,
  youtubeTotals,
} from './follower-pages.mjs';
import { parseMetricNumber } from './metrics.mjs';
import { getPlatformRules, sessionCookieHits } from './platform-rules.mjs';

const dayOf = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
export const localTodayDay = () => dayOf(Date.now());
const call = (fn, arg = {}) => `(${fn.toString()})(${JSON.stringify(arg)})`;
const get = (u) => `fetch(${JSON.stringify(u)},{credentials:'include'}).then(r=>r.json())`;
const shadowTextExpr = (shadowHost = 'wujie-app') =>
  `(()=>{const R=document.querySelector(${JSON.stringify(shadowHost)})&&document.querySelector(${JSON.stringify(shadowHost)}).shadowRoot;if(!R)return '';const w=document.createTreeWalker(R,NodeFilter.SHOW_TEXT);let s=[],x;while(x=w.nextNode()){const p=x.parentElement;if(p&&/STYLE|SCRIPT/.test(p.tagName))continue;const v=x.textContent.trim().replace(/\\s+/g,' ');if(v)s.push(v)}return s.join(' | ')})()`;
const ruleFor = (slug) => getPlatformRules().platforms?.[slug]?.follower || {};
const pauseFn = (drv) => (ms) => (drv?.sleep ? drv.sleep(ms) : sleepJitter(ms, 0.25));

export const followerCollectors = {
  async bilibili(drv) {
    const f = ruleFor('bilibili');
    const statApi = f.statApi || '/x/web/index/stat';
    const graphApi = f.graphApi || '/x/web/data/v2/overview/stat/graph?period=2&s_locale=zh_CN&type=fan';
    const r = await drv.withTab(f.url || 'https://member.bilibili.com/platform/home', (t) => (
      drv.evaluate(t, `Promise.all([${get(statApi)},${get(graphApi)}]).then(([a,b])=>({total:a.data&&a.data.total_fans,inc:a.data&&a.data.incr_fans,tend:(b.data&&b.data.tendency)||[]}))`)
    ));
    return r && r.total != null ? {
      total: r.total,
      todayNet: r.inc || 0,
      history: (r.tend || []).map((x) => ({ day: dayOf(x.date_key * 1000), net: x.total_inc })),
    } : null;
  },

  async douyin(drv) {
    const f = ruleFor('douyin');
    const sleep = pauseFn(drv);
    const userApi = f.userApi || '/web/api/media/user/info/';
    const r = await drv.withTab(f.url || 'https://creator.douyin.com/creator-micro/home', async (t) => {
      await sleep(3000);
      const total = await drv.evaluate(t, `${get(userApi)}.then(x=>x.user&&x.user.follower_count)`);
      const observedAt = new Date().toISOString();
      // The last 30 days' totals; without them today's count still counts.
      const past = total != null ? await drv.evaluate(t, call(douyinFansPage)).catch((e) => ({ error: String(e.message || e).slice(0, 80) })) : null;
      return { total, past, observedAt };
    });
    if (!r || r.total == null) return null;
    return { total: r.total, observedAt: r.observedAt, history: (r.past && r.past.days) || [], ...(r.past && r.past.error ? { historyError: r.past.error } : {}) };
  },

  async xhs(drv) {
    const f = ruleFor('xhs');
    const sleep = pauseFn(drv);
    const apiPath = f.apiPath || '/api/galaxy/creator/data/fans/overall_new';
    const r = await drv.withTab(f.url || 'https://creator.xiaohongshu.com/statistics/fans-data', async (t) => {
      await sleep(3000);
      // Signed out, the creator console answers 401 and `data` is absent: read the payload defensively so the failure
      // says "not signed in" instead of a TypeError from inside the page.
      return drv.evaluate(t, `fetch(${JSON.stringify(apiPath)},{credentials:'include'})
        .then(r=>r.json().catch(()=>({__badJson:true})))
        .then(x=>{
          if (x && (x.__badJson || x.success === false)) return { error: String(x.msg || x.message || '接口返回失败') };
          const d = x && x.data && x.data.thirty;
          if (!d) return { error: '没有读到粉丝数据（多半是没有登录）' };
          const m = (a) => Object.fromEntries((a || []).map(i => [i.date, i.count]));
          const g = m(d.rise_fans_list), l = m(d.leave_fans_list);
          return { total: d.fans_count, list: (d.fans_list || []).map(i => ({ date: i.date, total: i.count, gain: g[i.date], loss: l[i.date] })) };
        })`);
    });
    if (!r || r.error) {
      const reason = r?.error || '没有读到粉丝数据';
      if (/登录|login|401|未登录/i.test(reason)) throw new Error(`小红书没有登录，先在「账号」页点登录打开小红书登录页`);
      throw new Error(`小红书采集失败：${reason}`);
    }
    return r.total != null ? {
      total: r.total,
      history: (r.list || []).map((x) => ({ day: dayOf(x.date), total: x.total })),
    } : null;
  },

  async channels(drv) {
    const f = ruleFor('channels');
    const sleep = pauseFn(drv);
    const shadowExpr = shadowTextExpr(f.shadowHost || 'wujie-app');
    const totalRe = new RegExp(f.totalRegex || '关注者总数 \\| ([\\d,.万]+)');
    const historyRe = new RegExp(f.historyRegex || '(\\d{4})\\/(\\d{1,2})\\/(\\d{1,2}) \\| (-?[\\d,]+) \\| ([\\d,]+) \\| ([\\d,]+) \\| ([\\d,]+)', 'g');
    const text = await drv.withTab(f.url || 'https://channels.weixin.qq.com/platform/statistic/follower', async (t) => {
      for (let i = 0; i < 8; i++) {
        await sleep(2000);
        const s = await drv.evaluate(t, shadowExpr).catch(() => '');
        if (/关注者总数 \| \d/.test(s) && /\d{4}\/\d+\/\d+ \|/.test(s)) return s;
      }
      return drv.evaluate(t, shadowExpr);
    }, { wait: 9000 });
    const total = parseMetricNumber(((text || '').match(totalRe) || [])[1]);
    if (total == null) return null;
    const history = [...String(text || '').matchAll(historyRe)]
      .map((m) => ({
        day: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`,
        total: parseMetricNumber(m[7]),
      }));
    return { total, history };
  },

  async youtube(drv) {
    const f = ruleFor('youtube');
    const sleep = pauseFn(drv);
    const subsRe = new RegExp(f.subscribersRegex || '(?:当前订阅人数|Current subscribers)\\s*\\n?\\s*([\\d,.]+\\s*[万KM]?)');
    const joinUrlRe = new RegExp(f.joinUrlRegex || '\\/youtubei\\/v1\\/yta_web\\/join');
    const channelLinkSelector = f.channelLinkSelector || 'a[href^="/channel/"]';
    const r = await drv.withTab(f.url || 'https://studio.youtube.com/', async (t) => {
      let text = '';
      for (let i = 0; i < 8 && !text; i++) {
        await sleep(2500);
        const s = await drv.evaluate(t, `document.body.innerText`).catch(() => '');
        if (/当前订阅人数|Current subscribers/.test(s)) text = s;
      }
      // When the count was read, not when the history after it finished (that can be past midnight).
      const observedAt = new Date().toISOString();
      const readViaCdp = async () => {
        if (typeof drv.captureNetworkRequests !== 'function') {
          return drv.evaluate(t, 'youtube-history-cdp').catch((e) => ({ error: String(e.message || e).slice(0, 80) }));
        }
        const info = await drv.evaluate(t, call(youtubeFindChannelInfo, { channelLinkSelector }))
          .catch((e) => ({ error: String(e.message || e).slice(0, 80) }));
        if (!info || info.error || !info.channel) return info || { error: '没找到「数据分析」入口' };

        const captured = await drv.captureNetworkRequests(t, {
          urlPattern: joinUrlRe,
          timeoutMs: 22000,
          triggerFn: async (hasMatch) => {
            for (let attempt = 0; attempt < 4 && !hasMatch(); attempt++) {
              await drv.evaluate(t, call(youtubeNavigateAnalyticsStep, { step: attempt, channelLinkSelector })).catch(() => {});
              for (let i = 0; i < 10 && !hasMatch(); i++) {
                await sleep(500);
              }
            }
          },
        }).catch((e) => ({ error: String(e.message || e).slice(0, 80) }));

        if (captured?.error) return { error: captured.error };
        const req = captured?.requests?.[0];
        if (!req || !req.postData) return { error: '数据分析没有加载出来' };

        return drv.evaluate(t, call(youtubeReplayJoinRequest, {
          url: req.url,
          headers: req.headers,
          postBody: req.postData,
          channel: info.channel,
          days: 90,
        })).catch((e) => ({ error: String(e.message || e).slice(0, 80) }));
      };

      let past = text ? await readViaCdp() : null;
      // Studio sometimes reloads the tab under the read: once more on the page it settled on.
      if (past && /navigated|closed/.test(past.error || '')) { await sleep(4000); past = await readViaCdp(); }
      return { text, past, observedAt };
    }, { wait: 9000 });
    const total = parseMetricNumber(((r && r.text) || '').match(subsRe)?.[1]);
    if (total == null) return null;
    const past = r.past && !r.past.error && Array.isArray(r.past.days) ? youtubeTotals(r.past) : [];
    return { total, observedAt: r.observedAt, history: past, ...(r.past && r.past.error ? { historyError: r.past.error } : {}) };
  },

  async x(drv, profile) {
    const f = ruleFor('x');
    const sleep = pauseFn(drv);
    const sel = f.linkSelector || 'a[href$="/verified_followers"],a[href$="/followers"]';
    // The handle comes from the config when it's set, else from the signed-in session: the app never asked for it, so
    // requiring it here made X return nothing on every install.
    let handle = String(profile?.xHandle || '').replace(/^@/, '').trim();
    if (!handle) {
      const fromSession = await drv.withTab(f.homeUrl || 'https://x.com/home', async (t) => {
        for (let i = 0; i < 5; i++) {
          await sleep(2000);
          const found = await drv.evaluate(t, `(() => {
            const a = document.querySelector(${JSON.stringify(f.profileLinkSelector || 'a[data-testid="AppTabBar_Profile_Link"]')});
            const href = a ? String(a.getAttribute('href') || '') : '';
            const m = href.match(/^\\/@?([A-Za-z0-9_]{1,15})(?:$|[\\/?#])/);
            return m ? m[1] : '';
          })()`).catch(() => '');
          if (found) return found;
        }
        return '';
      }, { wait: 6000 }).catch(() => '');
      handle = String(fromSession || '');
    }
    if (!handle) return null;
    const url = (f.urlTemplate || 'https://x.com/{handle}').replace('{handle}', handle);
    const s = await drv.withTab(url, async (t) => {
      for (let i = 0; i < 6; i++) {
        await sleep(2000);
        const v = await drv.evaluate(t, `(document.querySelector(${JSON.stringify(sel)})||{}).innerText||''`).catch(() => '');
        if (v) return v;
      }
      return '';
    }, { wait: 9000 });
    const total = parseMetricNumber(String(s || '').replace(/\n/g, ' '));
    return total != null ? { total, handle, history: [] } : null;
  },

  async instagram(drv) {
    const f = ruleFor('instagram');
    const sleep = pauseFn(drv);
    const avatarRe = new RegExp(f.avatarRegex || '的头像|profile picture', 'i');
    const followersRe = new RegExp(f.followersRegex || '([\\d,.]+\\s*[万KM]?)\\s*(?:粉丝|位粉丝|followers)', 'i');
    const n = await drv.withTab(f.url || 'https://www.instagram.com/', async (t) => {
      let u = null;
      for (let i = 0; i < 8 && !u; i++) {
        await sleep(2000);
        u = await drv.evaluate(t, `(()=>{const i=[...document.querySelectorAll('a[href] img[alt]')].find(i=>${avatarRe.toString()}.test(i.alt)&&i.getBoundingClientRect().x<150);return i?i.closest('a').getAttribute('href'):null})()`).catch(() => null);
      }
      if (!u) return null;
      await drv.evaluate(t, `(location.href=${JSON.stringify(u)},1)`);
      for (let i = 0; i < 8; i++) {
        await sleep(2500);
        const v = await drv.evaluate(t, `(document.body.innerText.match(${followersRe.toString()})||[])[1]||''`).catch(() => '');
        if (v) return v;
      }
      return null;
    }, { wait: 6000 });
    const total = parseMetricNumber(n);
    return total != null ? { total, history: [] } : null;
  },

  async tiktok(drv) {
    const f = ruleFor('tiktok');
    const sleep = pauseFn(drv);
    const countSel = f.countSelector || '[data-e2e="followers-count"], [data-e2e="user-followers"]';
    const profileSel = f.profileSelector || 'a[href^="/@"], [data-e2e="nav-profile"] a[href^="/@"]';
    const primaryRe = new RegExp(f.primaryRegex || '(?:Total followers|Followers|总粉丝|粉丝数)\\s*[\\n:：]?\\s*([\\d,.]+\\s*[万KM]?)', 'i');
    const secondaryRe = new RegExp(f.secondaryRegex || '([\\d,.]+\\s*[万KM]?)\\s*(?:Followers|粉丝)', 'i');
    const rehydrationId = f.rehydrationId || '__UNIVERSAL_DATA_FOR_REHYDRATION__';
    const r = await drv.withTab(f.url || 'https://www.tiktok.com/tiktokstudio', async (t) => {
      let studioData = null;
      for (let i = 0; i < 8; i++) {
        await sleep(2000);
        const res = await drv.evaluate(t, `(() => {
          const href = String(location.href || '');
          if (/\\/(login|passport|signin)/i.test(href)) return { loggedOut: true };
          const el = document.querySelector(${JSON.stringify(countSel)});
          const domCount = el ? (el.innerText || el.textContent || '').trim() : '';
          const bodyText = (document.body && document.body.innerText) || '';
          const navProfile = document.querySelector(${JSON.stringify(profileSel)});
          const profileHref = navProfile ? (navProfile.getAttribute('href') || '') : '';
          return { loggedOut: false, domCount, bodyText, profileHref };
        })()`).catch(() => null);
        if (!res) continue;
        if (res.loggedOut) return { loggedOut: true };
        if (res.domCount || /(?:Total followers|Followers|总粉丝|粉丝数|粉丝)/i.test(res.bodyText || '')) {
          studioData = res;
          break;
        }
      }
      const observedAt = new Date().toISOString();
      let total = null;
      if (studioData?.domCount) {
        total = parseMetricNumber(studioData.domCount);
      }
      if (total == null && studioData?.bodyText) {
        const m = studioData.bodyText.match(primaryRe) || studioData.bodyText.match(secondaryRe);
        if (m) total = parseMetricNumber(m[1]);
      }
      if (total == null) {
        const profileHref = studioData?.profileHref || await drv.evaluate(t, `(() => {
          const a = document.querySelector('a[href^="/@"]');
          return a ? a.getAttribute('href') : '';
        })()`).catch(() => '');
        if (profileHref && /^\/@[^/?#]+/.test(profileHref)) {
          const handlePath = profileHref.match(/^\/@[^/?#]+/)[0];
          await drv.evaluate(t, `(location.href=${JSON.stringify(`https://www.tiktok.com${handlePath}`)},1)`).catch(() => {});
          for (let j = 0; j < 6; j++) {
            await sleep(2000);
            const fallback = await drv.evaluate(t, `(() => {
              const s = document.getElementById(${JSON.stringify(rehydrationId)});
              if (s && s.textContent) {
                try {
                  const json = JSON.parse(s.textContent);
                  const cnt = json?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.stats?.followerCount;
                  if (cnt != null) return { exact: cnt };
                } catch {}
              }
              const el = document.querySelector('[data-e2e="followers-count"]');
              return el ? { text: (el.innerText || el.textContent || '').trim() } : null;
            })()`).catch(() => null);
            if (fallback?.exact != null) {
              total = parseMetricNumber(fallback.exact);
              break;
            }
            if (fallback?.text) {
              total = parseMetricNumber(fallback.text);
              if (total != null) break;
            }
          }
        }
      }
      return { total, observedAt };
    }, { wait: 6000 });
    if (!r || r.loggedOut || r.total == null) return null;
    return { total: r.total, observedAt: r.observedAt, history: [] };
  },
};

export function resolveFollowerSeries(rawResult, todayDay = localTodayDay()) {
  if (!rawResult || rawResult.total == null) return [];
  const entries = [{ day: todayDay, total: Math.round(rawResult.total) }];
  const hist = (rawResult.history || [])
    .filter((h) => h.day && h.day < todayDay)
    .sort((a, b) => (a.day < b.day ? 1 : -1));

  if (hist.length && hist[0].total == null) {
    // Walking back by each day's change is right only across consecutive days: stop at the first missing one.
    const dayBefore = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - 86400e3).toISOString().slice(0, 10);
    let running = Math.round(rawResult.total) - Number(rawResult.todayNet || 0);
    let expected = dayBefore(todayDay);
    for (const h of hist) {
      if (h.day !== expected) break;
      h.total = running;
      running -= Number(h.net || 0);
      expected = dayBefore(h.day);
    }
  }
  for (const h of hist) {
    if (h.total != null && Number.isFinite(h.total)) {
      entries.push({ day: h.day, total: Math.max(0, Math.round(h.total)) });
    }
  }
  return entries;
}

export async function scrapeFollowersForProfile(drv, profile, { only = null, skip = [] } = {}) {
  const out = {};
  const targets = ALL_PLATFORMS.filter((slug) => followerCollectors[slug]
    && !(only && !only.includes(slug)) && !skip.includes(slug));

  // A signed-out platform is settled by one cheap cookie read; only a platform that is (or may be) signed in pays for
  // a scrape. Without this, every signed-out platform still loaded its creator console for 10-25s to learn nothing.
  const signedOut = new Map();
  if (typeof drv.checkPlatformLogin === 'function' && targets.length > 1) {
    const cookies = typeof drv.readAllCookies === 'function' ? await drv.readAllCookies().catch(() => null) : null;
    for (const slug of targets) {
      if (cookies) {
        // Proving a login costs nothing from the jar; absence of a cookie proves nothing, so fall through to the page.
        if (sessionCookieHits(slug, cookies).length) continue;
      }
      const state = await drv.checkPlatformLogin(slug).catch(() => null);
      if (state && state.ok === false && !state.skipped) {
        signedOut.set(slug, `${SLUG_TO_CN[slug] || slug} 没有登录，先在「账号」页点登录打开${SLUG_TO_CN[slug] || slug}登录页`);
      }
    }
  }

  for (const slug of targets) {
    const fn = followerCollectors[slug];
    const known = signedOut.get(slug);
    if (known) {
      out[slug] = { error: known, notLoggedIn: true };
      continue;
    }
    try {
      const r = await fn(drv, profile);
      // When the count was read (a reader that reads history after it says so itself), and that moment's local day.
      const observedAt = (r && r.observedAt) || new Date().toISOString();
      if (r) {
        out[slug] = { ...r, series: resolveFollowerSeries(r, dayOf(observedAt)), observedAt };
      } else {
        // Nothing came back: say whether it was the login or the page, instead of a bare null nobody can act on.
        out[slug] = { error: await explainEmptyRead(drv, slug), notLoggedIn: true };
      }
    } catch (e) {
      out[slug] = { error: e.message };
    }
  }
  return out;
}

/// Why a collector came back empty, in words the 账号 page can show. A cheap cookie read first (no page load), so the
/// common case — signed out — costs one round trip rather than another scrape.
async function explainEmptyRead(drv, slug) {
  const name = SLUG_TO_CN[slug] || slug;
  if (typeof drv.checkPlatformLogin !== 'function') return `${name} 没有读到粉丝数`;
  let state = null;
  try {
    state = await drv.checkPlatformLogin(slug);
  } catch {
    state = null;
  }
  if (state && state.ok === false && !state.skipped) {
    return `${name} 没有登录，先在「账号」页点登录打开${name}登录页`;
  }
  if (state && state.skipped) return `${name} 没有读到粉丝数（${state.reason}）`;
  return `${name} 已登录但没读到粉丝数，页面结构可能变了`;
}

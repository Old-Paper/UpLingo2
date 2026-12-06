// Follower history read inside a platform's own signed-in page (sent as source, like comment-pages.mjs: each
// function may use only its argument and the page's globals). Read only; one or two requests each.

/// 抖音 创作者中心: the daily follower total for the last 30 days (the most the data center hands out).
export async function douyinFansPage() {
  const r = await fetch('/janus/douyin/creator/data/overview/dashboard/fans?recent_days=30', { credentials: 'include' })
    .then((x) => (x.ok === false ? { status_code: -1, status_msg: `HTTP ${x.status}` } : x.json()));
  if (r.status_code !== 0) return { error: r.status_msg || `status ${r.status_code}` };
  const total = (r.metrics || []).find((m) => m.english_metric_name === 'total_fans_cnt');
  if (!total) return { error: '粉丝数据里没有总粉丝量' };
  const days = (total.trends || [])
    // A day without a value is missing, not 0 (Number(null) is 0).
    .filter((t) => /^\d{8}$/.test(String(t.date_time)) && t.value != null && t.value !== '' && Number.isFinite(Number(t.value)))
    .map((t) => {
      const d = String(t.date_time);
      return { day: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, total: Number(t.value) };
    });
  return { days };
}

/// YouTube Studio (CDP zero-injection): locate the channel analytics link and extract the channel ID
/// without mutating browser fetch or XHR globals.
export function youtubeFindChannelInfo({ channelLinkSelector = 'a[href^="/channel/"]' } = {}) {
  const link = [...document.querySelectorAll(channelLinkSelector)]
    .find((a) => /\/channel\/[^/]+\/analytics/.test(a.getAttribute('href') || ''));
  if (!link) return { error: '没找到「数据分析」入口' };
  const channel = (String(link.getAttribute('href') || '').match(/\/channel\/([^/]+)/) || [])[1] || '';
  if (!channel) return { error: '没找到 YouTube 频道 ID' };
  return { channel };
}

/// YouTube Studio (CDP zero-injection): alternate clicking analytics and dashboard links to trigger
/// Studio's own `/youtubei/v1/yta_web/join` request, observed passively by CDP `Network.*`.
export function youtubeNavigateAnalyticsStep({ step = 0, channelLinkSelector = 'a[href^="/channel/"]' } = {}) {
  const find = (re) => [...document.querySelectorAll(channelLinkSelector)]
    .find((a) => re.test(a.getAttribute('href') || ''));
  const target = step % 2 === 0
    ? find(/\/channel\/[^/]+\/analytics/)
    : find(/^\/channel\/[^/]+(\/dashboard)?\/?$/);
  if (target) {
    target.click();
    return true;
  }
  return false;
}

/// YouTube Studio (CDP zero-injection): replay the CDP-snuffed `/youtubei/v1/yta_web/join` payload
/// using unmodified `window.fetch` to request daily & lifetime subscriber series.
export async function youtubeReplayJoinRequest({ url, headers = {}, postBody = '', channel = '', days = 90 }) {
  if (!url || !postBody) return { error: '数据分析没有加载出来' };
  const body = JSON.parse(postBody);
  const dayId = (d) => Number(d.toISOString().slice(0, 10).replace(/-/g, ''));
  const query = (timeRange, dimensions) => ({
    query: {
      dimensions,
      metrics: [{ type: 'SUBSCRIBERS_NET_CHANGE' }],
      restricts: [{ dimension: { type: 'USER' }, inValues: [channel] }],
      orders: [],
      timeRange,
      currency: 'USD',
      returnDataInNewFormat: true,
      limitedToBatchedData: false,
    },
  });
  const end = dayId(new Date());
  body.nodes = [
    { key: 'daily', value: query({ dateIdRange: { inclusiveStart: dayId(new Date(Date.now() - (days + 2) * 86400e3)), exclusiveEnd: end } }, [{ type: 'DAY' }]) },
    { key: 'lifetime', value: query({ dateIdRange: { inclusiveStart: 20050101, exclusiveEnd: end } }, []) },
  ];
  delete body.connectors;

  const forbiddenHeaders = new Set([
    'host', 'content-length', 'connection', 'origin', 'referer', 'cookie',
    'user-agent', 'accept-encoding', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
  ]);
  const safeHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = String(k).toLowerCase();
    if (!lk.startsWith(':') && !forbiddenHeaders.has(lk) && v != null) {
      safeHeaders[k] = String(v);
    }
  }
  if (!safeHeaders['content-type'] && !safeHeaders['Content-Type']) {
    safeHeaders['content-type'] = 'application/json';
  }

  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: safeHeaders,
    body: JSON.stringify(body),
  }).then((x) => (x.ok === false ? { error: { message: `HTTP ${x.status}` } } : x.json()));

  if (res.error) return { error: `YouTube ${res.error.code || ''} ${res.error.message || ''}`.trim() };
  const table = (key) => ((res.results || []).find((x) => x.key === key) || {}).value;
  const values = (t) => ((((t || {}).resultTable || {}).metricColumns || [])[0] || {}).counts?.values || [];
  const ids = ((((table('daily') || {}).resultTable || {}).dimensionColumns || [])[0] || {}).dateIds?.values || [];
  const nets = values(table('daily'));
  const lifetime = values(table('lifetime'))[0];
  if (!Number.isFinite(Number(lifetime)) || ids.length !== nets.length) {
    return { error: '数据分析的订阅数表格读不懂' };
  }
  return {
    lifetime: Number(lifetime),
    days: ids.map((id, i) => {
      const d = String(id);
      return { day: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, net: Number(nets[i]) || 0 };
    }),
  };
}

/// Each day's count from YouTube's nets: the lifetime net is the count on the last day analytics has; walking back,
/// a day's count is the next day's minus the next day's change.
export function youtubeTotals({ lifetime, days }) {
  const sorted = [...(days || [])].sort((a, b) => (a.day < b.day ? -1 : 1));
  const out = [];
  let running = lifetime;
  for (let i = sorted.length - 1; i >= 0; i--) {
    out.unshift({ day: sorted[i].day, total: Math.max(0, running) });
    running -= sorted[i].net;
  }
  return out;
}

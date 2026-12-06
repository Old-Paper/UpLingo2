import { SLUG_TO_CN } from './config.mjs';
import { readTunnelUrl } from './widget-server.mjs';

const COLOR_RULES = [
  [/^(✅|🎉)/, 'green'],
  [/^(👉|⏰)/, 'orange'],
  [/^❌/, 'red'],
  [/^⚠️/, 'yellow'],
  [/^🚀/, 'blue'],
  [/^(📋|🔗|📥)/, 'wathet'],
  [/^🩺/, 'turquoise'],
  [/^(📊|📈)/, 'purple'],
  [/^🌐/, 'indigo'],
];

const PLAT_NAMES = Object.values(SLUG_TO_CN).join('|');
const PLAT_LINE_RE = new RegExp(`^(?:${PLAT_NAMES})：([^（(\\s]+)(?:[（(](.*)[)）])?\\s*(https?:\\/\\/\\S+)?\\s*$`);
const STATE_COLOR = (s) => (/已发布|已上线/.test(s) ? 'green' : /已定时|已填好/.test(s) ? 'blue' : /待你点发布/.test(s) ? 'orange' : /异常|未登录|失败/.test(s) ? 'red' : 'grey');
const esc = (s) => String(s).replace(/[<>]/g, (c) => ({ '<': '&lt;', '>': '&gt;' }[c]));
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s；;，,）)]+/g, (u) => `[${u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 42)}${u.length > 50 ? '…' : ''}](${u})`);

export function toFeishuCard(text, { brand = '', webUrl = '' } = {}) {
  const lines = String(text || '').split('\n').map((l) => l.trim());
  const rawHead = lines.shift() || '积微侧车';
  const head = brand && !rawHead.includes(`[${brand}]`) ? `${rawHead} · [${brand}]` : rawHead;
  const template = (COLOR_RULES.find(([re]) => re.test(rawHead)) || [null, 'blue'])[1];
  const [title, ...restHead] = head.split(/\s*[|｜]\s*(?=[^|｜]*$)/);

  const elements = [];
  let buf = [];
  let rows = [];

  const flushText = () => {
    if (!buf.length) return;
    elements.push({ tag: 'markdown', content: buf.map(linkify).join('\n') });
    buf = [];
  };
  const flushRows = () => {
    if (!rows.length) return;
    const md = rows.map((line) => {
      const m = line.match(PLAT_LINE_RE);
      if (!m) return linkify(line);
      const plat = line.split('：')[0];
      const st = m[1];
      const detail = m[2];
      const url = m[3];
      return `**${plat}**　<font color='${STATE_COLOR(st)}'>${esc(st)}</font>${detail ? `　<font color='grey'>${esc(detail.length > 46 ? `${detail.slice(0, 46)}…` : detail)}</font>` : ''}${url ? `　[打开](${url})` : ''}`;
    }).join('\n');
    elements.push({ tag: 'markdown', content: md });
    rows = [];
  };

  for (const l of lines) {
    if (!l) {
      flushText();
      flushRows();
      continue;
    }
    if (PLAT_LINE_RE.test(l)) {
      flushText();
      rows.push(l);
    } else {
      flushRows();
      buf.push(l);
    }
  }
  flushText();
  flushRows();
  if (!elements.length) elements.push({ tag: 'markdown', content: linkify(head) });

  elements.push({ tag: 'hr' });
  elements.push({
    tag: 'note',
    elements: [{ tag: 'plain_text', content: `积微侧车${brand ? ` [${brand}]` : ''} · ${new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }).slice(5, 16)}` }],
  });
  if (webUrl) {
    elements.push({
      tag: 'action',
      actions: [{ tag: 'button', text: { tag: 'plain_text', content: '打开积微小组件看板' }, type: 'primary', url: webUrl }],
    });
  }

  return {
    config: { wide_screen_mode: true },
    header: {
      template,
      title: { tag: 'plain_text', content: title.slice(0, 80) },
      ...(restHead.length ? { subtitle: { tag: 'plain_text', content: restHead.join(' ').slice(0, 80) } } : {}),
    },
    elements,
  };
}

export function formatCohortCardText(cohortPayload) {
  const ep = cohortPayload?.episode;
  if (!ep) return '📈 暂无同龄对比复盘数据';
  const lines = [`📈 第 ${ep.title} 同龄对比复盘｜${ep.brand || '默认品牌'}`];
  if (ep.headline) lines.push(ep.headline);
  for (const b of ep.buckets || []) {
    if (b.currentViews == null) continue;
    const ratio = b.viewsRatio != null ? `（较上期「${b.peerTitle || ''}」 ${b.viewsRatio.toFixed(2)}x）` : '';
    lines.push(`${b.bucket}：${Number(b.currentViews).toLocaleString('en-US')} 播放${ratio}`);
  }
  return lines.join('\n');
}

export function formatDailyTelemetryText({ brand, followersQueued = 0, proposalsCount = 0, recordCount = 0 } = {}) {
  return [
    `📊 ${brand || '积微'} 数据回读汇总（已入待审队列）`,
    `粉丝待审快照：${followersQueued} 条`,
    `作品流量提案：${proposalsCount} 份（${recordCount} 条平台记录）`,
    '请打开积微「今天」与「账号」页面审核采纳，采纳后将自动刷新复盘与桌面小组件。',
  ].join('\n');
}

function defaultTunnelUrl(config, deps = {}) {
  return readTunnelUrl({
    config,
    env: deps.env,
    platform: deps.platform,
    rootOverride: deps.rootOverride,
    tunnelFilePath: deps.tunnelFilePath,
  });
}

export function createNotifier(config, deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const webhook = config.feishuWebhook || '';

  return async function notify(text, { brand = '', quiet = false } = {}) {
    if (!quiet) console.log(`[飞书${brand ? `:${brand}` : ''}] ${String(text).replace(/\n/g, ' | ')}`);
    const card = toFeishuCard(text, { brand, webUrl: deps.webUrl || defaultTunnelUrl(config, deps) });
    if (!webhook) return { sent: false, card };
    try {
      const r = await fetchImpl(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: 'interactive', card }),
        signal: AbortSignal.timeout(10000),
      });
      const j = await r.json().catch(() => ({}));
      if (j.code && j.code !== 0) {
        await fetchImpl(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ msg_type: 'text', content: { text: brand ? `[${brand}] ${text}` : text } }),
          signal: AbortSignal.timeout(10000),
        });
      }
      return { sent: true, card, response: j };
    } catch (e) {
      console.error('飞书通知发送失败：', e.message);
      return { sent: false, error: e.message, card };
    }
  };
}

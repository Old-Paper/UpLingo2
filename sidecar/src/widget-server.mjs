#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SIDECAR_ROOT, defaultSidecarDataDir, loadConfig, supportDefault } from './config.mjs';
import { fetchWidgetSummary } from './inchwise-bridge.mjs';

export { defaultSidecarDataDir };

export function defaultThumbCacheDir(opts = {}) {
  const platform = opts?.platform ?? process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path;
  return pathMod.join(defaultSidecarDataDir(opts), 'thumbs');
}

export function defaultTunnelFilePath(opts = {}) {
  const platform = opts?.platform ?? process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path;
  return pathMod.join(defaultSidecarDataDir(opts), 'tunnel.json');
}

function isPrivateLanIpv4(ip) {
  if (/^192\.168\.\d+\.\d+$/.test(ip) || /^10\.\d+\.\d+\.\d+$/.test(ip)) {
    return true;
  }
  const m = /^172\.(\d+)\.\d+\.\d+$/.exec(ip);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function detectLanHost({
  networkInterfaces = os.networkInterfaces,
  hostname = os.hostname,
  platform = process.platform,
} = {}) {
  const ifaces = typeof networkInterfaces === 'function' ? networkInterfaces() : networkInterfaces;
  const candidates = [];
  for (const entries of Object.values(ifaces || {})) {
    for (const info of entries || []) {
      const family = typeof info?.family === 'number' ? (info.family === 4 ? 'IPv4' : 'IPv6') : info?.family;
      if (!info || info.internal || family !== 'IPv4' || !info.address) continue;
      if (info.address.startsWith('169.254.')) continue;
      candidates.push(info.address);
    }
  }
  const privateIp = candidates.find(isPrivateLanIpv4);
  if (privateIp) return privateIp;
  if (candidates.length > 0) return candidates[0];

  if (platform === 'darwin') {
    const rawHost = String(typeof hostname === 'function' ? hostname() : hostname || '').trim();
    if (rawHost && rawHost.toLowerCase() !== 'localhost') {
      return rawHost.endsWith('.local') ? rawHost : `${rawHost}.local`;
    }
  }
  return '127.0.0.1';
}

export function readTunnelUrl(opts = {}) {
  const filePath = opts.tunnelFilePath || defaultTunnelFilePath(opts);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const url = typeof parsed?.url === 'string' ? parsed.url.trim() : '';
    return /^https?:\/\//i.test(url) ? url.replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

export function timingSafeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function runWindowsSystemDrawingThumb(srcPath, tmpPath, width, execFileSyncImpl) {
  const psScript = [
    'Add-Type -AssemblyName System.Drawing',
    '$src = $env:INCHWISE_THUMB_SRC',
    '$out = $env:INCHWISE_THUMB_OUT',
    '$maxW = [int]$env:INCHWISE_THUMB_MAXW',
    '$img = [System.Drawing.Image]::FromFile($src)',
    'try {',
    '  $w = $img.Width; $h = $img.Height',
    '  if ($w -gt $maxW -and $w -gt 0) {',
    '    $h = [Math]::Max(1, [int][Math]::Round($h * ($maxW / [double]$w)))',
    '    $w = $maxW',
    '  }',
    '  $bmp = New-Object System.Drawing.Bitmap($w, $h)',
    '  try {',
    '    $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '    try {',
    '      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '      $g.DrawImage($img, 0, 0, $w, $h)',
    '    } finally { $g.Dispose() }',
    "    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1",
    '    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)',
    '    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, 78L)',
    '    $bmp.Save($out, $codec, $ep)',
    '  } finally { $bmp.Dispose() }',
    '} finally { $img.Dispose() }',
  ].join('\n');
  execFileSyncImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    env: {
      ...process.env,
      INCHWISE_THUMB_SRC: srcPath,
      INCHWISE_THUMB_OUT: tmpPath,
      INCHWISE_THUMB_MAXW: String(width),
    },
    windowsHide: true,
    stdio: 'ignore',
    timeout: 20000,
  });
}

export function makeThumbnailJPEG(
  srcPath,
  maxWidth = 480,
  cacheDir = defaultThumbCacheDir(),
  deps = {},
) {
  const platform = deps.platform ?? process.platform;
  const execFileSyncImpl = deps.execFileSync || execFileSync;
  const existsSyncImpl = deps.existsSync || fs.existsSync;
  let tmpPath = null;
  try {
    if (!srcPath || !fs.existsSync(srcPath)) return null;
    const st = fs.statSync(srcPath);
    const width = Math.max(120, Math.min(800, Number(maxWidth) || 480));
    const key = crypto.createHash('sha1').update(`${srcPath}|${st.mtimeMs}|${width}`).digest('hex');
    const outPath = path.join(cacheDir, `${key}.jpg`);
    if (fs.existsSync(outPath)) return fs.lstatSync(outPath).isFile() ? outPath : null;
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    tmpPath = path.join(cacheDir, `.${key}.${process.pid}.${Date.now()}.tmp.jpg`);

    if (platform === 'darwin' && existsSyncImpl('/usr/bin/sips')) {
      try {
        execFileSyncImpl('/usr/bin/sips', ['-Z', String(width), '-s', 'format', 'jpeg', '-s', 'formatOptions', '78', srcPath, '--out', tmpPath], {
          stdio: 'ignore',
          timeout: 20000,
        });
      } catch {}
    } else if (platform === 'win32' && /\.(png|jpe?g|bmp|gif)$/i.test(srcPath)) {
      try {
        runWindowsSystemDrawingThumb(srcPath, tmpPath, width, execFileSyncImpl);
      } catch {}
    }

    if (!fs.existsSync(tmpPath) && platform !== 'darwin') {
      try {
        execFileSyncImpl('ffmpeg', [
          '-v', 'error', '-y', '-i', srcPath,
          '-vf', `scale='min(${width},iw)':-2`,
          '-frames:v', '1', '-f', 'image2', '-vcodec', 'mjpeg', '-q:v', '4',
          tmpPath,
        ], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 20000,
        });
      } catch {}
    }

    if (fs.existsSync(tmpPath) && fs.lstatSync(tmpPath).isFile()) {
      const fd = fs.openSync(tmpPath, 'r');
      let head = Buffer.alloc(16);
      try {
        const readBytes = fs.readSync(fd, head, 0, head.length, 0);
        head = head.subarray(0, readBytes);
      } finally {
        fs.closeSync(fd);
      }
      if (imageMime(head) === 'image/jpeg') {
        fs.renameSync(tmpPath, outPath);
        tmpPath = null;
        return fs.lstatSync(outPath).isFile() ? outPath : null;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (tmpPath && fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }
}

function send(res, statusCode, body, contentType = 'application/json; charset=utf-8', extraHeaders = {}) {
  res.writeHead(statusCode, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-inchwise-readonly': '1',
    'x-cutloom-readonly': '1', // kept for widgets installed before 3.0
    ...extraHeaders,
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

/// The placeholder in config.example.json, or anything short enough to guess.
export function isWeakWidgetToken(token) {
  const value = String(token || '');
  return value.length < 24 || value === 'REPLACE_WITH_LONG_RANDOM_READONLY_TOKEN';
}

/// A cover the widget may send: a real image file (by extension, symlinks resolved), never anything else on disk.
export function servableCoverPath(coverPath) {
  try {
    if (!coverPath) return null;
    const real = fs.realpathSync(coverPath);
    if (!/\.(jpe?g|png|webp|heic)$/i.test(real) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/// What the bytes are, not what the name says: a JPEG or PNG the phone can show, else null.
export function imageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

function escapeHTML(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderWidgetScript(fileName, baseUrl, token) {
  const filePath = path.join(SIDECAR_ROOT, 'widget', fileName);
  // The replacement MUST be a function: a plain string replacement still expands the
  // `$&`, `` $` ``, `$'` and `$$` patterns. A hand-edited widgetToken or publicUrl that
  // contains a dollar sign would then be spliced into the generated Scriptable source
  // as a fragment of the template itself, so the installed widget silently carried a
  // mangled token and every request came back 401.
  const literal = (value) => () => JSON.stringify(String(value));
  return fs.readFileSync(filePath, 'utf8')
    .replaceAll("'__INCHWISE_URL__'", literal(baseUrl))
    .replaceAll("'__WIDGET_TOKEN__'", literal(token));
}

function renderWidgetInstallHTML(loaderCode, baseUrl) {
  const escapedJSON = JSON.stringify(loaderCode).replace(/</g, '\\u003c');
  const escapedBaseUrl = escapeHTML(baseUrl);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>积微 iPhone 小组件安装</title>
<style>
  :root {
    --bg: #f5f5f7;
    --card: #ffffff;
    --card-border: rgba(0,0,0,0.06);
    --text: #1d1d1f;
    --muted: #6e6e73;
    --code-bg: #f2f2f7;
    --accent: #0071e3;
    --accent-hover: #0077ed;
    --success: #28cd41;
    --shadow: 0 4px 20px rgba(0,0,0,0.06);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #000000;
      --card: #1c1c1e;
      --card-border: rgba(255,255,255,0.1);
      --text: #f5f5f7;
      --muted: #98989d;
      --code-bg: #2c2c2e;
      --accent: #0a84ff;
      --accent-hover: #409cff;
      --success: #30d158;
      --shadow: 0 6px 24px rgba(0,0,0,0.45);
    }
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", sans-serif;
    margin: 0;
    padding: max(20px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(36px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    background: var(--bg);
    color: var(--text);
    line-height: 1.6;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    max-width: 600px;
    margin: 0 auto;
    background: var(--card);
    border: 1px solid var(--card-border);
    border-radius: 18px;
    padding: clamp(18px, 4vw, 26px);
    box-shadow: var(--shadow);
  }
  h1 { font-size: clamp(20px, 5vw, 24px); letter-spacing: -0.02em; margin: 0 0 8px; }
  ol { padding-left: 20px; font-size: 14px; margin: 14px 0; }
  li { margin: 8px 0; }
  code {
    background: var(--code-bg);
    padding: 1px 5px;
    border-radius: 5px;
    font-size: 0.92em;
    word-break: break-all;
  }
  button {
    width: 100%;
    min-height: 48px;
    border: 0;
    border-radius: 13px;
    background: var(--accent);
    color: #fff;
    font-size: 16px;
    font-weight: 600;
    margin: 14px 0;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 0.14s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.2s ease, opacity 0.14s ease;
  }
  button:hover { background: var(--accent-hover); }
  button:active { transform: scale(0.98); }
  button.copied { background: var(--success); }
  details { margin-top: 12px; }
  summary {
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
    user-select: none;
    padding: 4px 0;
  }
  pre {
    background: var(--code-bg);
    color: var(--text);
    border-radius: 12px;
    padding: 12px;
    font-size: 11px;
    max-height: 240px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
    margin: 8px 0 0;
  }
  .tip { font-size: 12.5px; color: var(--muted); margin: 6px 0; }
  @media (prefers-reduced-motion: reduce) {
    button { transition: none; }
    button:active { transform: none; }
  }
</style>
</head>
<body>
<main class="card">
  <h1>积微双品牌只读小组件</h1>
  <p class="tip">服务地址：<code>${escapedBaseUrl}</code>（仅展示积微已采纳生效的数据）</p>
  <ol>
    <li>App Store 下载安装 <b>Scriptable</b>（免费）。</li>
    <li>点击下方按钮复制小组件脚本。脚本整段装在手机上，之后只从这里取数字和封面，不再下载代码。</li>
    <li>在 Scriptable 中新建脚本、全选粘贴并命名为「积微看板」。</li>
    <li>在 iPhone 桌面或锁屏添加 Scriptable 小组件，Script 选「积微看板」。</li>
  </ol>
  <button id="copyBtn" type="button" aria-live="polite">复制小组件脚本</button>
  <p class="tip">该页与接口受只读 <code>widgetToken</code> 保护，不提供任何写入接口。如需失效，修改 <code>sidecar/config.json</code> 的 <code>widgetToken</code> 重启即可。</p>
  <details id="codeDetails">
    <summary>查看或手动复制完整脚本</summary>
    <pre id="codePre"></pre>
  </details>
</main>
<script>
const code = ${escapedJSON};
const copyBtn = document.getElementById('copyBtn');
const codePre = document.getElementById('codePre');
const codeDetails = document.getElementById('codeDetails');
codePre.textContent = code;
let resetTimer = null;
copyBtn.onclick = async () => {
  if (resetTimer) { clearTimeout(resetTimer); resetTimer = null; }
  try {
    await navigator.clipboard.writeText(code);
    copyBtn.textContent = '已复制 ✓';
    copyBtn.classList.add('copied');
    resetTimer = setTimeout(() => {
      copyBtn.textContent = '复制小组件脚本';
      copyBtn.classList.remove('copied');
    }, 2500);
  } catch {
    codeDetails.open = true;
    const r = document.createRange();
    r.selectNodeContents(codePre);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    copyBtn.textContent = '已选中下方代码，请手动复制';
  }
};
</script>
</body>
</html>`;
}

export function fetchInchwiseWidgetSummary(config, opts = {}) {
  const raw = fetchWidgetSummary(config, opts);
  return {
    schemaVersion: raw.schemaVersion || 'cutloom-widget.v1',
    generatedAt: raw.generatedAt || new Date().toISOString(),
    activeOnly: true,
    name: config.web?.name || '积微',
    owner: config.web?.owner || 'Inchwise',
    totalFollowers: raw.totalFollowers || 0,
    brands: raw.brands || [],
    latestEpisode: raw.latestEpisode || null,
    siteConversion: raw.siteConversion ?? null,
  };
}

export function createWidgetRequestHandler({
  config = loadConfig(),
  rootOverride,
  getSummary,
  thumbCacheDir,
} = {}) {
  const resolvedThumbCacheDir = thumbCacheDir || defaultThumbCacheDir({ rootOverride, config });
  const token = String(config.web?.widgetToken || '');
  const summaryLoader = getSummary || (() => fetchInchwiseWidgetSummary(config, { rootOverride }));

  return async function handleRequest(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, { error: 'Widget 网关严格只读，不支持写操作' });
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const presentedToken = url.searchParams.get('t') || req.headers['x-widget-token'] || '';

    if (!token || !timingSafeTokenEqual(String(presentedToken), token)) {
      return send(res, 401, { error: '小组件只读口令无效或未配置 widgetToken' });
    }

    const reqHost = String(req.headers.host || '').trim();
    const isLoopbackReqHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqHost);
    const configuredBindHost = String(config.web?.host || '0.0.0.0').trim();
    const fallbackHost =
      configuredBindHost === '127.0.0.1'
        ? `127.0.0.1:${config.web?.port || 8787}`
        : `${detectLanHost()}:${config.web?.port || 8787}`;
    const tunnelUrl = readTunnelUrl({ rootOverride, config });
    const baseUrl =
      config.web?.publicUrl ||
      (reqHost && !(isLoopbackReqHost && configuredBindHost !== '127.0.0.1')
        ? `${req.headers['x-forwarded-proto'] || 'http'}://${reqHost}`
        : tunnelUrl || `http://${fallbackHost}`);

    if (url.pathname === '/api/widget') {
      // The cover is fetched from /api/widget/img; the phone has no use for where it sits on this Mac.
      const summary = summaryLoader();
      if (summary.latestEpisode) {
        const { coverPath, ...episode } = summary.latestEpisode;
        summary.latestEpisode = { ...episode, hasCover: Boolean(coverPath) };
      }
      return send(res, 200, summary);
    }
    // The phone used to download and run code from here over plain HTTP on every refresh: anyone able to tamper
    // with the Wi-Fi traffic could have run their own. The whole widget is now pasted once; this route is gone.
    if (url.pathname === '/api/widget/code') {
      return send(res, 410, { error: '小组件已改为整段安装：请在积微「账号」页重新复制安装地址，再装一次' });
    }
    if (url.pathname === '/widget') {
      const widgetCode = renderWidgetScript('inchwise-widget.js', baseUrl, token);
      return send(res, 200, renderWidgetInstallHTML(widgetCode, baseUrl), 'text/html; charset=utf-8');
    }
    if (url.pathname === '/api/widget/img') {
      const summary = summaryLoader();
      const coverPath = servableCoverPath(summary.latestEpisode?.coverPath);
      if (!coverPath) {
        return send(res, 404, { error: '暂无已生效封面' });
      }
      // A thumbnail, or the original only when it's already a JPEG/PNG the phone can show.
      const thumbPath = makeThumbnailJPEG(coverPath, url.searchParams.get('w') || 480, resolvedThumbCacheDir);
      const chosen = thumbPath || (/\.(jpe?g|png)$/i.test(coverPath) ? coverPath : null);
      const bytes = chosen ? fs.readFileSync(chosen) : null;
      // A file named .png that isn't one (a cover imported under the wrong name) is never sent as-is.
      const mime = imageMime(bytes);
      if (!mime) return send(res, 404, { error: '封面无法转换' });
      return send(res, 200, bytes, mime, { 'cache-control': 'max-age=1800' });
    }

    return send(res, 404, { error: 'Not Found' });
  };
}

const TRYCLOUDFLARE_URL_RE = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com\b/;

function writeTunnelFileAtomic(filePath, url) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify({ url, updatedAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
  fs.renameSync(tmpPath, filePath);
}

export function startTunnelIfConfigured(config, deps = {}) {
  if (!config.web?.tunnelEnabled) return null;
  const platform = deps.platform ?? process.platform;
  const execFileSyncImpl = deps.execFileSync || execFileSync;
  const spawnImpl = deps.spawn || spawn;
  let hasCloudflared = typeof deps.hasCloudflared === 'boolean' ? deps.hasCloudflared : false;
  if (typeof deps.hasCloudflared !== 'boolean') {
    if (platform === 'win32') {
      try {
        execFileSyncImpl('where.exe', ['cloudflared'], { windowsHide: true, stdio: 'ignore', timeout: 3000 });
        hasCloudflared = true;
      } catch {}
    } else {
      hasCloudflared = fs.existsSync('/opt/homebrew/bin/cloudflared') || fs.existsSync('/usr/local/bin/cloudflared');
    }
  }
  if (!hasCloudflared) {
    console.warn('[widget] 已启用 tunnelEnabled，但本机未找到 cloudflared，跳过隧道启动');
    return null;
  }
  const port = Number(config.web?.port || 8787);
  const tunnelFilePath =
    deps.tunnelFilePath ||
    defaultTunnelFilePath({
      env: deps.env,
      platform,
      rootOverride: deps.rootOverride,
      config,
    });

  const child = spawnImpl('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    ...(platform === 'win32' ? { windowsHide: true } : {}),
  });

  let lastWrittenUrl = '';
  const handleOutputChunk = (chunk) => {
    const text = String(chunk || '');
    const m = TRYCLOUDFLARE_URL_RE.exec(text);
    if (m && m[0] !== lastWrittenUrl) {
      lastWrittenUrl = m[0];
      try {
        writeTunnelFileAtomic(tunnelFilePath, lastWrittenUrl);
      } catch (err) {
        console.warn('[widget] 写入隧道地址失败：', err?.message || err);
      }
    }
  };
  child.stderr?.on('data', handleOutputChunk);
  child.stdout?.on('data', handleOutputChunk);
  child.unref?.();
  return child;
}

export function startWidgetServer({
  config = loadConfig(),
  host = config.web?.host || '0.0.0.0',
  port = config.web?.port ?? 8787,
  rootOverride,
  getSummary,
  thumbCacheDir,
} = {}) {
  // Every way in (`widget-server.mjs`, `hub web`, the app's button) goes through here, so the check can't be skipped.
  if (isWeakWidgetToken(config.web?.widgetToken)) {
    return Promise.reject(new Error('请在 sidecar/config.json 中把 web.widgetToken 设成至少 24 位的随机口令后再启动小组件网关'));
  }
  const resolvedThumbCacheDir = thumbCacheDir || defaultThumbCacheDir({ rootOverride, config });
  const handler = createWidgetRequestHandler({
    config,
    rootOverride,
    getSummary,
    thumbCacheDir: resolvedThumbCacheDir,
  });
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      send(res, 500, { error: err.message });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(port), host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const publicHost =
        host === '0.0.0.0' || host === '::' || !host ? detectLanHost() : host;
      resolve({
        server,
        port: actualPort,
        url: `http://${publicHost}:${actualPort}`,
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig();
  const started = await startWidgetServer({ config: cfg }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
  startTunnelIfConfigured(cfg);
  // The address only: the token stays out of logs (copy the install link from 积微's 账号 page).
  console.log(`积微只读小组件网关已启动：${started.url}（安装地址在积微「账号」页复制）`);
}

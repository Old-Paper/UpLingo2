import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { probeChromeCandidates, resolveChromeBin, supportDefault } from './config.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SAFE_ENV_KEYS = new Set([
  'HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', '__CF_USER_TEXT_ENCODING',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS',
  'SYSTEMDRIVE', 'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'HOMEDRIVE', 'HOMEPATH',
]);

export function parseWindowsNetstatPid(stdout, port) {
  const portStr = String(Number(port));
  if (!portStr || portStr === 'NaN') return '';
  let fallbackPid = '';
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;
    const proto = parts[0].toUpperCase();
    const localAddr = parts[1];
    const state = parts[3].toUpperCase();
    const pid = parts[4];
    if (proto !== 'TCP' || state !== 'LISTENING') continue;
    if (!/^\d+$/.test(pid) || Number(pid) <= 0) continue;
    const colon = localAddr.lastIndexOf(':');
    if (colon < 0) continue;
    const host = localAddr.slice(0, colon);
    const p = localAddr.slice(colon + 1);
    if (p !== portStr) continue;
    if (host === '127.0.0.1' || host === '[::1]') return pid;
    if (!fallbackPid) fallbackPid = pid;
  }
  return fallbackPid;
}

function listeningPidWin32(port, execFileSyncImpl = execFileSync) {
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort <= 0) return '';
  try {
    const netstatOut = execFileSyncImpl('netstat', ['-ano', '-p', 'TCP'], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    const pid = parseWindowsNetstatPid(netstatOut, numericPort);
    if (pid) return pid;
  } catch {}
  try {
    const psOut = execFileSyncImpl('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-NetTCPConnection -LocalPort ${numericPort} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)`,
    ], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    const pid = String(psOut || '').trim().split(/\r?\n/)[0]?.trim() || '';
    if (/^\d+$/.test(pid) && Number(pid) > 0) return pid;
  } catch {}
  return '';
}

export function commandMatchesProfileDir(command, candidate, isWin = process.platform === 'win32') {
  const cleanCand = String(candidate || '').replace(/[\\/]+$/, '');
  if (!cleanCand) return false;
  const hay = isWin ? String(command || '').toLowerCase() : String(command || '');
  const candNorm = isWin ? cleanCand.toLowerCase().replaceAll('\\', '/') : cleanCand;
  const flag = '--user-data-dir';

  let idx = 0;
  while ((idx = hay.indexOf(flag, idx)) >= 0) {
    let outerQuote = '';
    let startIdx = idx;
    if (idx > 0 && (hay[idx - 1] === '"' || hay[idx - 1] === "'")) {
      outerQuote = hay[idx - 1];
      startIdx = idx - 1;
    }
    const beforeOk = startIdx === 0 || /\s/.test(hay[startIdx - 1]);
    if (beforeOk) {
      let pos = idx + flag.length;
      let sep = '';
      if (hay[pos] === '=') {
        sep = '=';
        pos += 1;
      } else if (!outerQuote && /\s/.test(hay[pos] || '')) {
        sep = ' ';
        while (pos < hay.length && /\s/.test(hay[pos])) pos += 1;
      }

      if (sep) {
        let closeQuote = outerQuote;
        if (!outerQuote && (hay[pos] === '"' || hay[pos] === "'")) {
          closeQuote = hay[pos];
          pos += 1;
        }
        const valueSlice = hay.slice(pos, pos + candNorm.length);
        const matches = isWin
          ? valueSlice.replaceAll('\\', '/') === candNorm
          : valueSlice === candNorm;
        if (matches) {
          let afterPos = pos + candNorm.length;
          while (isWin && (hay[afterPos] === '/' || hay[afterPos] === '\\')) {
            afterPos += 1;
          }
          if (closeQuote) {
            if (hay[afterPos] === closeQuote) {
              afterPos += 1;
              if (afterPos === hay.length || /\s/.test(hay[afterPos])) return true;
            }
          } else if (afterPos === hay.length || /\s/.test(hay[afterPos])) {
            return true;
          }
        }
      }
    }
    idx += flag.length;
  }
  return false;
}

/// Chrome processes this Node process started: quit on SIGTERM (the app's timeout) so no signed-in Chrome is left
/// with its debugging port open after the run that opened it is gone.
const launchedPids = new Set();
export function killLaunchedChrome() {
  for (const pid of launchedPids) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } catch {}
    }
  }
  launchedPids.clear();
}

export function createChromeShim(profileCfg, deps = {}) {
  const platform = deps.platform ?? process.platform;
  const envSource = deps.env ?? process.env;
  const port = Number(profileCfg.chromePort);
  const profileDir = profileCfg.userDataDir;
  const fetchImpl = deps.fetch || globalThis.fetch;
  const WebSocketImpl = deps.WebSocket || globalThis.WebSocket;
  const spawnImpl = deps.spawn || spawn;
  const fsImpl = deps.fs || fs;
  const execFileSyncImpl = deps.execFileSync || execFileSync;
  const existsSyncFn = deps.existsSync || ((p) => {
    try { return fsImpl.existsSync ? fsImpl.existsSync(p) : fs.existsSync(p); }
    catch { return false; }
  });
  const chromeBin = resolveChromeBin(profileCfg.chromeBin, {
    platform,
    env: envSource,
    existsSync: existsSyncFn,
  });
  const processCommand = deps.processCommand
    || ((p) => listeningCommand(p, { platform, execFileSync: execFileSyncImpl }));

  if (!port || !profileDir) {
    throw new Error(`品牌 Chrome Profile 配置不完整：port=${port}, userDataDir=${profileDir}`);
  }

  let ws = null;
  let seq = 0;
  let connecting = null;
  let nextTab = 1000;
  const waiting = new Map();
  const tabs = new Map();
  const byTarget = new Map();
  const sessionToTab = new Map();
  const eventListeners = new Set();
  // This run started the Chrome (rather than finding the one opened for 登录): it may close it when done.
  let launchedHere = false;
  // The port's owner was checked for this connection: no lsof/ps on every tab.
  let verified = false;
  let childPid = null;

  async function version() {
    const r = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  /// A Chrome already on this port must be this brand's: a different profile there would hand one brand's
  /// signed-in sessions to the other (or to whatever else took the port).
  function assertOwnProfile() {
    if (verified) return;
    const command = processCommand(port);
    if (!command) {
      // Nobody can say whose Chrome this is: stop rather than read (or later close) another session.
      throw new Error(`说不清端口 ${port} 上运行的是谁的 Chrome，已停止，没有读取任何页面`);
    }
    const isWin = platform === 'win32';
    const pathMod = isWin ? path.win32 : path;
    const candidates = [profileDir];
    const support = supportDefault(deps.supportRoot, { platform, env: envSource });
    const key = profileCfg.key || pathMod.basename(profileDir);
    const legacy = pathMod.join(support, 'CutLoomSidecar', 'profiles', key);
    const current = pathMod.join(support, 'Inchwise', 'sidecar', 'profiles', key);
    for (const candidate of [legacy, current]) {
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
    const sameDirectory = (a, b) => {
      try { const sa = fsImpl.statSync(a); const sb = fsImpl.statSync(b); return sa.dev === sb.dev && sa.ino === sb.ino; }
      catch { return false; }
    };
    // Match the complete argument. Searching each known path also handles spaces in a profile folder while keeping
    // the strict prefix boundary (profiles/modian must not match profiles/modian-old).
    const own = candidates.some((candidate) => (
      commandMatchesProfileDir(command, candidate, isWin)
      && (candidate === profileDir || sameDirectory(candidate, profileDir))
    ));
    if (!own) {
      throw new Error(`端口 ${port} 上运行的不是「${profileCfg.brand}」的专用 Chrome，已停止，没有读取任何页面`);
    }
    verified = true;
  }

  async function launchChrome({ foreground = false } = {}) {
    let running = true;
    try {
      await version();
    } catch {
      running = false;
    }
    if (running) {
      assertOwnProfile();
    } else {
      if (!chromeBin) {
        const probed = probeChromeCandidates({ platform, env: envSource }).join('、');
        throw new Error(`未找到可用的 Chrome 或 Microsoft Edge（msedge.exe）。已探测：${probed || '无'}。请在 sidecar/config.json 配置 chromeBin 或设置 INCHWISE_CHROME_BIN。`);
      }
      // Signed-in sessions live here: only this user may read the folder.
      fsImpl.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      const args = [
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${port}`,
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--window-size=1500,1000',
      ];
      // Only what Chrome needs from the environment: no webhooks or keys for the pages it opens.
      const env = {};
      for (const [k, v] of Object.entries(envSource)) {
        if (v !== undefined && SAFE_ENV_KEYS.has(k.toUpperCase())) {
          env[k] = v;
        }
      }
      let spawnError = null;
      const spawnOpts = { detached: true, stdio: 'ignore', env };
      if (platform === 'win32') spawnOpts.windowsHide = false;
      const child = spawnImpl(chromeBin, args, spawnOpts);
      if (child && typeof child.on === 'function') {
        child.on('error', (err) => { spawnError = err; });
      }
      if (child && typeof child.unref === 'function') child.unref();
      if (child?.pid) {
        childPid = child.pid;
        launchedPids.add(child.pid);
      }
      for (let i = 0; i < 30; i++) {
        if (spawnError) {
          throw new Error(`启动「${profileCfg.brand}」专用浏览器失败（${chromeBin}）：${spawnError.message}`);
        }
        await sleep(500);
        if (spawnError) {
          throw new Error(`启动「${profileCfg.brand}」专用浏览器失败（${chromeBin}）：${spawnError.message}`);
        }
        try {
          await version();
          break;
        } catch {
          if (i === 29) throw new Error(`品牌「${profileCfg.brand}」专用 Chrome（端口 ${port}）启动超时`);
        }
      }
      // Something else may have taken the port while ours started: check who answers before using or closing it.
      verified = false;
      assertOwnProfile();
      launchedHere = true;
    }
    try { fsImpl.chmodSync(profileDir, 0o700); } catch {}
    if (foreground) {
      try {
        if (platform === 'win32') {
          const pid = listeningPidWin32(port, execFileSyncImpl);
          if (pid) {
            execFileSyncImpl('powershell.exe', [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `(New-Object -ComObject WScript.Shell).AppActivate(${pid}) | Out-Null`,
            ], { windowsHide: true, stdio: 'ignore', timeout: 3000 });
          }
        } else {
          const pid = execFileSyncImpl('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN']).toString().trim().split('\n')[0];
          if (pid && /^\d+$/.test(pid)) {
            execFileSyncImpl('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
          }
        }
      } catch {
        // Optional foreground bring-up
      }
    }
  }

  function raw(method, params = {}, sessionId, timeoutMs = 180000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeoutMs).unref();
      waiting.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (err) {
        clearTimeout(timer);
        waiting.delete(id);
        reject(err);
      }
    });
  }

  async function doConnect() {
    await launchChrome();
    const v = await version();
    const sock = new WebSocketImpl(v.webSocketDebuggerUrl);
    try {
      await new Promise((resolve, reject) => {
        const failed = () => reject(new Error(`连不上「${profileCfg.brand}」Chrome 调试端口 ${port}`));
        const timer = setTimeout(failed, 5000).unref();
        sock.onopen = () => { clearTimeout(timer); resolve(); };
        sock.onerror = sock.onclose = () => { clearTimeout(timer); failed(); };
      });
    } catch (err) {
      try { sock.close(); } catch {}
      throw err;
    }
    ws = sock;
    ws.onmessage = (ev) => {
      // A malformed or non-JSON frame must never escape this handler: an exception here
      // would abort the listener and leave every in-flight `waiting` promise pending
      // forever, which looks like the whole sidecar freezing.
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;
      if (m.id && waiting.has(m.id)) {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        clearTimeout(w.timer);
        m.error ? w.reject(new Error(m.error.message || String(m.error))) : w.resolve(m.result);
        return;
      }
      // Prevent "Leave site?" modal dialogs from blocking unattended CDP tabs
      if (m.method === 'Page.javascriptDialogOpening' && m.sessionId) {
        raw('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {});
      }
      if (m.method === 'Target.targetDestroyed') {
        const t = byTarget.get(m.params?.targetId);
        if (t) {
          const tabObj = tabs.get(t);
          if (tabObj?.sessionId) sessionToTab.delete(tabObj.sessionId);
          tabs.delete(t);
          byTarget.delete(m.params.targetId);
        }
      }
      if (!m.id && m.method && m.sessionId) {
        const tabId = sessionToTab.get(m.sessionId);
        if (tabId !== undefined) {
          for (const listener of [...eventListeners]) {
            try { listener({ tabId }, m.method, m.params || {}); } catch {}
          }
        }
      }
    };
    ws.onclose = () => resetConnection(sock);
    try {
      await raw('Target.setDiscoverTargets', { discover: true }, undefined, 5000);
    } catch (err) {
      closeConnection();
      throw err;
    }
  }

  function connect() {
    if (connecting) return connecting;
    if (ws && ws.readyState === 1) return Promise.resolve();
    return (connecting = doConnect().finally(() => { connecting = null; }));
  }

  function tabOf(id) {
    const t = tabs.get(id);
    if (!t) throw new Error(`No tab with id: ${id}.`);
    return t;
  }

  async function session(id) {
    const t = tabOf(id);
    if (!t.sessionId) {
      t.sessionId = (await raw('Target.attachToTarget', { targetId: t.targetId, flatten: true }, undefined, 5000)).sessionId;
      sessionToTab.set(t.sessionId, id);
      await raw('Page.enable', {}, t.sessionId, 5000).catch(() => {});
    }
    return t.sessionId;
  }

  const chrome = {
    runtime: { id: `cutloom-sidecar-${profileCfg.key}` },
    scripting: {
      executeScript: async () => {
        throw new Error('专用 Chrome 直连模式下不支持 chrome.scripting');
      },
    },
    tabs: {
      async create({ url, active = false }) {
        await connect();
        const { targetId } = await raw('Target.createTarget', { url: 'about:blank', background: !active }, undefined, 5000);
        const id = nextTab++;
        tabs.set(id, { targetId });
        byTarget.set(targetId, id);
        // [FORK-FIX]: Target.createTarget only confirms the tab exists, even if the site lands on a Chrome error page.
        if (url && url !== 'about:blank') {
          try {
            const sid = await session(id);
            const nav = await raw('Page.navigate', { url }, sid, 15000);
            if (nav.errorText) throw new Error(nav.errorText);
            if (nav.isDownload) throw new Error('地址返回了下载，无法打开网页');
          } catch (err) {
            await chrome.tabs.remove(id);
            throw new Error(`网页打开失败（${err.message}）`);
          }
        }
        return { id, url, windowId: port };
      },
      async get(id) {
        const { targetInfo } = await raw('Target.getTargetInfo', { targetId: tabOf(id).targetId });
        return { id, url: targetInfo.url, title: targetInfo.title, windowId: port };
      },
      async query() {
        return [];
      },
      async update(id, { active } = {}) {
        const t = tabOf(id);
        if (active) await raw('Target.activateTarget', { targetId: t.targetId });
        return { id };
      },
      async remove(ids) {
        for (const id of [].concat(ids)) {
          if (ws?.readyState !== 1) break;
          const t = tabs.get(id);
          if (!t) continue;
          await raw('Target.closeTarget', { targetId: t.targetId }, undefined, 3000).catch(() => {});
        }
      },
    },
    debugger: {
      onDetach: { addListener() {} },
      onEvent: {
        addListener(fn) {
          if (typeof fn === 'function') eventListeners.add(fn);
        },
        removeListener(fn) {
          eventListeners.delete(fn);
        },
      },
      async attach({ tabId }) {
        await session(tabId);
      },
      async detach({ tabId } = {}) {
        if (tabId !== undefined && tabs.has(tabId)) {
          const t = tabs.get(tabId);
          if (t?.sessionId) sessionToTab.delete(t.sessionId);
        }
      },
      async sendCommand({ tabId }, method, params) {
        const sid = await session(tabId);
        return raw(method, params, sid);
      },
    },
    windows: {
      async getAll() {
        return [{ id: port, focused: false }];
      },
      async getCurrent() {
        return { id: port };
      },
      async update() {
        return { id: port };
      },
    },
  };

  async function adoptTargets(re) {
    await connect();
    const { targetInfos } = await raw('Target.getTargets');
    const out = [];
    for (const info of targetInfos || []) {
      if (info.type !== 'page' || !re.test(info.url || '')) continue;
      let id = byTarget.get(info.targetId);
      if (!id) {
        id = nextTab++;
        tabs.set(id, { targetId: info.targetId });
        byTarget.set(info.targetId, id);
      }
      await session(id).catch(() => {});
      out.push(id);
    }
    return out;
  }

  function resetConnection(sock) {
    if (ws !== sock) return;
    ws = null;
    verified = false;
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error('专用 Chrome 连接已断开'));
    }
    waiting.clear();
    tabs.clear();
    byTarget.clear();
    sessionToTab.clear();
  }

  function closeConnection() {
    const sock = ws;
    if (sock) {
      resetConnection(sock);
      try { sock.close(); } catch {}
    }
  }

  /// After an unattended run: quit the Chrome this run started, so its debugging port (full control of the signed-in
  /// sessions for anything on this Mac) doesn't stay open. A Chrome the user opened to sign in is left alone.
  ///
  /// `force: false` also keeps it open while a sign-in window is live (`shouldKeepAlive`): an unattended run that
  /// happens to start the browser while the user is signing in must not close the page under them, which used to
  /// look like "the login page I just opened was replaced by another platform".
  async function shutdownIfLaunched({ force = true, shouldKeepAlive = null } = {}) {
    if (!force && shouldKeepAlive && shouldKeepAlive()) {
      // Leave the browser running for the sign-in; just drop our debugging connection.
      if (childPid) launchedPids.delete(childPid);
      childPid = null;
      launchedHere = false;
      verified = false;
      closeConnection();
      return false;
    }
    if (launchedHere && ws && ws.readyState === 1) {
      await raw('Browser.close').catch(() => {});
    } else if (launchedHere && childPid) {
      // Started, but never connected (an early failure): quit the process we spawned.
      try { process.kill(childPid, 'SIGTERM'); } catch {}
    }
    if (childPid) launchedPids.delete(childPid);
    childPid = null;
    launchedHere = false;
    verified = false;
    closeConnection();
    return true;
  }

  return { profileCfg, launchChrome, adoptTargets, closeConnection, shutdownIfLaunched, chrome };
}

/// The command line of the process listening on `port`, or '' when that can't be told (no lsof/netstat, nothing listening).
export function listeningCommand(port, deps = {}) {
  const platform = deps.platform ?? process.platform;
  const execFileSyncImpl = deps.execFileSync || execFileSync;
  try {
    if (platform === 'win32') {
      const pid = listeningPidWin32(port, execFileSyncImpl);
      if (!pid) return '';
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`;
      return String(execFileSyncImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      }) || '').trim();
    }
    const pid = execFileSyncImpl('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim().split('\n')[0];
    if (!pid) return '';
    return execFileSyncImpl('ps', ['-ww', '-o', 'command=', '-p', pid], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoginPages, loadBuiltInPlatformRules } from './platform-rules.mjs';

export const SIDECAR_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SLUG_TO_CN = {
  bilibili: 'B站',
  xhs: '小红书',
  douyin: '抖音',
  channels: '视频号',
  youtube: 'YouTube',
  x: 'X',
  instagram: 'Instagram',
  tiktok: 'TikTok',
};

export const CN_TO_SLUG = Object.fromEntries(Object.entries(SLUG_TO_CN).map(([slug, cn]) => [cn, slug]));

export const ALL_PLATFORMS = ['bilibili', 'xhs', 'douyin', 'channels', 'youtube', 'x', 'instagram', 'tiktok'];

export const LOGIN_PAGES = buildLoginPages(loadBuiltInPlatformRules());

export function expandHome(p, opts = {}) {
  if (!p) return '';
  const home = opts.homedir ?? os.homedir();
  const pathMod = (opts.platform ?? process.platform) === 'win32' ? path.win32 : path;
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return pathMod.join(home, p.slice(2));
  }
  return p;
}

function normalized(p, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path;
  const out = pathMod.normalize(expandHome(p || '', opts)).replace(/[\\/]+$/, '');
  return platform === 'win32' ? out.toLowerCase() : out;
}

export function supportDefault(supportRoot, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const homedir = opts.homedir ?? os.homedir();
  const pathMod = platform === 'win32' ? path.win32 : path;
  const raw = supportRoot
    || env.INCHWISE_SUPPORT
    || (platform === 'win32'
      ? (env.APPDATA || pathMod.join(env.USERPROFILE || homedir, 'AppData', 'Roaming'))
      : '~/Library/Application Support');
  return expandHome(raw, { platform, homedir });
}

export function defaultSidecarDataDir({ env = process.env, platform = process.platform, rootOverride, config } = {}) {
  const pathMod = platform === 'win32' ? path.win32 : path;
  const dbEnv = String(env.SIDECAR_DB || '').trim();
  if (dbEnv && dbEnv !== ':memory:') {
    return pathMod.dirname(pathMod.resolve(dbEnv));
  }
  if (rootOverride) {
    return pathMod.join(pathMod.resolve(rootOverride), 'sidecar', 'data');
  }
  if (config?.inchwiseRoot) {
    return pathMod.join(pathMod.resolve(config.inchwiseRoot), 'sidecar', 'data');
  }
  return pathMod.join(supportDefault(undefined, { platform, env }), 'Inchwise', 'sidecar', 'data');
}

const MACOS_DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MACOS_EDGE_BIN = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';

export function probeChromeCandidates(opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (platform === 'win32') {
    const p = path.win32;
    const chromeBases = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    const edgeBases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
    return [
      ...chromeBases.map((base) => p.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...edgeBases.map((base) => p.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ];
  }
  if (platform === 'darwin') {
    return [MACOS_DEFAULT_CHROME, MACOS_EDGE_BIN];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge'];
}

export function resolveChromeBin(configuredBin, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const existsSync = opts.existsSync ?? fs.existsSync;
  const homedir = opts.homedir ?? os.homedir();
  const envBin = firstSet(env.INCHWISE_CHROME_BIN, env.CHROME_BIN);
  if (envBin) return expandHome(envBin, { platform, homedir });

  const configured = expandHome(configuredBin || '', { platform, homedir });
  const isStaleMacosDefaultOnWin = platform === 'win32'
    && (configured.startsWith('/Applications/') || /\.app[\\/]Contents[\\/]MacOS[\\/]/i.test(configured))
    && !existsSync(configured);
  if (configured && !isStaleMacosDefaultOnWin) {
    return configured;
  }

  const hit = probeChromeCandidates({ platform, env }).find((cand) => {
    try {
      return Boolean(existsSync(cand));
    } catch {
      return false;
    }
  });
  if (hit) return hit;
  return platform === 'win32' ? '' : MACOS_DEFAULT_CHROME;
}

function locationInfo(oldPath, newPath, kind) {
  const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
  const old = lstat(oldPath);
  const next = lstat(newPath);
  const oldLink = old?.isSymbolicLink();
  const newDir = next?.isDirectory();
  const oldDir = old?.isDirectory();
  if (oldLink) {
    const target = String(fs.readlinkSync(oldPath)).replaceAll('\\', '/');
    const expected = kind === 'main' ? 'Inchwise' : kind === 'budget' ? 'Inchwise/budget' : 'Inchwise/sidecar';
    // The exact relative target the app writes, as DataLocations.swift checks it: both sides must agree.
    if (target === expected) {
      return { path: newPath, conflict: false };
    }
    return { path: newPath, conflict: true };
  }
  if (oldDir && !next) return { path: oldPath, conflict: false };
  if (!old && newDir) return { path: newPath, conflict: false };
  if (!old && !next) return { path: newPath, conflict: false };
  if (oldDir && newDir) {
    if (kind === 'main') {
      const oldState = lstat(path.join(oldPath, 'state.json'))?.isFile() === true;
      const newState = lstat(path.join(newPath, 'state.json'))?.isFile() === true;
      if (oldState !== newState) return { path: oldState ? oldPath : newPath, conflict: true };
    }
    return { path: oldPath, conflict: true };
  }
  return { path: oldPath, conflict: true };
}

export function resolveDataRoot(supportRoot = supportDefault()) {
  const support = supportDefault(supportRoot);
  return locationInfo(path.join(support, 'MediaWorkbench'), path.join(support, 'Inchwise'), 'main').path;
}

/// Budget and profiles live inside Inchwise only while it is a real folder, as DataLocations.swift decides: if
/// Inchwise is a link (or a file), keep an unmoved old folder and otherwise report a conflict, never a path that
/// follows the link out of Application Support. null when Inchwise is a real folder or absent.
function outsideInchwise(support, legacyRoot, oldPath) {
  let parent = null;
  try { parent = fs.lstatSync(path.join(support, 'Inchwise')); } catch { return null; }
  if (parent.isDirectory()) return null;
  let legacy = null;
  try { legacy = fs.lstatSync(legacyRoot); } catch {}
  return { path: oldPath, conflict: !legacy?.isDirectory() };
}

export function resolveBudgetRoot(supportRoot = supportDefault()) {
  const support = supportDefault(supportRoot);
  const oldPath = path.join(support, 'CutLoomBudget');
  return (outsideInchwise(support, oldPath, oldPath) || locationInfo(oldPath, path.join(support, 'Inchwise', 'budget'), 'budget')).path;
}

export function resolveProfileDir(key, supportRoot = supportDefault()) {
  return resolveProfileLocation(key, supportRoot).path;
}

export function resolveProfileLocation(key, supportRoot = supportDefault()) {
  const support = supportDefault(supportRoot);
  const outside = outsideInchwise(support, path.join(support, 'CutLoomSidecar'), path.join(support, 'CutLoomSidecar', 'profiles', key));
  if (outside) return outside;
  try {
    const legacyRoot = path.join(support, 'CutLoomSidecar');
    if (
      fs.lstatSync(legacyRoot).isSymbolicLink() &&
      String(fs.readlinkSync(legacyRoot)).replaceAll('\\', '/') === 'Inchwise/sidecar'
    ) {
      return { path: path.join(support, 'Inchwise', 'sidecar', 'profiles', key), conflict: false };
    }
  } catch {}
  return locationInfo(path.join(support, 'CutLoomSidecar', 'profiles', key), path.join(support, 'Inchwise', 'sidecar', 'profiles', key), 'sidecar');
}

export function isExecutableFile(file, opts = {}) {
  if (!file) return false;
  const platform = opts.platform ?? process.platform;
  const fsImpl = opts.fs ?? fs;
  try {
    const st = fsImpl.statSync(file);
    if (!st.isFile()) return false;
    if (platform === 'win32') return true;
    fsImpl.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveInchwiseBin(configuredBin, projectDir = path.resolve(SIDECAR_ROOT, '..'), opts = {}) {
  const platform = opts.platform ?? process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path;
  const distDirs = ['dist-next', 'dist'].map((dir) => pathMod.join(projectDir, dir));
  const configured = expandHome(configuredBin, { platform, homedir: opts.homedir });

  if (platform === 'win32') {
    const winBins = [
      ...distDirs.flatMap((dir) => ['Inchwise.exe', 'inchwise-desktop.exe'].map((exe) => pathMod.join(dir, exe))),
      pathMod.join(projectDir, 'desktop', 'src-tauri', 'target', 'release', 'inchwise-desktop.exe'),
      pathMod.join(projectDir, 'desktop', 'src-tauri', 'target', 'debug', 'inchwise-desktop.exe'),
    ];
    const staleWinBuild = configured
      && !isExecutableFile(configured, opts)
      && (WIN_BUILD_PATH.test(pathMod.resolve(configured)) || BUILD_PATH.test(configured.replaceAll('\\', '/')));
    if (configured && !staleWinBuild) return configured;
    return winBins.find((f) => isExecutableFile(f, opts)) || winBins[0];
  }

  const currentBins = distDirs.map((dir) => pathMod.join(dir, 'Inchwise.app', 'Contents', 'MacOS', 'Inchwise'));
  // CutLoom.app holding either executable name: builds from before the bundle was renamed Inchwise.app.
  const legacyBins = distDirs.flatMap((dir) => ['CutLoom', 'Inchwise'].map((exe) => pathMod.join(dir, 'CutLoom.app', 'Contents', 'MacOS', exe)));
  const tauriBins = ['release', 'debug'].map((mode) => pathMod.join(projectDir, 'desktop', 'src-tauri', 'target', mode, 'inchwise-desktop'));
  // Existing config files may still contain the former bundled default, or a build path left behind when the
  // project folder was renamed (media-workbench → inchwise). Both mean "the build in this project", so look again.
  const staleBuild = configured && !isExecutableFile(configured, opts) && BUILD_PATH.test(pathMod.resolve(configured));
  if (configured && !staleBuild && !legacyBins.includes(pathMod.resolve(configured))) return configured;
  return [...currentBins, ...legacyBins, ...tauriBins].find((f) => isExecutableFile(f, opts)) || currentBins[0];
}

// An app build this project writes: …/dist[-next]/{Inchwise,CutLoom}.app/Contents/MacOS/{Inchwise,CutLoom}.
const BUILD_PATH = /\/dist(-next)?\/(Inchwise|CutLoom)\.app\/Contents\/MacOS\/(Inchwise|CutLoom)$/;
const WIN_BUILD_PATH = /([\\/]dist(-next)?[\\/](Inchwise|inchwise-desktop)\.exe|[\\/]target[\\/](release|debug)[\\/]inchwise-desktop\.exe)$/i;

// Settings and variables were named after CutLoom before 3.0; the new name wins and the old one still works.
const firstSet = (...values) => values.find((v) => typeof v === 'string' && v.trim() !== '') || '';

export function brandProfileKey(brand, existingProfiles = {}) {
  const used = existingProfiles instanceof Set
    ? existingProfiles
    : new Set(Object.values(existingProfiles || {}).map((p) => (typeof p === 'string' ? p : p?.key)).filter(Boolean));
  const trimmed = String(brand || '').trim();
  if (trimmed === '墨点实验室' && !used.has('modian')) return 'modian';
  if ((trimmed === '莫扬' || trimmed === '莫扬Moyang') && !used.has('moyang')) return 'moyang';

  const slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const hash8 = crypto.createHash('sha256').update(trimmed || 'brand', 'utf8').digest('hex').slice(0, 8);
  const pureASCII = /^[A-Za-z0-9 _-]+$/.test(trimmed);

  let base;
  if (pureASCII && slug.length >= 1 && slug.length <= 40) {
    base = slug;
  } else if (slug.length >= 1) {
    base = `${slug.slice(0, 31).replace(/-+$/g, '')}-${hash8}`;
  } else {
    base = `brand-${hash8}`;
  }
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const suffix = `-${i}`;
    const candidate = `${base.slice(0, 40 - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `brand-${hash8}`;
}

export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ host, port, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

export async function allocateFreePort(usedPorts = new Set(), startPort = 9335) {
  const taken = new Set([9333, 9334, ...[...usedPorts].map(Number)]);
  let port = Math.max(9335, Number(startPort) || 9335);
  while (port < 65535) {
    if (!taken.has(port) && await isPortFree(port)) return port;
    port += 1;
  }
  throw new Error('没有可用的 Chrome 调试端口（9335+）');
}

function nextSyncPort(usedPorts, startPort = 9335) {
  let port = Math.max(9335, Number(startPort) || 9335);
  while (usedPorts.has(port) || port === 9333 || port === 9334) port += 1;
  return port;
}

function readJsonFile(filePath) {
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(rawText);
  } catch (err) {
    // A bare `Unexpected token } in JSON at position 812` tells nobody which file to go fix.
    throw new Error(`配置文件不是合法的 JSON：${filePath}（${err && err.message ? err.message : err}）`);
  }
}

export function loadConfig(configPath = process.env.SIDECAR_CONFIG, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const existsSync = options.existsSync ?? fs.existsSync;
  const pathMod = platform === 'win32' ? path.win32 : path;

  const candidates = [
    configPath,
    path.join(SIDECAR_ROOT, 'config.json'),
    path.join(SIDECAR_ROOT, 'config.example.json'),
  ].filter(Boolean);

  let raw = {};
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      raw = readJsonFile(p);
      break;
    }
  }

  const pluginDir = expandHome(env.SIDECAR_PLUGIN_DIR || raw.pluginDir || '', { platform, homedir });
  const inchwiseBin = expandHome(firstSet(env.INCHWISE_BIN, env.CUTLOOM_BIN), { platform, homedir })
    || resolveInchwiseBin(firstSet(raw.inchwiseBin, raw.cutloomBin), undefined, { platform, homedir });
  const supportRoot = supportDefault(options.supportRoot, { platform, env, homedir });
  const configuredRoot = expandHome(firstSet(env.INCHWISE_ROOT, env.CUTLOOM_ROOT, raw.inchwiseRoot, raw.cutloomRoot), { platform, homedir });
  const oldRoot = pathMod.join(supportRoot, 'MediaWorkbench');
  const newRoot = pathMod.join(supportRoot, 'Inchwise');
  const normOpts = { platform, homedir };
  const inchwiseRoot = !configuredRoot
    || [oldRoot, newRoot].map((p) => normalized(p, normOpts)).includes(normalized(configuredRoot, normOpts))
    ? '' : configuredRoot;

  const rawProfiles = raw.profiles || {};
  const profiles = {};
  const usedKeys = new Set(Object.values(rawProfiles).map((e) => e?.key).filter(Boolean));
  const usedPorts = new Set([9333, 9334, ...Object.values(rawProfiles).map((e) => Number(e?.chromePort)).filter((n) => n > 0)]);
  const assignedKeys = new Set();
  const assignedPorts = new Set();
  for (const [brand, entry] of Object.entries(rawProfiles)) {
    let key = entry?.key;
    if (!key) {
      if ((brand === '莫扬' || brand === '莫扬Moyang') && !assignedKeys.has('moyang') && !usedKeys.has('moyang')) {
        key = 'moyang';
      } else if (brand === '墨点实验室' && !assignedKeys.has('modian') && !usedKeys.has('modian')) {
        key = 'modian';
      } else {
        key = brandProfileKey(brand, new Set([...usedKeys, ...assignedKeys]));
      }
    }
    assignedKeys.add(key);

    let chromePort = Number(entry?.chromePort || 0);
    if (!chromePort) {
      if (key === 'moyang' && !assignedPorts.has(9334)) chromePort = 9334;
      else if (key === 'modian' && !assignedPorts.has(9333)) chromePort = 9333;
      else chromePort = nextSyncPort(new Set([...usedPorts, ...assignedPorts]));
    }
    assignedPorts.add(chromePort);

    const configuredProfile = expandHome(entry?.userDataDir || '', { platform, homedir });
    const oldProfile = pathMod.join(supportRoot, 'CutLoomSidecar', 'profiles', key);
    const newProfile = pathMod.join(supportRoot, 'Inchwise', 'sidecar', 'profiles', key);
    const defaultOldProfile = pathMod.join(homedir, 'Library', 'Application Support', 'CutLoomSidecar', 'profiles', key);
    const defaultNewProfile = pathMod.join(homedir, 'Library', 'Application Support', 'Inchwise', 'sidecar', 'profiles', key);
    const winDefaultSupport = expandHome(env.APPDATA || path.win32.join(env.USERPROFILE || homedir, 'AppData', 'Roaming'), {
      platform: 'win32',
      homedir,
    });
    const defaultWinOldProfile = path.win32.join(winDefaultSupport, 'CutLoomSidecar', 'profiles', key);
    const defaultWinNewProfile = path.win32.join(winDefaultSupport, 'Inchwise', 'sidecar', 'profiles', key);
    const resolvedDefaultProfile = platform === 'win32'
      ? pathMod.join(supportRoot, 'Inchwise', 'sidecar', 'profiles', key)
      : resolveProfileDir(key, supportRoot);
    const defaultProfileCandidates = [oldProfile, newProfile, defaultOldProfile, defaultNewProfile];
    if (platform === 'win32') {
      defaultProfileCandidates.push(defaultWinOldProfile, defaultWinNewProfile);
    }
    const userDataDir = !configuredProfile
      || defaultProfileCandidates
        .map((p) => normalized(p, normOpts))
        .includes(normalized(configuredProfile, normOpts))
      ? resolvedDefaultProfile : configuredProfile;
    profiles[brand] = {
      brand,
      key,
      chromePort,
      userDataDir,
      xHandle: entry?.xHandle || '',
    };
  }
  // The two built-in browsers, unless a profile already uses that browser under its own name (积微 calls the
  // second brand 「莫扬Moyang」); a second entry on the same port and folder would fight the first one.
  const builtIns = [['墨点实验室', 'modian', 9333], ['莫扬Moyang', 'moyang', 9334]];
  for (const [brand, key, chromePort] of builtIns) {
    if (profiles[brand] || Object.values(profiles).some((p) => p.key === key)) continue;
    const resolvedBuiltIn = platform === 'win32'
      ? pathMod.join(supportRoot, 'Inchwise', 'sidecar', 'profiles', key)
      : resolveProfileDir(key, supportRoot);
    profiles[brand] = {
      brand,
      key,
      chromePort,
      userDataDir: resolvedBuiltIn,
      xHandle: '',
    };
  }

  return {
    ...raw,
    driver: env.SIDECAR_DRIVER || raw.driver || 'direct',
    pluginDir,
    inchwiseBin,
    inchwiseRoot,
    chromeBin: resolveChromeBin(raw.chromeBin, { platform, env, existsSync, homedir }),
    defaultBrand: raw.defaultBrand || Object.keys(profiles)[0] || 'default',
    profiles,
    batches: raw.batches || [['bilibili', 'douyin'], ['xhs', 'channels'], ['youtube', 'x', 'instagram', 'tiktok']],
    keepAlive: raw.keepAlive || ['channels', 'bilibili'],
    keepAliveMinutes: Number(raw.keepAliveMinutes || 60),
    sampleHours: Number(raw.sampleHours || 6),
    feishuWebhook: env.FEISHU_WEBHOOK || raw.feishuWebhook || '',
    web: {
      host: '0.0.0.0',
      port: 8787,
      widgetToken: '',
      owner: 'Inchwise',
      avatar: '',
      tunnelEnabled: false,
      ...(raw.web || {}),
      name: raw.web?.name && raw.web.name !== 'CutLoom' ? raw.web.name : '积微',
    },
  };
}

/// Names the browsers went by before: an episode or a command that still says 「莫扬」 means the 莫扬Moyang browser.
const LEGACY_KEYS = { 莫扬: 'moyang', 莫扬Moyang: 'moyang' };

function findExactBrandProfile(brand, config) {
  const clean = String(brand || '').trim();
  if (!clean) return null;
  if (config.profiles[clean]) return config.profiles[clean];
  const all = Object.values(config.profiles || {});
  const target = clean.toLowerCase();
  const byFolded = all.find((p) => String(p.brand || '').trim().toLowerCase() === target);
  if (byFolded) return byFolded;
  const byKey = all.find((p) => String(p.key || '').trim().toLowerCase() === target);
  if (byKey) return byKey;
  if (clean === '莫扬' || clean === '莫扬Moyang') {
    return all.find((p) => p.key === 'moyang' || p.brand === '莫扬' || p.brand === '莫扬Moyang') || null;
  }
  return null;
}

export function resolveBrandProfile(brandOrKey, config) {
  const clean = (brandOrKey || '').trim() || config.defaultBrand || Object.keys(config.profiles || {})[0] || '';
  if (config.profiles[clean]) return config.profiles[clean];
  const all = Object.values(config.profiles);
  const target = clean.toLowerCase();
  const byFolded = all.find((p) => String(p.brand || '').trim().toLowerCase() === target);
  if (byFolded) return byFolded;
  const byKey = all.find((p) => String(p.key || '').trim().toLowerCase() === target)
    || (LEGACY_KEYS[clean] && all.find((p) => p.key === LEGACY_KEYS[clean]));
  if (byKey) return byKey;
  // Part of a name only when it points at one browser: 「莫扬」 shouldn't pick 「莫扬工作室」 because it's listed first.
  const partial = all.filter((p) => p.brand.includes(clean));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) throw new Error(`「${clean}」能对上多个品牌 Chrome Profile：${partial.map((p) => p.brand).join(' / ')}，请写全名`);
  throw new Error(`未找到品牌 Chrome Profile 配置：${clean}（可选：${Object.keys(config.profiles).join(' / ')}）`);
}

/// Whether a stored brand name (an episode's, possibly from before a rename) is the same browser as `profile`.
export function sameBrowser(brandName, profile, config) {
  if (!brandName || brandName === profile.brand) return true;
  try { return resolveBrandProfile(brandName, config).key === profile.key; } catch { return false; }
}

const configWriteQueues = new Map();

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function withConfigFileLock(configPath, fn) {
  const resolved = path.resolve(configPath);
  const previous = configWriteQueues.get(resolved) || Promise.resolve();
  let releaseQueue;
  const current = new Promise((resolve) => {
    releaseQueue = resolve;
  });
  const tail = previous.catch(() => {}).then(() => current);
  configWriteQueues.set(resolved, tail);

  await previous.catch(() => {});
  const lockPath = `${resolved}.lock`;
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const deadline = Date.now() + 10_000;
  let lockFd = null;
  try {
    while (lockFd === null) {
      try {
        lockFd = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeFileSync(lockFd, `${process.pid}\n`, 'utf8');
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(lockPath);
          const rawPid = Number(fs.readFileSync(lockPath, 'utf8').trim());
          const stale = (Date.now() - stat.mtimeMs > 30_000) || (rawPid > 0 && !isPidAlive(rawPid));
          if (stale) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // Lock disappeared or is being rotated; retry.
        }
        if (Date.now() >= deadline) {
          throw new Error(`等待配置文件锁超时：${lockPath}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    }
    return await fn();
  } finally {
    if (lockFd !== null) {
      try { fs.closeSync(lockFd); } catch {}
      try { fs.unlinkSync(lockPath); } catch {}
    }
    releaseQueue();
    if (configWriteQueues.get(resolved) === tail) {
      configWriteQueues.delete(resolved);
    }
  }
}

export async function ensureBrandProfile(brand, options = {}) {
  const cleanBrand = String(brand || '').trim();
  if (!cleanBrand) throw new Error('品牌名不能为空');
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const existsSync = options.existsSync ?? fs.existsSync;
  const configPath = options.configPath || env.SIDECAR_CONFIG || path.join(SIDECAR_ROOT, 'config.json');
  const supportRoot = options.supportRoot;
  const loadOpts = { supportRoot, platform, env, homedir, existsSync };

  return withConfigFileLock(configPath, async () => {
    const cfg = loadConfig(configPath, loadOpts);
    const existing = findExactBrandProfile(cleanBrand, cfg);
    if (existing) {
      return { config: cfg, profile: existing, created: false, configPath };
    }

    let raw = {};
    const fallbackSource = fs.existsSync(configPath) ? configPath : path.join(SIDECAR_ROOT, 'config.example.json');
    if (fs.existsSync(fallbackSource)) {
      raw = readJsonFile(fallbackSource);
    }
    const rawProfiles = (raw.profiles && typeof raw.profiles === 'object') ? { ...raw.profiles } : {};
    const usedKeys = new Set(Object.values(cfg.profiles).map((p) => p.key));
    const usedPorts = new Set(Object.values(cfg.profiles).map((p) => Number(p.chromePort)));
    const key = brandProfileKey(cleanBrand, usedKeys);
    const chromePort = await allocateFreePort(usedPorts, options.startPort ?? 9335);
    const defaultUserDataDir = platform === 'win32'
      ? path.win32.join(supportDefault(undefined, { platform: 'win32', env, homedir }), 'Inchwise', 'sidecar', 'profiles', key)
      : `~/Library/Application Support/Inchwise/sidecar/profiles/${key}`;
    rawProfiles[cleanBrand] = {
      key,
      chromePort,
      userDataDir: defaultUserDataDir,
      xHandle: '',
    };
    raw.profiles = rawProfiles;
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const tmpFile = `${configPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
    fs.writeFileSync(tmpFile, `${JSON.stringify(raw, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(tmpFile, 0o600);
    fs.renameSync(tmpFile, configPath);

    const reloaded = loadConfig(configPath, loadOpts);
    return { config: reloaded, profile: resolveBrandProfile(cleanBrand, reloaded), created: true, configPath };
  });
}

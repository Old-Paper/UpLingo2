import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  commandMatchesProfileDir,
  createChromeShim,
  listeningCommand,
  parseWindowsNetstatPid,
} from '../src/chrome-shim.mjs';
import {
  SIDECAR_ROOT,
  ensureBrandProfile,
  expandHome,
  loadConfig,
  probeChromeCandidates,
  resolveChromeBin,
  resolveInchwiseBin,
  supportDefault,
} from '../src/config.mjs';
import { ChromeDriver } from '../src/driver.mjs';
import { defaultThumbCacheDir, imageMime, makeThumbnailJPEG } from '../src/widget-server.mjs';

test('resolveChromeBin probes Windows Chrome then Edge, honors env overrides, and ignores stale macOS path', () => {
  const winEnv = {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\Public\\AppData\\Local',
  };
  const chromePF = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const chromeLocal = 'C:\\Users\\Public\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
  const edgePF86 = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const edgeLocal = 'C:\\Users\\Public\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe';

  // 1. Prefers Chrome in ProgramFiles over ProgramFiles(x86)/LOCALAPPDATA/Edge
  assert.equal(
    resolveChromeBin('', {
      platform: 'win32',
      env: winEnv,
      existsSync: (p) => [chromePF, chromeLocal, edgePF86].includes(p),
    }),
    chromePF,
  );

  // 2. Falls back to Microsoft Edge (msedge.exe) when Chrome is absent
  assert.equal(
    resolveChromeBin('', {
      platform: 'win32',
      env: winEnv,
      existsSync: (p) => [edgePF86, edgeLocal].includes(p),
    }),
    edgePF86,
  );

  // 3. Stale macOS default (Chrome or Edge .app) from config is ignored on win32 -> probes Windows Edge/Chrome
  assert.equal(
    resolveChromeBin('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', {
      platform: 'win32',
      env: winEnv,
      existsSync: (p) => p === edgeLocal,
    }),
    edgeLocal,
  );
  assert.equal(
    resolveChromeBin('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', {
      platform: 'win32',
      env: winEnv,
      existsSync: (p) => p === chromePF,
    }),
    chromePF,
  );
  assert.equal(
    resolveChromeBin('~/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', {
      platform: 'win32',
      env: winEnv,
      homedir: 'C:\\Users\\Default User',
      existsSync: (p) => p === edgeLocal,
    }),
    edgeLocal,
  );

  // 4. Explicit custom configured path is preserved (e.g., nonexistent test fixture)
  assert.equal(
    resolveChromeBin('D:\\CustomBrowser\\chrome.exe', {
      platform: 'win32',
      env: winEnv,
      existsSync: () => false,
    }),
    'D:\\CustomBrowser\\chrome.exe',
  );

  // 5. Env override precedence: INCHWISE_CHROME_BIN > CHROME_BIN > configured
  assert.equal(
    resolveChromeBin('D:\\Custom\\chrome.exe', {
      platform: 'win32',
      env: { ...winEnv, CHROME_BIN: 'E:\\Env\\chrome.exe', INCHWISE_CHROME_BIN: 'F:\\Inch\\msedge.exe' },
      existsSync: () => false,
    }),
    'F:\\Inch\\msedge.exe',
  );

  // 6. Empty string + clear candidate list when nothing exists on win32
  assert.equal(
    resolveChromeBin('', {
      platform: 'win32',
      env: winEnv,
      existsSync: () => false,
    }),
    '',
  );
  assert.ok(probeChromeCandidates({ platform: 'win32', env: winEnv }).some((c) => c.endsWith('msedge.exe')));
});

test('supportDefault, expandHome, resolveInchwiseBin, and loadConfig handle win32 APPDATA and case-insensitive paths', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-cfg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const winEnv = {
    APPDATA: 'C:\\Users\\Default User\\AppData\\Roaming',
    USERPROFILE: 'C:\\Users\\Default User',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\Default User\\AppData\\Local',
  };

  assert.equal(expandHome('~\\AppData\\Roaming', { platform: 'win32', homedir: 'C:\\Users\\Default User' }), 'C:\\Users\\Default User\\AppData\\Roaming');
  assert.equal(supportDefault(undefined, { platform: 'win32', env: winEnv }), 'C:\\Users\\Default User\\AppData\\Roaming');
  assert.equal(
    supportDefault(undefined, { platform: 'win32', env: { ...winEnv, INCHWISE_SUPPORT: 'D:\\CustomSupport' } }),
    'D:\\CustomSupport',
  );

  const cfgPath = path.join(dir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    chromeBin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    inchwiseRoot: 'c:\\users\\default user\\appdata\\roaming\\inchwise\\',
    profiles: {
      墨点实验室: {
        key: 'modian',
        chromePort: 9333,
        userDataDir: '~/Library/Application Support/Inchwise/sidecar/profiles/modian',
      },
      自定义空间: {
        key: 'custom-space',
        chromePort: 9338,
        userDataDir: 'D:\\Profiles\\Custom Space',
      },
    },
  }));

  const loaded = loadConfig(cfgPath, {
    platform: 'win32',
    env: winEnv,
    homedir: 'C:\\Users\\Default User',
    existsSync: (p) => p === 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  });
  assert.equal(loaded.inchwiseRoot, '');
  assert.equal(
    loaded.profiles['墨点实验室'].userDataDir,
    'C:\\Users\\Default User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\modian',
  );
  assert.equal(loaded.profiles['自定义空间'].userDataDir, 'D:\\Profiles\\Custom Space');
  assert.equal(loaded.chromeBin, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');

  // Windows executable resolution
  assert.match(resolveInchwiseBin('', 'D:\\Repo\\inchwise', { platform: 'win32' }), /Inchwise\.exe$/);
});

test('parseWindowsNetstatPid and win32 listeningCommand inspect TCP port safely', () => {
  const sample = [
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:9333           0.0.0.0:0              LISTENING       4444',
    '  TCP    127.0.0.1:9333         127.0.0.1:51234        ESTABLISHED     8888',
    '  TCP    127.0.0.1:9333         0.0.0.0:0              LISTENING       1234',
    '  TCP    127.0.0.1:9334         0.0.0.0:0              LISTENING       0',
  ].join('\r\n');
  assert.equal(parseWindowsNetstatPid(sample, 9333), '1234');
  assert.equal(parseWindowsNetstatPid(sample, 9334), '');
  assert.equal(parseWindowsNetstatPid(sample, 9999), '');

  const calls = [];
  const cmd = listeningCommand(9333, {
    platform: 'win32',
    execFileSync: (bin, args, opts) => {
      calls.push({ bin, args, opts });
      if (bin === 'netstat') return sample;
      if (bin === 'powershell.exe') {
        return '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--user-data-dir=C:\\Users\\Default User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\modian" --remote-debugging-port=9333\r\n';
      }
      throw new Error(`unexpected binary: ${bin}`);
    },
  });
  assert.match(cmd, /--user-data-dir=C:\\Users\\Default User/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].bin, 'netstat');
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[1].bin, 'powershell.exe');
  assert.equal(calls[1].opts.windowsHide, true);
  assert.ok(!calls.some((c) => c.bin === 'lsof' || c.bin === 'ps' || c.bin === 'osascript'));
});

test('createChromeShim win32 handles quoted spaces, rejects prefix collisions, scrubs secrets, and never runs osascript', async () => {
  const profileDir = 'C:\\Users\\Default User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\modian';
  const desktopEnv = {
    SystemDrive: 'C:',
    ALLUSERSPROFILE: 'C:\\ProgramData',
    PUBLIC: 'C:\\Users\\Public',
    USERNAME: 'Default User',
    USERDOMAIN: 'EXAMPLE',
    COMPUTERNAME: 'DESKTOP',
  };
  const winEnv = {
    ...desktopEnv,
    APPDATA: 'C:\\Users\\Default User\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\Default User\\AppData\\Local',
    SystemRoot: 'C:\\Windows',
    TEMP: 'C:\\Users\\Default User\\AppData\\Local\\Temp',
    ProgramFiles: 'C:\\Program Files',
    FEISHU_WEBHOOK: 'https://secret.invalid/hook',
    MONID_API_KEY: 'monid_secret_test',
    TIKHUB_API_KEY: 'tikhub_secret_test',
  };
  const okFetch = async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1:9333/x' }) });
  const quietFs = { mkdirSync() {}, chmodSync() {}, existsSync: () => true };

  // 1. Quoted --user-data-dir with spaces matches; prefix collision (-old) is rejected
  const quotedCmd = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--user-data-dir=${profileDir}" --remote-debugging-port=9333`;
  const innerQuotedCmd = `chrome.exe --user-data-dir="${profileDir}" --remote-debugging-port=9333`;
  const prefixCollisionCmd = `chrome.exe --user-data-dir="${profileDir}-old" --remote-debugging-port=9333`;

  await createChromeShim(
    { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Chrome\\chrome.exe' },
    { platform: 'win32', env: winEnv, fetch: okFetch, fs: quietFs, processCommand: () => quotedCmd },
  ).launchChrome();

  await createChromeShim(
    { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Chrome\\chrome.exe' },
    { platform: 'win32', env: winEnv, fetch: okFetch, fs: quietFs, processCommand: () => innerQuotedCmd },
  ).launchChrome();

  await assert.rejects(
    createChromeShim(
      { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Chrome\\chrome.exe' },
      { platform: 'win32', env: winEnv, fetch: okFetch, fs: quietFs, processCommand: () => prefixCollisionCmd },
    ).launchChrome(),
    /不是「墨点实验室」的专用 Chrome/,
  );

  // 2. Launch + foreground activation on win32 scrubs keys, preserves SystemRoot/LOCALAPPDATA/TEMP, and uses WScript.Shell (not osascript/lsof)
  let fetchCalls = 0;
  let capturedEnv = null;
  let unreferenced = false;
  const execCalls = [];
  await createChromeShim(
    { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Chrome\\chrome.exe' },
    {
      platform: 'win32',
      env: winEnv,
      fs: quietFs,
      fetch: async () => (fetchCalls++ === 0 ? Promise.reject(new Error('down')) : okFetch()),
      spawn: (_bin, _args, opts) => {
        assert.equal(opts.detached, true);
        assert.equal(opts.stdio, 'ignore');
        assert.equal(opts.windowsHide, false);
        capturedEnv = opts.env;
        return { unref() { unreferenced = true; }, on() {} };
      },
      execFileSync: (bin, args, opts) => {
        execCalls.push({ bin, args, opts });
        if (bin === 'netstat') return '  TCP 127.0.0.1:9333 0.0.0.0:0 LISTENING 2468\r\n';
        if (bin === 'powershell.exe' && String(args.join(' ')).includes('Win32_Process')) {
          return quotedCmd;
        }
        return '';
      },
    },
  ).launchChrome({ foreground: true });

  assert.ok(unreferenced);
  for (const [key, value] of Object.entries(desktopEnv)) assert.equal(capturedEnv[key], value);
  assert.equal(capturedEnv.SystemRoot, 'C:\\Windows');
  assert.equal(capturedEnv.LOCALAPPDATA, winEnv.LOCALAPPDATA);
  assert.equal(capturedEnv.TEMP, winEnv.TEMP);
  assert.equal(capturedEnv.FEISHU_WEBHOOK, undefined);
  assert.equal(capturedEnv.MONID_API_KEY, undefined);
  assert.equal(capturedEnv.TIKHUB_API_KEY, undefined);
  assert.ok(!execCalls.some((c) => c.bin === 'lsof' || c.bin === 'osascript'));
  assert.ok(execCalls.some((c) => c.bin === 'powershell.exe' && String(c.args.join(' ')).includes('AppActivate')));

  // 3. Missing chromeBin or spawn ENOENT fails fast (< 1500ms) with clear message
  const startMissing = Date.now();
  await assert.rejects(
    createChromeShim(
      { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: '' },
      {
        platform: 'win32',
        env: winEnv,
        fs: { ...quietFs, existsSync: () => false },
        existsSync: () => false,
        fetch: async () => { throw new Error('down'); },
      },
    ).launchChrome(),
    /msedge\.exe/,
  );
  assert.ok(Date.now() - startMissing < 1500);

  const startEnoent = Date.now();
  await assert.rejects(
    createChromeShim(
      { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Missing\\chrome.exe' },
      {
        platform: 'win32',
        env: winEnv,
        fs: quietFs,
        fetch: async () => { throw new Error('down'); },
        spawn: () => {
          const emitter = new EventEmitter();
          emitter.unref = () => {};
          queueMicrotask(() => emitter.emit('error', Object.assign(new Error('spawn C:\\Missing\\chrome.exe ENOENT'), { code: 'ENOENT' })));
          return emitter;
        },
      },
    ).launchChrome(),
    /ENOENT/,
  );
  assert.ok(Date.now() - startEnoent < 1500);
});

test('makeThumbnailJPEG supports win32 System.Drawing / ffmpeg fallback and cleans invalid temp files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-thumb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cacheDir = path.join(dir, 'thumbs');
  const pngPath = path.join(dir, 'cover.png');
  const validPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADElEQVQYV2NkYGD4DwABBAEAf4lX2gAAAABJRU5ErkJggg==';
  fs.writeFileSync(pngPath, Buffer.from(validPngB64, 'base64'));
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

  // 1. Simulated win32 invokes powershell.exe with safe env vars and writes valid JPEG
  let psEnv = null;
  let psOpts = null;
  const thumbOut = makeThumbnailJPEG(pngPath, 320, cacheDir, {
    platform: 'win32',
    execFileSync: (bin, _args, opts) => {
      assert.equal(bin, 'powershell.exe');
      psEnv = opts.env;
      psOpts = opts;
      fs.writeFileSync(opts.env.INCHWISE_THUMB_OUT, fakeJpeg);
    },
  });
  assert.ok(thumbOut && fs.existsSync(thumbOut));
  assert.equal(psOpts.windowsHide, true);
  assert.equal(psEnv.INCHWISE_THUMB_SRC, pngPath);
  assert.equal(psEnv.INCHWISE_THUMB_MAXW, '320');
  assert.equal(imageMime(fs.readFileSync(thumbOut)), 'image/jpeg');

  // 2. Rejects non-JPEG temp output and leaves no temp file behind
  const pngPath2 = path.join(dir, 'spoof.png');
  fs.writeFileSync(pngPath2, Buffer.from(validPngB64, 'base64'));
  const badCacheDir = path.join(dir, 'thumbs-bad');
  const badOut = makeThumbnailJPEG(pngPath2, 320, badCacheDir, {
    platform: 'win32',
    execFileSync: (_bin, _args, opts) => {
      if (opts?.env?.INCHWISE_THUMB_OUT) {
        fs.writeFileSync(opts.env.INCHWISE_THUMB_OUT, Buffer.from('not-a-jpeg'));
      }
    },
  });
  assert.equal(badOut, null);
  assert.deepEqual(fs.readdirSync(badCacheDir), []);

  // 3. Unconvertible .webp returns null cleanly when ffmpeg is missing
  const webpPath = path.join(dir, 'cover.webp');
  fs.writeFileSync(webpPath, Buffer.from('RIFF....WEBP', 'utf8'));
  const webpOut = makeThumbnailJPEG(webpPath, 320, path.join(dir, 'thumbs-webp'), {
    platform: 'win32',
    execFileSync: () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  });
  assert.equal(webpOut, null);

  // 4. Live System.Drawing test when running on real win32 (e.g., win5090)
  if (process.platform === 'win32') {
    const liveThumb = makeThumbnailJPEG(pngPath, 240, path.join(dir, 'thumbs-live'));
    assert.ok(liveThumb && fs.existsSync(liveThumb));
    assert.equal(imageMime(fs.readFileSync(liveThumb)), 'image/jpeg');
  }
});

test('ChromeDriver.loadPlugin falls back to built-in chrome.debugger Runtime.evaluate when pluginDir is absent', async () => {
  const sent = [];
  const driver = new ChromeDriver(
    { pluginDir: path.join(os.tmpdir(), 'definitely-missing-plugin-dir') },
    { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: '/tmp/modian' },
    {
      shim: {
        chrome: {
          debugger: {
            async sendCommand(target, method, params) {
              sent.push({ target, method, params });
              return { result: { value: { ok: 42 } } };
            },
          },
        },
        closeConnection() {},
      },
    },
  );
  const value = await driver.evaluate(99, '1 + 41');
  assert.deepEqual(value, { ok: 42 });
  assert.equal(sent[0].method, 'Runtime.evaluate');
  assert.equal(sent[0].target.tabId, 99);
});

test('commandMatchesProfileDir handles win32 forward slashes, trailing slashes, and space-separated args while rejecting collisions/bad quotes', async () => {
  const profileDir = 'C:\\Users\\Default User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\modian';
  const fwdCandidate = 'C:/Users/Default User/AppData/Roaming/Inchwise/sidecar/profiles/modian';

  // Accepted Windows variants regardless of candidate slash style
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="C:/Users/Default User/AppData/Roaming/Inchwise/sidecar/profiles/modian" --remote-debugging-port=9333`, profileDir, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${profileDir}\\" --remote-debugging-port=9333`, profileDir, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${profileDir}\\\\" --remote-debugging-port=9333`, profileDir, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${fwdCandidate}/" --remote-debugging-port=9333`, profileDir, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${fwdCandidate}//" --remote-debugging-port=9333`, profileDir, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir "${profileDir}" --remote-debugging-port=9333`, profileDir, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir '${profileDir}\\' --remote-debugging-port=9333`, fwdCandidate, true), true);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir C:\\Users\\Public\\profiles\\modian --remote-debugging-port=9333`, 'C:\\Users\\Public\\profiles\\modian', true), true);

  // Strictly rejected prefix collisions, subdirs, embedded quotes, and mismatched quotes
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${profileDir}-extra"`, profileDir, true), false);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${profileDir}\\sub"`, profileDir, true), false);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="C:\\Users\\Default "User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\modian"`, profileDir, true), false);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${profileDir}'`, profileDir, true), false);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir "${profileDir}'`, profileDir, true), false);
  assert.equal(commandMatchesProfileDir(`chrome.exe --user-data-dir="${profileDir}""`, profileDir, true), false);

  // End-to-end through createChromeShim.launchChrome on win32
  const okFetch = async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1:9333/x' }) });
  const quietFs = { mkdirSync() {}, chmodSync() {}, existsSync: () => true };
  await createChromeShim(
    { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Chrome\\chrome.exe' },
    { platform: 'win32', fetch: okFetch, fs: quietFs, processCommand: () => `chrome.exe --user-data-dir "${fwdCandidate}/"` },
  ).launchChrome();
});

test('ensureBrandProfile on win32 writes %APPDATA% profile path and loadConfig normalizes it under supportRoot', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-win-brand-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cfgPath = path.join(dir, 'config.json');
  const winEnv = {
    APPDATA: 'C:\\Users\\Default User\\AppData\\Roaming',
    USERPROFILE: 'C:\\Users\\Default User',
  };
  fs.writeFileSync(cfgPath, JSON.stringify({
    profiles: {
      墨点实验室: { key: 'modian', chromePort: 9333 },
    },
  }));

  const res = await ensureBrandProfile('Windows新品牌', {
    configPath: cfgPath,
    supportRoot: 'D:\\IsolatedSupport',
    platform: 'win32',
    env: winEnv,
    homedir: 'C:\\Users\\Default User',
    existsSync: () => false,
  });
  assert.equal(res.created, true);
  assert.equal(
    res.profile.userDataDir,
    `D:\\IsolatedSupport\\Inchwise\\sidecar\\profiles\\${res.profile.key}`,
  );
  const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.equal(
    raw.profiles['Windows新品牌'].userDataDir,
    `C:\\Users\\Default User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\${res.profile.key}`,
  );
  const reloaded = loadConfig(cfgPath, {
    platform: 'win32',
    env: winEnv,
    homedir: 'C:\\Users\\Default User',
    supportRoot: 'D:\\IsolatedSupport',
    existsSync: () => false,
  });
  assert.equal(
    reloaded.profiles['Windows新品牌'].userDataDir,
    `D:\\IsolatedSupport\\Inchwise\\sidecar\\profiles\\${res.profile.key}`,
  );
});

test('loadConfig on win32 with env.APPDATA + env.INCHWISE_SUPPORT isolates default %APPDATA% profiles', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-win-env-iso-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cfgPath = path.join(dir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    profiles: {
      TestWin: {
        key: 'testwin',
        chromePort: 9335,
        userDataDir: 'C:\\Users\\Public\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\testwin',
      },
      LegacyWin: {
        key: 'legacywin',
        chromePort: 9336,
        userDataDir: 'C:\\Users\\Public\\AppData\\Roaming\\CutLoomSidecar\\profiles\\legacywin',
      },
      CustomWin: {
        key: 'customwin',
        chromePort: 9337,
        userDataDir: 'E:\\DedicatedChrome\\customwin',
      },
    },
    web: { widgetToken: 'a'.repeat(32) },
  }));

  const out = loadConfig(cfgPath, {
    platform: 'win32',
    homedir: 'C:\\Users\\Public',
    env: {
      APPDATA: 'C:\\Users\\Public\\AppData\\Roaming',
      INCHWISE_SUPPORT: 'D:\\isolated_win_supp',
    },
    existsSync: () => false,
  });

  assert.equal(
    out.profiles.TestWin.userDataDir,
    'D:\\isolated_win_supp\\Inchwise\\sidecar\\profiles\\testwin',
  );
  assert.equal(
    out.profiles.LegacyWin.userDataDir,
    'D:\\isolated_win_supp\\Inchwise\\sidecar\\profiles\\legacywin',
  );
  assert.equal(
    out.profiles.CustomWin.userDataDir,
    'E:\\DedicatedChrome\\customwin',
  );
});

test('widget-server isolates thumbCacheDir via SIDECAR_DB and INCHWISE_SUPPORT without touching sidecar/data/thumbs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-widget-iso-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const repoThumbsDir = path.join(SIDECAR_ROOT, 'data', 'thumbs');
  const hadRepoThumbsBefore = fs.existsSync(repoThumbsDir);

  assert.equal(
    defaultThumbCacheDir({ env: { SIDECAR_DB: path.join(dir, 'db-root', 'data', 'hub.db') } }),
    path.join(dir, 'db-root', 'data', 'thumbs'),
  );
  assert.equal(
    defaultThumbCacheDir({
      env: { INCHWISE_SUPPORT: path.join(dir, 'env-support') },
      rootOverride: path.join(dir, 'explicit-root'),
    }),
    path.join(dir, 'explicit-root', 'sidecar', 'data', 'thumbs'),
  );
  assert.equal(
    defaultThumbCacheDir({
      env: { INCHWISE_SUPPORT: path.join(dir, 'env-support') },
      config: { inchwiseRoot: path.join(dir, 'cfg-root') },
    }),
    path.join(dir, 'cfg-root', 'sidecar', 'data', 'thumbs'),
  );
  assert.equal(
    defaultThumbCacheDir({
      env: {
        SIDECAR_DB: path.join(dir, 'db-root', 'data', 'hub.db'),
        INCHWISE_SUPPORT: path.join(dir, 'env-support'),
      },
      rootOverride: path.join(dir, 'explicit-root'),
    }),
    path.join(dir, 'db-root', 'data', 'thumbs'),
  );
  assert.equal(
    defaultThumbCacheDir({ env: { INCHWISE_SUPPORT: path.join(dir, 'support-root') } }),
    path.join(dir, 'support-root', 'Inchwise', 'sidecar', 'data', 'thumbs'),
  );

  // Spawn real widget-server.mjs CLI entrypoint with SIDECAR_DB & SIDECAR_CONFIG isolated
  const isoRoot = path.join(dir, 'iso-root');
  const dbPath = path.join(isoRoot, 'sidecar', 'data', 'hub.db');
  const cfgPath = path.join(isoRoot, 'sidecar', 'config.json');
  const coverDir = path.join(isoRoot, 'covers', 'works');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(coverDir, { recursive: true });

  const coverPath = path.join(coverDir, 'B站-BV1iso.png');
  const validPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADElEQVQYV2NkYGD4DwABBAEAf4lX2gAAAABJRU5ErkJggg==';
  fs.writeFileSync(coverPath, Buffer.from(validPngB64, 'base64'));

  const token = 'isolated_widget_test_token_1234567890';
  const stubBin = path.join(dir, process.platform === 'win32' ? 'inchwise-stub.cmd' : 'inchwise-stub');
  const summaryJson = JSON.stringify({
    schemaVersion: 'cutloom-widget.v1',
    activeOnly: true,
    totalFollowers: 100,
    brands: [],
    latestEpisode: { title: 'Test', coverPath },
  });
  if (process.platform === 'win32') {
    const summaryFile = path.join(dir, 'widget-summary.json');
    fs.writeFileSync(summaryFile, summaryJson, 'utf8');
    fs.writeFileSync(
      stubBin,
      `@echo off\r\n"${process.execPath}" -e "process.stdout.write(require('fs').readFileSync(process.argv[1]))" "${summaryFile}"\r\n`,
      'utf8',
    );
  } else {
    fs.writeFileSync(stubBin, `#!/bin/sh\nprintf '%s\\n' '${summaryJson}'\n`, { mode: 0o755 });
  }

  fs.writeFileSync(cfgPath, JSON.stringify({
    inchwiseBin: stubBin,
    inchwiseRoot: isoRoot,
    web: { host: '127.0.0.1', port: 0, widgetToken: token },
  }));

  const child = spawn(process.execPath, [path.join(SIDECAR_ROOT, 'src', 'widget-server.mjs')], {
    cwd: SIDECAR_ROOT,
    env: {
      ...process.env,
      SIDECAR_CONFIG: cfgPath,
      SIDECAR_DB: dbPath,
      INCHWISE_ROOT: isoRoot,
      INCHWISE_SUPPORT: path.join(isoRoot, '.sidecar-support'),
      INCHWISE_BIN: stubBin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    try { child.kill('SIGTERM'); } catch {}
  });

  const url = await new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`widget-server start timeout: ${out} ${err}`)), 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    });
    child.stderr.on('data', (chunk) => { err += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`widget-server exited early (${code}): ${out} ${err}`));
    });
  });

  const imgRes = await fetch(`${url}/api/widget/img?t=${token}&w=240`);
  assert.equal(imgRes.status, 200);
  const bytes = Buffer.from(await imgRes.arrayBuffer());
  assert.ok(imageMime(bytes) !== null);

  const isoThumbsDir = path.join(path.dirname(dbPath), 'thumbs');
  if (process.platform === 'darwin') {
    assert.ok(fs.existsSync(isoThumbsDir), 'isolated thumbs directory should be created');
    assert.ok(fs.readdirSync(isoThumbsDir).some((f) => f.endsWith('.jpg')));
  }
  assert.equal(fs.existsSync(repoThumbsDir), hadRepoThumbsBefore);
});

test('hub.mjs CLI --root and --support-dir override inherited INCHWISE_ROOT and INCHWISE_SUPPORT', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-hub-flags-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const envRoot = path.join(dir, 'env-root');
  const cliRoot = path.join(dir, 'cli-root');
  const envSupport = path.join(dir, 'env-support');
  const cliSupport = path.join(dir, 'cli-support');
  const cfgPath = path.join(dir, 'config.json');
  const probeScript = path.join(dir, 'probe-bin.mjs');

  fs.writeFileSync(
    probeScript,
    [
      'const args = process.argv.slice(2);',
      'const i = args.indexOf("--root");',
      'const rootArg = i >= 0 ? args[i + 1] : "";',
      'const payload = {',
      '  schemaVersion: "cutloom-widget.v1",',
      '  activeOnly: true,',
      '  totalFollowers: rootArg.endsWith("cli-root") ? 22222 : 11111,',
      '  brands: [],',
      '  envSupport: process.env.INCHWISE_SUPPORT || "",',
      '  envRoot: process.env.INCHWISE_ROOT || "",',
      '};',
      'console.log(JSON.stringify(payload));',
    ].join('\n'),
  );
  const stubBin = path.join(dir, process.platform === 'win32' ? 'inchwise-probe.cmd' : 'inchwise-probe');
  if (process.platform === 'win32') {
    fs.writeFileSync(stubBin, `@echo off\r\n"${process.execPath}" "${probeScript}" %*\r\n`, 'utf8');
  } else {
    fs.writeFileSync(stubBin, `#!/bin/sh\nexec "${process.execPath}" "${probeScript}" "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(cfgPath, JSON.stringify({ inchwiseBin: stubBin }));

  const out = execFileSync(
    process.execPath,
    [path.join(SIDECAR_ROOT, 'src', 'hub.mjs'), 'widget-preview', '--support-dir', cliSupport, '--root', cliRoot],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        SIDECAR_CONFIG: cfgPath,
        SIDECAR_DB: path.join(dir, 'hub.db'),
        INCHWISE_BIN: stubBin,
        INCHWISE_ROOT: envRoot,
        INCHWISE_SUPPORT: envSupport,
      },
    },
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.totalFollowers, 22222);
});

test('loadConfig and ensureBrandProfile tolerate UTF-8 BOM in config.json (PowerShell 5.1 Set-Content -Encoding UTF8)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-bom-'));
  try {
    const cfgPath = path.join(dir, 'config.json');
    const support = path.join(dir, 'support');
    const payload = JSON.stringify({
      defaultBrand: '测试BOM',
      profiles: {
        测试BOM: { key: 'bom-brand', chromePort: 9341 },
      },
    }, null, 2);
    fs.writeFileSync(cfgPath, `\uFEFF${payload}`, 'utf8');

    const loaded = loadConfig(cfgPath, { supportRoot: support });
    assert.equal(loaded.defaultBrand, '测试BOM');
    assert.equal(loaded.profiles['测试BOM'].chromePort, 9341);

    const ensured = await ensureBrandProfile('新BOM品牌', { configPath: cfgPath, supportRoot: support });
    assert.equal(ensured.created, true);
    assert.equal(ensured.profile.brand, '新BOM品牌');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a broken config.json names the file instead of surfacing a bare JSON syntax error', () => {
  // A hand-edited or half-written config used to fail with `Unexpected token } in JSON at
  // position 812`, which says nothing about which file to open.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m13-badjson-'));
  try {
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(cfgPath, '{ "defaultBrand": "纸巾Paper", ', 'utf8');
    assert.throws(
      () => loadConfig(cfgPath, { supportRoot: path.join(dir, 'support') }),
      (err) => {
        assert.match(err.message, /配置文件不是合法的 JSON/);
        assert.ok(err.message.includes(cfgPath), 'the message must name the offending file');
        return true;
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a malformed CDP frame never wedges the connection: later frames still resolve', async () => {
  // A non-JSON frame used to throw out of `ws.onmessage`. The listener stayed dead, every
  // in-flight `waiting` promise hung until its 180s timeout, and the sidecar looked frozen.
  const profileDir = 'C:\\Users\\Default User\\AppData\\Roaming\\Inchwise\\sidecar\\profiles\\modian';
  const winEnv = {
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\Default User\\AppData\\Local',
    TEMP: 'C:\\Users\\Default User\\AppData\\Local\\Temp',
  };
  const quietFs = { mkdirSync() {}, chmodSync() {}, existsSync: () => true };
  const okFetch = async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1:9333/x' }) });

  let sock = null;
  const commands = [];
  class FakeWebSocket {
    constructor() {
      this.readyState = 1;
      sock = this;
      // The shim awaits `onopen`; resolve on the next tick like a real socket would.
      queueMicrotask(() => this.onopen && this.onopen());
    }
    send(payload) {
      const msg = JSON.parse(payload);
      commands.push(msg);
      // Answer every command, but first push a frame that is not JSON at all.
      queueMicrotask(() => {
        this.onmessage({ data: 'not json at all <<<' });
        const replies = {
          'Target.createTarget': { targetId: `target-${msg.id}` },
          'Target.attachToTarget': { sessionId: `session-${msg.id}` },
          'Page.navigate': msg.params.url === 'https://unavailable.invalid/' ? { errorText: 'net::ERR_NAME_NOT_RESOLVED' } : {},
        };
        const result = replies[msg.method] || { ok: true, echoed: msg.method };
        this.onmessage({ data: JSON.stringify({ id: msg.id, result }) });
      });
    }
    close() {}
  }

  const shim = createChromeShim(
    { brand: '墨点实验室', key: 'modian', chromePort: 9333, userDataDir: profileDir, chromeBin: 'C:\\Chrome\\chrome.exe' },
    {
      platform: 'win32',
      env: winEnv,
      fetch: okFetch,
      fs: quietFs,
      WebSocket: FakeWebSocket,
      // Chrome is already running on this port with our own profile.
      processCommand: () => `chrome.exe --user-data-dir="${profileDir}" --remote-debugging-port=9333`,
    },
  );

  const info = await shim.chrome.tabs.get(1).catch((err) => ({ error: String(err) }));
  // Tab 1 was never created, so the shim rejects locally without touching the socket.
  assert.ok(info && info.error, 'unknown tab ids are rejected before any CDP round trip');

  const created = await shim.chrome.tabs.create({ url: 'about:blank' });
  assert.equal(typeof created.id, 'number');
  assert.ok(sock, 'the shim connected through the injected WebSocket');

  // A live round trip proves the listener survived the malformed frame above.
  const echoed = await shim.chrome.debugger.sendCommand({ tabId: created.id }, 'Page.enable', {});
  assert.deepEqual(echoed, { ok: true, echoed: 'Page.enable' });

  await assert.rejects(shim.chrome.tabs.create({ url: 'https://unavailable.invalid/' }), /ERR_NAME_NOT_RESOLVED/);
  assert.equal(commands.at(-3).method, 'Page.enable');
  assert.equal(commands.at(-2).method, 'Page.navigate');
  const failedTarget = commands.findLast((msg) => msg.method === 'Target.createTarget');
  assert.deepEqual(commands.at(-1).params, { targetId: `target-${failedTarget.id}` });
  assert.equal(commands.at(-1).method, 'Target.closeTarget');
  shim.closeConnection();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  commandMatchesProfileDir,
  createChromeShim,
  parseWindowsNetstatPid,
} from '../src/chrome-shim.mjs';
import {
  brandProfileKey,
  resolveBudgetRoot,
  resolveProfileLocation,
} from '../src/config.mjs';
import { matchAccountId, platformSlug, resolveTargetBrand } from '../src/inchwise-bridge.mjs';
import { resolveFollowerSeries } from '../src/followers.mjs';
import { parseMetricNumber } from '../src/metrics.mjs';

function createRng(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    int: (lo, hi) => lo + (next() % (hi - lo + 1)),
    bool: (p = 0.5) => next() / 0x1_0000_0000 < p,
    pick: (arr) => arr[next() % arr.length],
  };
}

test('Property (Bug 4 / v1.0.1): chrome-shim Windows child env preserves all non-secret Windows stability keys and scrubs all secrets', async () => {
  const requiredWinKeys = [
    'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS',
    'SYSTEMDRIVE', 'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
    'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'HOMEDRIVE', 'HOMEPATH', 'PATH',
  ];
  const secretKeys = [
    'TIKHUB_API_KEY', 'MONID_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY',
    'WIDGET_TOKEN', 'CUSTOM_SECRET', 'AUTH_TOKEN', 'FEISHU_WEBHOOK_URL', 'CUTLOOM_TOKEN',
  ];
  const rng = createRng(0x51de_0001);

  for (let trial = 0; trial < 3; trial++) {
    const env = {};
    for (const k of requiredWinKeys) {
      // Test case-insensitivity on Windows (e.g. SystemDrive vs SYSTEMDRIVE)
      const key = trial === 1 && k === 'SYSTEMDRIVE' ? 'SystemDrive' : trial === 2 && k === 'SYSTEMROOT' ? 'SystemRoot' : k;
      env[key] = `val_${k}_${rng.int(1, 999)}`;
    }
    for (const sk of secretKeys) {
      env[sk] = `SUPER_SECRET_${rng.int(1000, 9999)}`;
    }
    let capturedEnv = null;
    let fetchCalls = 0;
    const profileDir = 'D:\\AppData\\Inchwise\\sidecar\\profiles\\demo';
    const port = 9335 + trial;
    const shim = createChromeShim(
      {
        brand: '演示品牌',
        key: 'demo',
        chromePort: port,
        userDataDir: profileDir,
        chromeBin: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      },
      {
        platform: 'win32',
        env,
        fs: {
          existsSync: () => true,
          mkdirSync: () => {},
          chmodSync: () => {},
        },
        processCommand: () =>
          `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--user-data-dir=${profileDir}" --remote-debugging-port=${port}`,
        spawn: (_bin, _args, opts) => {
          capturedEnv = opts.env;
          return { pid: 4242, unref() {}, on() {} };
        },
        fetch: async () =>
          fetchCalls++ === 0
            ? Promise.reject(new Error('not yet running'))
            : { ok: true, json: async () => ({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/dev` }) },
      },
    );

    await shim.launchChrome();
    assert.ok(capturedEnv, `trial ${trial}: spawn must capture env`);
    for (const [k, v] of Object.entries(env)) {
      if (secretKeys.includes(k)) {
        assert.equal(capturedEnv[k], undefined, `trial ${trial}: leaked secret key ${k}`);
      } else {
        assert.equal(capturedEnv[k], v, `trial ${trial}: missing required non-secret key ${k}`);
      }
    }
  }
});

test('Property (Bug 4 / Chrome profile guard): commandMatchesProfileDir accepts quoting/slash variants and ALWAYS rejects prefix collisions', () => {
  const rng = createRng(0x51de_0002);
  const dirs = [
    'D:\\App Data\\Inchwise\\profiles\\modian',
    'C:\\Inchwise\\profiles\\brand-a',
    '/opt/inchwise/Application Support/Inchwise/sidecar/profiles/modian',
    '/tmp/inchwise/profile_1',
  ];
  const collisionSuffixes = ['2', '-backup', '_old', '.bak', '/sub', '\\sub'];

  for (let i = 0; i < 300; i++) {
    const dir = rng.pick(dirs);
    const isWin = /^[A-Z]:/i.test(dir);
    const rendered = isWin && rng.bool() ? dir.replaceAll('\\', '/') : dir;
    const trailing = isWin && rng.bool(0.3) ? (rng.bool() ? '\\' : '/') : '';
    const sep = rng.bool() ? '=' : ' ';
    const quoted = rng.bool() ? `"${rendered}${trailing}"` : `${rendered}${trailing}`;
    const cmd = sep === '=' && !quoted.startsWith('"') && dir.includes(' ')
      ? `chrome.exe "--user-data-dir=${rendered}${trailing}" --remote-debugging-port=9333`
      : `chrome.exe --user-data-dir${sep}${quoted} --remote-debugging-port=9333`;

    assert.equal(
      commandMatchesProfileDir(cmd, dir, isWin),
      true,
      `expected match for cmd=${cmd} dir=${dir}`,
    );

    // Prefix collision must ALWAYS be rejected
    const badSuffix = rng.pick(collisionSuffixes);
    const badDir = `${rendered}${badSuffix}`;
    const badCmd = `chrome.exe "--user-data-dir=${badDir}" --remote-debugging-port=9333`;
    assert.equal(
      commandMatchesProfileDir(badCmd, dir, isWin),
      false,
      `must reject prefix collision badCmd=${badCmd} dir=${dir}`,
    );
  }
});

test('Property: parseWindowsNetstatPid prefers loopback and never returns non-LISTENING or invalid PIDs', () => {
  const rng = createRng(0x51de_0003);
  for (let i = 0; i < 200; i++) {
    const port = rng.int(9000, 9999);
    const otherPort = port + 1;
    const loopbackPid = String(rng.int(100, 65000));
    const wildcardPid = String(rng.int(100, 65000));
    const establishedPid = String(rng.int(100, 65000));
    const stdout = [
      `  TCP    0.0.0.0:${port}         0.0.0.0:0              LISTENING       ${wildcardPid}`,
      `  TCP    127.0.0.1:${port}       127.0.0.1:54321        ESTABLISHED     ${establishedPid}`,
      `  TCP    127.0.0.1:${otherPort}  0.0.0.0:0              LISTENING       99999`,
      `  TCP    127.0.0.1:${port}       0.0.0.0:0              LISTENING       ${loopbackPid}`,
    ].join('\r\n');
    assert.equal(parseWindowsNetstatPid(stdout, port), loopbackPid);
    assert.equal(parseWindowsNetstatPid(stdout, port + 50), '');
  }
});

test('Property: brandProfileKey always matches [a-z0-9-]{1,40}, is deterministic, and resolves collisions', () => {
  const rng = createRng(0x51de_0004);
  const alphabet = ['墨', '点', '实', '验', '室', 'A', 'b', '1', '-', '_', ' ', '!', '🚀', 'x'];
  const used = new Set();

  for (let i = 0; i < 200; i++) {
    const len = rng.int(0, 60);
    let name = '';
    for (let j = 0; j < len; j++) name += rng.pick(alphabet);

    const k1 = brandProfileKey(name, new Set());
    const k2 = brandProfileKey(name, new Set());
    assert.equal(k1, k2, 'brandProfileKey must be deterministic');
    assert.match(k1, /^[a-z0-9-]{1,40}$/, `invalid key ${k1} for name=${JSON.stringify(name)}`);
    assert.ok(!k1.startsWith('-') && !k1.endsWith('-'), `leading/trailing hyphen in ${k1}`);

    const unique = brandProfileKey(name, used);
    assert.match(unique, /^[a-z0-9-]{1,40}$/);
    assert.ok(!used.has(unique), `collision not resolved: ${unique}`);
    used.add(unique);
  }
});

test('Property: resolveTargetBrand and matchAccountId fail closed under ambiguity', () => {
  const accounts = [
    { id: 'a1', brand: '莫扬Moyang', platform: 'B站', enabled: true },
    { id: 'a2', brand: '莫扬副号', platform: 'B站', enabled: true },
    { id: 'a3', brand: '积微工坊', platform: 'bilibili', enabled: true },
    { id: 'a4', brand: '积微工坊', platform: 'B站', enabled: true },
    { id: 'a5', brand: '积微工坊', platform: '抖音', enabled: true },
    { id: 'a6', brand: '积微工坊', platform: '抖音', enabled: false },
  ];
  // Ambiguous substring ("莫扬" matches BOTH "莫扬Moyang" and "莫扬副号") -> MUST return null
  assert.equal(resolveTargetBrand(accounts, '莫扬'), null);
  // Exact match wins even if another brand is a superstring
  assert.equal(resolveTargetBrand(accounts, '莫扬Moyang'), '莫扬Moyang');
  // Two enabled accounts on same platform (even with alias "bilibili" vs "B站") -> MUST return null
  assert.equal(matchAccountId(accounts, '积微工坊', 'B站'), null);
  // One enabled + one disabled account -> MUST unambiguously return the enabled one
  assert.equal(matchAccountId(accounts, '积微工坊', 'douyin'), 'a5');
  assert.equal(platformSlug('B站'), 'bilibili');
  assert.equal(platformSlug('TWITTER'), 'x');
});

test('Property: parseMetricNumber and resolveFollowerSeries preserve non-negativity & backward consecutive delta consistency', () => {
  const rng = createRng(0x51de_0005);
  for (let t = 0; t < 150; t++) {
    const base = rng.int(1_000, 500_000);
    const nDays = rng.int(2, 12);
    const history = [];
    let running = base;
    for (let i = 0; i < nDays; i++) {
      const net = rng.int(-50, 200);
      history.push({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, net });
      running += net;
    }
    const todayNet = rng.int(-20, 100);
    const todayTotal = running + todayNet;
    const todayDay = `2026-11-${String(nDays + 1).padStart(2, '0')}`;
    const series = resolveFollowerSeries(
      { total: todayTotal, todayNet, history: history.map((h) => ({ ...h })) },
      todayDay,
    );
    assert.equal(series[0].day, todayDay);
    assert.equal(series[0].total, todayTotal);
    // Every reconstructed entry must be non-negative and satisfy exact consecutive deltas
    for (let i = 0; i < series.length; i++) {
      assert.ok(series[i].total >= 0);
    }
    assert.equal(series.length, nDays + 1);
    assert.equal(series[1].total, todayTotal - todayNet);

    // parseMetricNumber scaling invariant
    const k = rng.int(1, 999);
    assert.equal(parseMetricNumber(`${k}万`), k * 10_000);
    assert.equal(parseMetricNumber(`${k}w`), k * 10_000);
    assert.equal(parseMetricNumber(`${k},000`), k * 1_000);
  }
});

test('Property (b8c8d6e): resolveBudgetRoot and resolveProfileLocation NEVER follow an Inchwise symlink or file outside supportRoot', () => {
  const rng = createRng(0x51de_b8c8);
  const modes = ['symlink-escape', 'regular-file', 'real-dir', 'absent'];
  const legacyModes = ['absent', 'real-dir', 'valid-migration-link', 'foreign-link'];

  for (let trial = 0; trial < 60; trial++) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-sidecar-prop-'));
    try {
      const support = path.join(tmp, 'support');
      const outside = path.join(tmp, 'outside-target');
      fs.mkdirSync(support, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });

      const inchwiseMode = rng.pick(modes);
      const inchwisePath = path.join(support, 'Inchwise');
      if (inchwiseMode === 'symlink-escape') {
        fs.symlinkSync(outside, inchwisePath);
      } else if (inchwiseMode === 'regular-file') {
        fs.writeFileSync(inchwisePath, 'not a dir');
      } else if (inchwiseMode === 'real-dir') {
        fs.mkdirSync(inchwisePath, { recursive: true });
      }

      const legacyBudgetMode = rng.pick(legacyModes);
      const legacyBudget = path.join(support, 'CutLoomBudget');
      if (legacyBudgetMode === 'real-dir') {
        fs.mkdirSync(legacyBudget, { recursive: true });
      } else if (legacyBudgetMode === 'valid-migration-link') {
        fs.symlinkSync('Inchwise/budget', legacyBudget);
      } else if (legacyBudgetMode === 'foreign-link') {
        fs.symlinkSync(outside, legacyBudget);
      }

      const legacySidecarMode = rng.pick(legacyModes);
      const legacySidecar = path.join(support, 'CutLoomSidecar');
      if (legacySidecarMode === 'real-dir') {
        fs.mkdirSync(legacySidecar, { recursive: true });
      } else if (legacySidecarMode === 'valid-migration-link') {
        fs.symlinkSync('Inchwise/sidecar', legacySidecar);
      } else if (legacySidecarMode === 'foreign-link') {
        fs.symlinkSync(outside, legacySidecar);
      }

      const key = `brand-${rng.int(1, 99)}`;
      const budgetRoot = resolveBudgetRoot(support);
      const profileLoc = resolveProfileLocation(key, support);

      if (inchwiseMode === 'symlink-escape' || inchwiseMode === 'regular-file') {
        // Must NEVER descend through symlink/file Inchwise into outside-target
        assert.equal(budgetRoot, legacyBudget, `trial ${trial}: budgetRoot followed ${inchwiseMode}`);
        assert.ok(!budgetRoot.startsWith(inchwisePath));
        assert.equal(profileLoc.path, path.join(legacySidecar, 'profiles', key));
        assert.ok(!profileLoc.path.startsWith(inchwisePath));
        assert.equal(
          profileLoc.conflict,
          legacySidecarMode !== 'real-dir',
          `trial ${trial}: conflict flag mismatch for ${inchwiseMode}/${legacySidecarMode}`,
        );
      } else {
        // When Inchwise is absent or a real dir:
        if (legacyBudgetMode === 'real-dir') {
          assert.equal(budgetRoot, legacyBudget);
        } else {
          assert.equal(budgetRoot, path.join(inchwisePath, 'budget'));
        }
        if (legacySidecarMode === 'valid-migration-link') {
          assert.equal(profileLoc.path, path.join(inchwisePath, 'sidecar', 'profiles', key));
          assert.equal(profileLoc.conflict, false);
        } else if (legacySidecarMode === 'foreign-link') {
          // Foreign symlink on CutLoomSidecar itself must not silently follow foreign target
          assert.ok(!profileLoc.path.startsWith(outside));
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

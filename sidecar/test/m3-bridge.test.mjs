import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isExecutableFile, loadConfig, resolveInchwiseBin } from '../src/config.mjs';
import { openSidecarDB } from '../src/db.mjs';
import { collectBrandTelemetry } from '../src/collectors.mjs';
import { fetchWidgetSummary, matchAccountId, runInchwiseCLI } from '../src/inchwise-bridge.mjs';
import { resolveFollowerSeries } from '../src/followers.mjs';
import { parseMetricNumber } from '../src/metrics.mjs';

test('parseMetricNumber and resolveFollowerSeries handle localized numbers and backfill', () => {
  assert.equal(parseMetricNumber('1.2万'), 12000);
  assert.equal(parseMetricNumber('6,017'), 6017);
  assert.equal(parseMetricNumber('5.3K'), 5300);
  // A placeholder a half-rendered page leaves behind is "no value", never NaN: NaN survives `!= null`, so it used to
  // be written into a follower snapshot as if it were a count.
  assert.equal(parseMetricNumber('.'), null);
  assert.equal(parseMetricNumber('..'), null);
  assert.equal(parseMetricNumber('.5'), null);
  assert.equal(parseMetricNumber('万'), null);
  assert.equal(parseMetricNumber(''), null);
  assert.equal(parseMetricNumber('abc'), null);
  assert.equal(parseMetricNumber(Number.NaN), null);
  assert.equal(parseMetricNumber(Number.POSITIVE_INFINITY), null);
  assert.equal(parseMetricNumber('Infinity'), null);
  // Zero is a real count and must survive.
  assert.equal(parseMetricNumber(0), 0);
  assert.equal(parseMetricNumber('0'), 0);

  const series = resolveFollowerSeries(
    {
      total: 1000,
      todayNet: 20,
      history: [
        { day: '2026-11-15', net: 30 },
        { day: '2026-11-14', net: 50 },
      ],
    },
    '2026-11-16'
  );
  assert.deepEqual(series, [
    { day: '2026-11-16', total: 1000 },
    { day: '2026-11-15', total: 980 },
    { day: '2026-11-14', total: 950 },
  ]);
});

test('matchAccountId only answers when one enabled account fits the brand and platform', () => {
  const one = { id: 'a1', enabled: true, brand: '墨点实验室', platform: 'B站' };
  const two = { id: 'a2', enabled: true, brand: '墨点实验室', platform: 'B站' };
  const off = { id: 'a3', enabled: false, brand: '墨点实验室', platform: 'B站' };
  assert.equal(matchAccountId([one, off], '墨点实验室', 'bilibili'), 'a1');
  assert.equal(matchAccountId([one, two], '墨点实验室', 'bilibili'), null);
  assert.equal(matchAccountId([one], '莫扬', 'bilibili'), null);
});

test('the native bridge prefers Inchwise and falls back to the executable legacy bundle', (t) => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-bin-test-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  if (process.platform === 'win32') {
    const current = path.join(projectDir, 'dist-next', 'Inchwise.exe');
    const cmdBin = path.join(projectDir, 'inchwise-cmd.cmd');
    fs.mkdirSync(path.dirname(current), { recursive: true });
    assert.equal(resolveInchwiseBin('', projectDir), current);
    fs.writeFileSync(current, 'stub-exe', 'utf8');
    assert.equal(resolveInchwiseBin('', projectDir), current);
    fs.writeFileSync(cmdBin, '@echo off\r\necho current-cmd\r\n', 'utf8');
    assert.equal(runInchwiseCLI({ inchwiseBin: cmdBin }, []).trim(), 'current-cmd');
    const customBin = path.join(projectDir, 'custom-entry.exe');
    assert.equal(resolveInchwiseBin(customBin, projectDir), customBin);
    assert.throws(() => runInchwiseCLI({ inchwiseBin: customBin }, []), /找不到积微可执行文件/);
    return;
  }
  const current = path.join(projectDir, 'dist-next', 'Inchwise.app', 'Contents', 'MacOS', 'Inchwise');
  const legacy = path.join(projectDir, 'dist-next', 'CutLoom.app', 'Contents', 'MacOS', 'CutLoom');
  const writeBin = (file, label, mode) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\ncat <<'OUTPUT'\n${label}\nOUTPUT\n`, { mode });
  };

  assert.equal(resolveInchwiseBin('', projectDir), current);
  writeBin(legacy, 'legacy', 0o755);
  const fallback = resolveInchwiseBin('', projectDir);
  assert.equal(fallback, legacy);
  assert.equal(runInchwiseCLI({ inchwiseBin: fallback }, []).trim(), 'legacy');

  writeBin(current, 'current', 0o644);
  assert.equal(resolveInchwiseBin('', projectDir), legacy);
  fs.chmodSync(current, 0o755);
  assert.equal(resolveInchwiseBin('', projectDir), current);
  assert.equal(resolveInchwiseBin(legacy, projectDir), current);
  assert.equal(runInchwiseCLI({ inchwiseBin: current }, []).trim(), 'current');
  assert.equal(runInchwiseCLI({ inchwiseBin: legacy }, []).trim(), 'legacy');
  const customBin = path.join(projectDir, 'custom-entry');
  assert.equal(resolveInchwiseBin(customBin, projectDir), customBin);
  assert.throws(() => runInchwiseCLI({ inchwiseBin: customBin }, []), /找不到积微可执行文件/);
});

test('a build path left in config by the old project folder finds this project\'s build', (t) => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-moved-test-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  if (process.platform === 'win32') {
    const current = path.join(projectDir, 'dist-next', 'Inchwise.exe');
    fs.mkdirSync(path.dirname(current), { recursive: true });
    fs.writeFileSync(current, 'exe', 'utf8');
    const oldFolder = path.join(os.tmpdir(), 'no-such-media-workbench');
    assert.equal(resolveInchwiseBin(path.join(oldFolder, 'dist-next', 'Inchwise.exe'), projectDir), current);
    const custom = path.join(oldFolder, 'bin', 'Inchwise.exe');
    assert.equal(resolveInchwiseBin(custom, projectDir), custom);
    return;
  }
  const current = path.join(projectDir, 'dist-next', 'Inchwise.app', 'Contents', 'MacOS', 'Inchwise');
  fs.mkdirSync(path.dirname(current), { recursive: true });
  fs.writeFileSync(current, '#!/bin/sh\necho current\n', { mode: 0o755 });
  const oldFolder = path.join(os.tmpdir(), 'no-such-media-workbench');
  for (const stale of [
    path.join(oldFolder, 'dist-next', 'CutLoom.app', 'Contents', 'MacOS', 'Inchwise'),
    path.join(oldFolder, 'dist-next', 'Inchwise.app', 'Contents', 'MacOS', 'Inchwise'),
    path.join(oldFolder, 'dist', 'CutLoom.app', 'Contents', 'MacOS', 'CutLoom'),
  ]) {
    assert.equal(resolveInchwiseBin(stale, projectDir), current, stale);
  }
  // A build from before the bundle rename that still exists: this project's Inchwise.app wins.
  const mixed = path.join(projectDir, 'dist-next', 'CutLoom.app', 'Contents', 'MacOS', 'Inchwise');
  fs.mkdirSync(path.dirname(mixed), { recursive: true });
  fs.writeFileSync(mixed, '#!/bin/sh\necho old\n', { mode: 0o755 });
  assert.equal(resolveInchwiseBin(mixed, projectDir), current);
  fs.rmSync(current);
  assert.equal(resolveInchwiseBin(mixed, projectDir), mixed);
  // A missing path that is not one of our builds is kept, so the error names what the user wrote.
  const custom = path.join(oldFolder, 'bin', 'Inchwise');
  assert.equal(resolveInchwiseBin(custom, projectDir), custom);
});

test('config and environment take the Inchwise names first and still read the CutLoom ones', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-cfg-names-'));
  const saved = Object.fromEntries(['INCHWISE_BIN', 'CUTLOOM_BIN', 'INCHWISE_ROOT', 'CUTLOOM_ROOT'].map((k) => [k, process.env[k]]));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  for (const k of Object.keys(saved)) delete process.env[k];
  const exe = path.join(dir, 'custom-bin');
  fs.writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 });
  const write = (obj) => { const f = path.join(dir, `c${Math.random()}.json`); fs.writeFileSync(f, JSON.stringify(obj)); return f; };

  let cfg = loadConfig(write({ cutloomBin: exe, cutloomRoot: '/tmp/old-root' }));
  assert.equal(cfg.inchwiseBin, exe);
  assert.equal(cfg.inchwiseRoot, '/tmp/old-root');
  cfg = loadConfig(write({ inchwiseBin: exe, cutloomBin: '/nope', inchwiseRoot: '/tmp/new-root', cutloomRoot: '/tmp/old-root' }));
  assert.equal(cfg.inchwiseBin, exe);
  assert.equal(cfg.inchwiseRoot, '/tmp/new-root');
  process.env.CUTLOOM_ROOT = '/tmp/env-old';
  assert.equal(loadConfig(write({})).inchwiseRoot, '/tmp/env-old');
  process.env.INCHWISE_ROOT = '/tmp/env-new';
  process.env.CUTLOOM_BIN = '/tmp/env-old-bin';
  process.env.INCHWISE_BIN = '/tmp/env-new-bin';
  cfg = loadConfig(write({ inchwiseRoot: '/tmp/file-root' }));
  assert.equal(cfg.inchwiseRoot, '/tmp/env-new');
  assert.equal(cfg.inchwiseBin, '/tmp/env-new-bin');
});

test('collectBrandTelemetry puts browser-read followers into effect at once', async (t) => {
  // [FORK-FIX]: This fixture uses the Swift CLI's --seed-extended-accounts flag.
  if (process.platform === 'win32') {
    t.skip('The extended-accounts seed fixture requires the Swift CLI');
    return;
  }
  const cfg = loadConfig();
  if (!isExecutableFile(cfg.inchwiseBin)) {
    t.skip('Build Inchwise or set INCHWISE_BIN to run the native bridge integration');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m3-bridge-'));
  const isolatedRoot = path.join(tmp, 'root');

  try {
    // An isolated Inchwise workspace with the extended preset accounts.
    execFileSync(cfg.inchwiseBin, ['--seed-extended-accounts', '--root', isolatedRoot]);
    const db = openSidecarDB(path.join(tmp, 'hub.db'));

    const notifications = [];
    const mockDriver = {
      sleep: async () => {},
      async ensure() {},
      async withTab(url, fn) { return fn(777); },
      async evaluate(tabId, expr) {
        if (String(expr).includes('index/stat')) {
          return { total: 42000, inc: 100, tend: [{ date_key: Math.floor(Date.parse('2026-11-15T12:00:00Z') / 1000), total_inc: 50 }] };
        }
        return null;
      },
      async close() {},
    };

    const result = await collectBrandTelemetry({
      config: cfg,
      db,
      brand: '墨点实验室',
      rootOverride: isolatedRoot,
      drvFactory: () => mockDriver,
      notify: async (msg) => { notifications.push(msg); },
      only: ['bilibili'],
      now: new Date('2026-11-16T10:00:00Z'),
    });

    // Followers read from the platform's own back-end take effect at once (so 「今天」 follows).
    assert.equal(result.followers.bilibili.total, 42000);
    assert.equal(result.metricProposals, undefined, 'collecting no longer files work-metric proposals');
    const newest = (q) => q.reduce((a, b) => (a.date > b.date ? a : b));
    assert.equal(newest(result.followers.bilibili.queued).status, 'active');
    const dates = result.followers.bilibili.queued.map((d) => d.date);
    assert.deepEqual(dates, [...dates].sort(), 'written oldest first');

    const widget = fetchWidgetSummary(cfg, { rootOverride: isolatedRoot });
    assert.equal(widget.totalFollowers, 42000, 'Browser-read followers should be in effect');
    assert.ok(notifications.some((m) => m.includes('积微「今天」已同步')));

    // Collecting again changes nothing: today's count is the same capture time or older, past days keep theirs.
    const again = await collectBrandTelemetry({
      config: cfg, db, brand: '墨点实验室', rootOverride: isolatedRoot, drvFactory: () => mockDriver,
      notify: async () => {}, only: ['bilibili'], now: new Date('2026-11-16T10:05:00Z'),
    });
    const today = newest(again.followers.bilibili.queued).date;
    assert.ok(again.followers.bilibili.queued.filter((d) => d.date !== today).every((d) => d.status === 'kept'));
    db.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

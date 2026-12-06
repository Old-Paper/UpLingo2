import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SIDECAR_ROOT,
  allocateFreePort,
  brandProfileKey,
  ensureBrandProfile,
  loadConfig,
  resolveBrandProfile,
  supportDefault,
} from '../src/config.mjs';

test('brandProfileKey generates deterministic [a-z0-9-]{1,40} keys and resolves collisions', () => {
  assert.equal(brandProfileKey('墨点实验室', {}), 'modian');
  assert.equal(brandProfileKey('莫扬Moyang', {}), 'moyang');
  assert.equal(brandProfileKey('Studio Alpha', {}), 'studio-alpha');

  const chinese = brandProfileKey('星云测试品牌', {});
  assert.match(chinese, /^brand-[0-9a-f]{8}$/);
  assert.equal(chinese, brandProfileKey('星云测试品牌', {}), 'deterministic across calls');

  const mixed = brandProfileKey('测Test Brand', {});
  assert.match(mixed, /^test-brand-[0-9a-f]{8}$/);

  const longBrand = 'Very Long Studio Name Exceeding Forty Characters Easily';
  const longKey = brandProfileKey(longBrand, {});
  assert.match(longKey, /^[a-z0-9-]{1,40}$/);

  const used = new Set(['studio-alpha']);
  const second = brandProfileKey('Studio Alpha', used);
  assert.equal(second, 'studio-alpha-2');
  used.add(second);
  assert.equal(brandProfileKey('Studio Alpha', used), 'studio-alpha-3');
});

test('allocateFreePort starts at 9335 and skips 9333, 9334, configured, and listening ports', async (t) => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const occupied = server.address().port;

  const picked = await allocateFreePort(new Set([9335]), occupied);
  assert.ok(picked >= 9335 && picked !== 9333 && picked !== 9334 && picked !== 9335 && picked !== occupied);

  const server9335 = net.createServer();
  let bound9335 = false;
  try {
    await new Promise((resolve, reject) => {
      server9335.once('error', reject);
      server9335.listen(9335, '127.0.0.1', () => {
        bound9335 = true;
        resolve();
      });
    });
  } catch {
    // Another process already holds 9335; either way allocateFreePort must skip it.
  }
  t.after(() => { if (bound9335) server9335.close(); });
  const free = await allocateFreePort(new Set([9333, 9334]), 9335);
  assert.notEqual(free, 9335);
  assert.ok(free >= 9336);
});

test('ensureBrandProfile atomically writes 0o600 config.json and loadConfig isolates custom brands', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-autoprofile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.json');
  const supportRoot = path.join(dir, 'Support');
  fs.writeFileSync(configPath, JSON.stringify({
    profiles: {
      墨点实验室: { key: 'modian', chromePort: 9333 },
      莫扬: { key: 'moyang', chromePort: 9334 },
      自定义无端口: {},
    },
  }));

  const preloaded = loadConfig(configPath, { supportRoot });
  assert.notEqual(preloaded.profiles['自定义无端口'].key, 'modian');
  assert.ok(preloaded.profiles['自定义无端口'].chromePort >= 9335);

  const first = await ensureBrandProfile('新品牌 Alpha', { configPath, supportRoot });
  assert.equal(first.created, true);
  assert.match(first.profile.key, /^[a-z0-9-]{1,40}$/);
  assert.ok(first.profile.chromePort >= 9335);
  assert.equal(
    first.profile.userDataDir,
    path.join(supportRoot, 'Inchwise', 'sidecar', 'profiles', first.profile.key),
  );
  if (process.platform !== 'win32') {
    const mode = fs.statSync(configPath).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  const savedRaw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const expectedRawDir = process.platform === 'win32'
    ? path.win32.join(supportDefault(), 'Inchwise', 'sidecar', 'profiles', first.profile.key)
    : `~/Library/Application Support/Inchwise/sidecar/profiles/${first.profile.key}`;
  assert.equal(
    savedRaw.profiles['新品牌 Alpha'].userDataDir,
    expectedRawDir,
  );

  const second = await ensureBrandProfile('新品牌 Alpha', { configPath, supportRoot });
  assert.equal(second.created, false);
  assert.equal(second.profile.chromePort, first.profile.chromePort);
});

test('hub CLI auto-provisions unknown --brand into SIDECAR_CONFIG', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-hub-autoprofile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.json');
  const stubBin = path.join(dir, process.platform === 'win32' ? 'inchwise-stub.cmd' : 'inchwise-stub');
  if (process.platform === 'win32') {
    fs.writeFileSync(stubBin, '@echo off\r\necho {"accounts":[]}\r\n', 'utf8');
  } else {
    fs.writeFileSync(stubBin, '#!/bin/sh\necho \'{"accounts":[]}\'\n', { mode: 0o755 });
  }
  fs.writeFileSync(configPath, JSON.stringify({
    inchwiseBin: stubBin,
    profiles: {
      墨点实验室: { key: 'modian', chromePort: 9333 },
    },
  }));

  assert.throws(() => execFileSync(process.execPath, [path.join(SIDECAR_ROOT, 'src', 'hub.mjs'), 'login', '--brand', 'CLI新品牌'], {
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      SIDECAR_CONFIG: configPath,
      SIDECAR_DB: path.join(dir, 'hub.db'),
      INCHWISE_BIN: stubBin,
      INCHWISE_ROOT: path.join(dir, 'root'),
    },
  }), (error) => {
    assert.equal(error.status, 1);
    assert.match(error.stderr, /没有打开登录页/);
    return true;
  });
  const updated = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.ok(updated.profiles['CLI新品牌']);
  assert.match(updated.profiles['CLI新品牌'].key, /^cli-[0-9a-f]{8}$/);
  assert.ok(updated.profiles['CLI新品牌'].chromePort >= 9335);
});

test('ensureBrandProfile enforces exact matching without substring collision across similar brand names', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-exact-brand-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.json');
  const supportRoot = path.join(dir, 'Support');
  fs.writeFileSync(configPath, JSON.stringify({
    profiles: {
      莫扬: { key: 'moyang', chromePort: 9334 },
      新品牌测试: { key: 'new-brand-test', chromePort: 9335 },
      品牌测试A: { key: 'brand-test-a', chromePort: 9336 },
    },
  }));

  // Legacy alias 莫扬Moyang reuses moyang, whereas 莫扬工作室 provisions a separate isolated profile.
  const alias = await ensureBrandProfile('莫扬Moyang', { configPath, supportRoot });
  assert.equal(alias.created, false);
  assert.equal(alias.profile.key, 'moyang');

  const studio = await ensureBrandProfile('莫扬工作室', { configPath, supportRoot });
  assert.equal(studio.created, true);
  assert.notEqual(studio.profile.key, 'moyang');
  assert.ok(studio.profile.chromePort >= 9337);

  // Substring of multiple existing brands provisions cleanly instead of throwing or colliding.
  const exactSub = await ensureBrandProfile('品牌测试', { configPath, supportRoot });
  assert.equal(exactSub.created, true);
  assert.notEqual(exactSub.profile.key, 'new-brand-test');
  assert.notEqual(exactSub.profile.key, 'brand-test-a');
  assert.ok(exactSub.profile.chromePort >= 9337);
  assert.notEqual(exactSub.profile.chromePort, studio.profile.chromePort);

  const reloaded = loadConfig(configPath, { supportRoot });
  assert.equal(resolveBrandProfile('品牌测试', reloaded).brand, '品牌测试');
  assert.equal(resolveBrandProfile('莫扬工作室', reloaded).brand, '莫扬工作室');
});

test('ensureBrandProfile matches existing profile by key (case-insensitive) without creating a duplicate', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-key-lookup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.json');
  const supportRoot = path.join(dir, 'Support');
  fs.writeFileSync(configPath, JSON.stringify({
    profiles: {
      墨点实验室: { key: 'modian', chromePort: 9333 },
      莫扬Moyang: { key: 'moyang', chromePort: 9334 },
    },
  }));

  const lower = await ensureBrandProfile('moyang', { configPath, supportRoot });
  assert.equal(lower.created, false);
  assert.equal(lower.profile.key, 'moyang');
  assert.equal(lower.profile.brand, '莫扬Moyang');

  const upper = await ensureBrandProfile('MODIAN', { configPath, supportRoot });
  assert.equal(upper.created, false);
  assert.equal(upper.profile.key, 'modian');
  assert.equal(upper.profile.brand, '墨点实验室');

  const savedKeys = Object.keys(JSON.parse(fs.readFileSync(configPath, 'utf8')).profiles);
  assert.deepEqual(savedKeys.sort(), ['墨点实验室', '莫扬Moyang'].sort());
});

test('ensureBrandProfile serializes concurrent calls without dropping profiles or colliding ports', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-concurrent-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.json');
  const supportRoot = path.join(dir, 'Support');
  fs.writeFileSync(configPath, JSON.stringify({
    profiles: {
      墨点实验室: { key: 'modian', chromePort: 9333 },
      莫扬Moyang: { key: 'moyang', chromePort: 9334 },
    },
  }));

  const [first, second] = await Promise.all([
    ensureBrandProfile('并发品牌一', { configPath, supportRoot }),
    ensureBrandProfile('并发品牌二', { configPath, supportRoot }),
  ]);
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  assert.notEqual(first.profile.key, second.profile.key);
  assert.notEqual(first.profile.chromePort, second.profile.chromePort);
  assert.ok(first.profile.chromePort >= 9335);
  assert.ok(second.profile.chromePort >= 9335);

  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.ok(saved.profiles['并发品牌一'], 'first concurrent profile must persist');
  assert.ok(saved.profiles['并发品牌二'], 'second concurrent profile must persist');
  assert.notEqual(saved.profiles['并发品牌一'].chromePort, saved.profiles['并发品牌二'].chromePort);

  const [dupA, dupB] = await Promise.all([
    ensureBrandProfile('同品牌并发', { configPath, supportRoot }),
    ensureBrandProfile('同品牌并发', { configPath, supportRoot }),
  ]);
  assert.equal([dupA.created, dupB.created].filter(Boolean).length, 1);
  assert.equal(dupA.profile.key, dupB.profile.key);
  assert.equal(dupA.profile.chromePort, dupB.profile.chromePort);
});

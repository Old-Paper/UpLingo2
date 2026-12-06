import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig, resolveBudgetRoot, resolveDataRoot, resolveProfileDir, resolveProfileLocation } from '../src/config.mjs';
import { runInchwiseCLI } from '../src/inchwise-bridge.mjs';

test('data locations choose old, new, and the one side containing state.json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-locations-'));
  const support = path.join(root, 'Application Support');
  const oldRoot = path.join(support, 'MediaWorkbench');
  const newRoot = path.join(support, 'Inchwise');
  fs.mkdirSync(oldRoot, { recursive: true });
  assert.equal(resolveDataRoot(support), oldRoot);
  fs.mkdirSync(newRoot, { recursive: true });
  fs.writeFileSync(path.join(newRoot, 'state.json'), '{}');
  assert.equal(resolveDataRoot(support), newRoot);
  fs.rmSync(oldRoot, { recursive: true, force: true });
  assert.equal(resolveDataRoot(support), newRoot);
  fs.rmSync(root, { recursive: true, force: true });
});

test('loadConfig maps only built-in old defaults and leaves custom profile paths alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-config-'));
  const support = path.join(root, 'Application Support');
  const cfgFile = path.join(root, 'config.json');
  const custom = path.join(root, 'brand with spaces');
  fs.writeFileSync(cfgFile, JSON.stringify({
    inchwiseRoot: `${support}/MediaWorkbench/`,
    profiles: {
      墨点实验室: { key: 'modian', userDataDir: `${support}/CutLoomSidecar/profiles/modian/` },
      自定义: { key: 'custom', userDataDir: custom },
    },
  }));
  // [FORK-FIX]: Keep the isolated runner's root from overriding this config fixture.
  const cfg = loadConfig(cfgFile, { supportRoot: support, env: {} });
  assert.equal(cfg.inchwiseRoot, '');
  assert.equal(cfg.profiles['墨点实验室'].userDataDir, path.join(support, 'Inchwise', 'sidecar', 'profiles', 'modian'));
  assert.equal(cfg.profiles['自定义'].userDataDir, custom);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the default bridge invocation leaves root selection to the app', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-bridge-'));
  if (process.platform === 'win32') {
    const capture = path.join(root, 'capture.cmd');
    fs.writeFileSync(capture, '@echo off\r\nfor %%a in (%*) do echo %%a\r\n');
    const output = runInchwiseCLI({ inchwiseBin: capture, inchwiseRoot: '' }, ['--export', 'accounts']);
    assert.deepEqual(output.trim().split(/\r?\n/), ['--export', 'accounts']);
  } else {
    const capture = path.join(root, 'capture');
    fs.writeFileSync(capture, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n');
    fs.chmodSync(capture, 0o700);
    const output = runInchwiseCLI({ inchwiseBin: capture, inchwiseRoot: '' }, ['--export', 'accounts']);
    assert.deepEqual(output.trim().split('\n'), ['--export', 'accounts']);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('the default bridge does not leak the sidecar root selector into the native CLI', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-bridge-env-'));
  const previous = process.env.INCHWISE_ROOT;
  const previousCutLoom = process.env.CUTLOOM_ROOT;
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.INCHWISE_ROOT;
    else process.env.INCHWISE_ROOT = previous;
    if (previousCutLoom === undefined) delete process.env.CUTLOOM_ROOT;
    else process.env.CUTLOOM_ROOT = previousCutLoom;
  });
  process.env.INCHWISE_ROOT = path.join(root, 'real-user-data');
  process.env.CUTLOOM_ROOT = path.join(root, 'legacy-user-data');

  if (process.platform === 'win32') {
    const capture = path.join(root, 'capture.cmd');
    fs.writeFileSync(capture, '@echo off\necho root=%INCHWISE_ROOT%\necho cutloom=%CUTLOOM_ROOT%\n');
    const output = runInchwiseCLI({ inchwiseBin: capture, inchwiseRoot: '' }, ['--export', 'accounts']);
    assert.deepEqual(output.trim().split(/\r?\n/), ['root=', 'cutloom=']);
  } else {
    const capture = path.join(root, 'capture');
    fs.writeFileSync(capture, '#!/bin/sh\nprintf "root=%s\\n" "${INCHWISE_ROOT-}"\nprintf "cutloom=%s\\n" "${CUTLOOM_ROOT-}"\n', { mode: 0o700 });
    const output = runInchwiseCLI({ inchwiseBin: capture, inchwiseRoot: '' }, ['--export', 'accounts']);
    assert.deepEqual(output.trim().split('\n'), ['root=', 'cutloom=']);
  }
});

test('the CutLoomSidecar link the app leaves resolves to the new profile and reports no conflict', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-profile-'));
  const support = path.join(root, 'Application Support');
  const current = path.join(support, 'Inchwise', 'sidecar', 'profiles', 'modian');
  fs.mkdirSync(current, { recursive: true });
  try {
    fs.symlinkSync('Inchwise/sidecar', path.join(support, 'CutLoomSidecar'));
    assert.equal(resolveProfileDir('modian', support), current);
    assert.equal(resolveProfileLocation('modian', support).conflict, false);
  } catch (err) {
    if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'ENOTSUP')) {
      t.skip('Windows symlink creation requires Developer Mode or Admin privilege');
    } else {
      throw err;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a link the app did not write counts as a conflict, as DataLocations.swift reads it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-profile-'));
  const support = path.join(root, 'Application Support');
  const current = path.join(support, 'Inchwise', 'sidecar', 'profiles', 'modian');
  const old = path.join(support, 'CutLoomSidecar', 'profiles', 'modian');
  fs.mkdirSync(current, { recursive: true });
  fs.mkdirSync(path.dirname(old), { recursive: true });
  try {
    fs.symlinkSync('../../Inchwise/sidecar/profiles/modian', old);
    assert.equal(resolveProfileLocation('modian', support).conflict, true);
  } catch (err) {
    if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'ENOTSUP')) {
      t.skip('Windows symlink creation requires Developer Mode or Admin privilege');
    } else {
      throw err;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an Inchwise link out of Application Support is never followed for the budget or a profile', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-linked-parent-'));
  const support = path.join(root, 'Application Support');
  fs.mkdirSync(path.join(support, 'outside', 'budget'), { recursive: true });
  fs.mkdirSync(path.join(support, 'outside', 'sidecar', 'profiles', 'modian'), { recursive: true });
  try {
    fs.symlinkSync('outside', path.join(support, 'Inchwise'));
    assert.equal(resolveBudgetRoot(support), path.join(support, 'CutLoomBudget'));
    const profile = resolveProfileLocation('modian', support);
    assert.equal(profile.conflict, true);
    assert.ok(!profile.path.includes('outside'));
    fs.mkdirSync(path.join(support, 'CutLoomSidecar', 'profiles', 'modian'), { recursive: true });
    assert.deepEqual(resolveProfileLocation('modian', support),
      { path: path.join(support, 'CutLoomSidecar', 'profiles', 'modian'), conflict: false });
  } catch (err) {
    if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'ENOTSUP')) {
      t.skip('Windows symlink creation requires Developer Mode or Admin privilege');
    } else {
      throw err;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

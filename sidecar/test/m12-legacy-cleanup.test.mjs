import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SIDECAR_ROOT, loadConfig, resolveProfileDir, resolveProfileLocation } from '../src/config.mjs';

test('repo sidecar/config.json is cleaned of CutLoom legacy names and includes tiktok batch', (t) => {
  const cfgPath = path.join(SIDECAR_ROOT, 'config.json');
  if (!fs.existsSync(cfgPath)) {
    t.skip('repo sidecar/config.json not present');
    return;
  }
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const parsed = JSON.parse(raw);
  // `config.json` is gitignored and written by the app at runtime, so on a developer's machine it may hold only
  // their own brands. These assertions are about the checked-in dev config; a runtime one is not that.
  if (!parsed.profiles?.['墨点实验室'] || !parsed.profiles?.['莫扬Moyang']) {
    t.skip('sidecar/config.json is a runtime config without the dev brands');
    return;
  }

  assert.equal(parsed.web?.name, '积微');
  assert.notEqual(parsed.web?.name, 'CutLoom');
  assert.equal(raw.includes('CutLoom'), false, 'sidecar/config.json must not contain CutLoom');
  assert.equal(raw.includes('CutLoomSidecar'), false, 'sidecar/config.json must not contain CutLoomSidecar');

  assert.equal(
    parsed.profiles?.['墨点实验室']?.userDataDir,
    '~/Library/Application Support/Inchwise/sidecar/profiles/modian'
  );
  assert.equal(
    parsed.profiles?.['莫扬Moyang']?.userDataDir,
    '~/Library/Application Support/Inchwise/sidecar/profiles/moyang'
  );
  assert.ok(Array.isArray(parsed.batches), 'batches must be an array');
  assert.ok(parsed.batches.flat().includes('tiktok'), 'batches must include tiktok');
  assert.ok(parsed.web?.widgetToken && parsed.web.widgetToken.length >= 24, 'widgetToken must be preserved');
});

test('clean Inchwise profile paths still fall back to CutLoomSidecar on disk when unmigrated', (t) => {
  const repoCfg = path.join(SIDECAR_ROOT, 'config.json');
  if (!fs.existsSync(repoCfg)) {
    t.skip('repo sidecar/config.json not present');
    return;
  }
  // Same reason as above: a runtime-written config has the user's brands, not the dev ones this test needs.
  const repoParsed = JSON.parse(fs.readFileSync(repoCfg, 'utf8'));
  if (!repoParsed.profiles?.['墨点实验室']) {
    t.skip('sidecar/config.json is a runtime config without the dev brands');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-legacy-fallback-'));
  const support = path.join(root, 'Application Support');
  const legacyModian = path.join(support, 'CutLoomSidecar', 'profiles', 'modian');
  fs.mkdirSync(legacyModian, { recursive: true });

  const loaded = loadConfig(repoCfg, { supportRoot: support });
  assert.equal(loaded.profiles['墨点实验室'].userDataDir, legacyModian);
  assert.equal(loaded.web.name, '积微');

  // Once migrated to Inchwise/sidecar via symlink, resolveProfileLocation points to Inchwise/sidecar.
  fs.rmSync(path.join(support, 'CutLoomSidecar'), { recursive: true, force: true });
  const newModian = path.join(support, 'Inchwise', 'sidecar', 'profiles', 'modian');
  fs.mkdirSync(newModian, { recursive: true });
  try {
    fs.symlinkSync('Inchwise/sidecar', path.join(support, 'CutLoomSidecar'));
    assert.equal(resolveProfileDir('modian', support), newModian);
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

test('loadConfig normalizes default CutLoomSidecar userDataDir under custom supportRoot', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-custom-support-'));
  const support = path.join(root, 'Application Support');
  const cfgPath = path.join(root, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    profiles: {
      墨点实验室: {
        key: 'modian',
        chromePort: 9333,
        userDataDir: '~/Library/Application Support/CutLoomSidecar/profiles/modian',
      },
    },
  }));
  const loaded = loadConfig(cfgPath, { supportRoot: support });
  assert.equal(
    loaded.profiles['墨点实验室'].userDataDir,
    path.join(support, 'Inchwise', 'sidecar', 'profiles', 'modian')
  );
  fs.rmSync(root, { recursive: true, force: true });
});

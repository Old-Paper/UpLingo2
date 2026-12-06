import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openSidecarDB } from '../src/db.mjs';
import {
  DEFAULT_LOGIN_WINDOW_MINUTES,
  clearLoginWindow,
  loginWindowActive,
  loginWindowMs,
  markLoginWindow,
} from '../src/login-window.mjs';

function freshDb() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inchwise-m17-'));
  const db = openSidecarDB(path.join(tmp, 'hub.db'));
  return { db, done: () => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

const profile = { key: 'moyang', chromePort: 9334 };

test('loginWindowMs honours the config, falls back sanely, and never returns 0 or NaN', () => {
  assert.equal(loginWindowMs({ loginWindowMinutes: 10 }), 10 * 60 * 1000);
  assert.equal(loginWindowMs({}), DEFAULT_LOGIN_WINDOW_MINUTES * 60 * 1000);
  assert.equal(loginWindowMs(undefined), DEFAULT_LOGIN_WINDOW_MINUTES * 60 * 1000);
  // Nonsense values must not produce an always-expired (0) or never-expiring (NaN) window.
  assert.equal(loginWindowMs({ loginWindowMinutes: 0 }), DEFAULT_LOGIN_WINDOW_MINUTES * 60 * 1000);
  assert.equal(loginWindowMs({ loginWindowMinutes: -5 }), DEFAULT_LOGIN_WINDOW_MINUTES * 60 * 1000);
  assert.equal(loginWindowMs({ loginWindowMinutes: 'abc' }), DEFAULT_LOGIN_WINDOW_MINUTES * 60 * 1000);
  assert.ok(loginWindowMs({ loginWindowMinutes: 0.001 }) >= 60 * 1000, 'at least a minute');
});

test('the marker is per brand, expires on its own, and survives being cleared', () => {
  const { db, done } = freshDb();
  try {
    assert.equal(db.loginKeepAliveActive('moyang'), false);
    markLoginWindow(db, 'moyang', Date.now() + 60_000);
    assert.equal(db.loginKeepAliveActive('moyang'), true);
    // A different brand's browser is a different Chrome: it stays usable.
    assert.equal(db.loginKeepAliveActive('modian'), false);

    clearLoginWindow(db, 'moyang');
    assert.equal(db.loginKeepAliveActive('moyang'), false);

    markLoginWindow(db, 'moyang', Date.now() - 1);
    assert.equal(db.loginKeepAliveActive('moyang'), false);
  } finally { done(); }
});

test('a marker left behind after the browser was closed does not block collecting', async () => {
  const { db, done } = freshDb();
  try {
    markLoginWindow(db, 'moyang', Date.now() + 60_000);
    // Port probe says "no browser here": the sign-in is over even though the marker has not expired.
    const deadPort = async () => { throw new Error('ECONNREFUSED'); };
    assert.equal(await loginWindowActive(db, profile, { fetchImpl: deadPort }), false);
    // …and the stale marker is cleaned up, so the next call does not even need the probe.
    assert.equal(db.loginKeepAliveActive('moyang'), false);

    // A live port means the user is still signing in.
    markLoginWindow(db, 'moyang', Date.now() + 60_000);
    const livePort = async () => ({ ok: true });
    assert.equal(await loginWindowActive(db, profile, { fetchImpl: livePort }), true);
    assert.equal(db.loginKeepAliveActive('moyang'), true, 'a live window is not cleared');
  } finally { done(); }
});

test('no marker means no probe: collecting never waits on the port when nobody is signing in', async () => {
  const { db, done } = freshDb();
  try {
    let probed = false;
    const spy = async () => { probed = true; return { ok: true }; };
    assert.equal(await loginWindowActive(db, profile, { fetchImpl: spy }), false);
    assert.equal(probed, false);
  } finally { done(); }
});

test('a missing profile or key is never a live window', async () => {
  const { db, done } = freshDb();
  try {
    markLoginWindow(db, 'moyang', Date.now() + 60_000);
    assert.equal(await loginWindowActive(db, null), false);
    assert.equal(await loginWindowActive(db, {}), false);
    // An expired marker is not probed either.
    markLoginWindow(db, 'moyang', 0);
    assert.equal(await loginWindowActive(db, profile, { fetchImpl: async () => ({ ok: true }) }), false);
  } finally { done(); }
});

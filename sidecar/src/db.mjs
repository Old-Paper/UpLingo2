import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultSidecarDataDir } from './config.mjs';

export function defaultSidecarDbPath(opts = {}) {
  const platform = opts?.platform ?? process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path;
  const env = opts?.env ?? process.env;
  const dataDir = defaultSidecarDataDir({
    ...opts,
    platform,
    env: { ...env, SIDECAR_DB: '' },
  });
  return pathMod.join(dataDir, 'hub.db');
}

export function openSidecarDB(dbPathArg) {
  const resolvedDefaultDb = defaultSidecarDbPath();
  const dbPath = dbPathArg || process.env.SIDECAR_DB || resolvedDefaultDb;
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  if (dbPath !== ':memory:') {
    restrictToOwner(dbPath, { ownFolder: path.resolve(dbPath) === path.resolve(resolvedDefaultDb) });
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT,
      episode_id TEXT,
      platform TEXT,
      action TEXT,
      result TEXT
    );
    CREATE TABLE IF NOT EXISTS leases (
      brand_key TEXT PRIMARY KEY,
      owner TEXT,
      acquired_at TEXT,
      expires_at TEXT
    );
  `);

  const now = () => new Date().toISOString();

  return {
    db,
    close: () => db.close(),
    log(eid, p, action, result = '') {
      db.prepare('INSERT INTO logs (ts, episode_id, platform, action, result) VALUES (?, ?, ?, ?, ?)')
        .run(now(), eid || '', p || '', action, String(result).slice(0, 2000));
    },
    recentLogs: (eid, n = 40) => db.prepare('SELECT * FROM logs WHERE episode_id=? ORDER BY id DESC LIMIT ?').all(eid, n).reverse(),
    getMeta: (k) => (db.prepare('SELECT value FROM meta WHERE key=?').get(k) || {}).value,
    setMeta: (k, v) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v)),
    /// A login run leaves the browser open so the user can sign in. Background runs (collect / comments) must not
    /// close it meanwhile, or the page the user is looking at vanishes mid-sign-in and the next run opens its own.
    setLoginKeepAlive: (key, untilMs) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`chrome:login:${key}`, String(untilMs)),
    loginKeepAliveActive: (key, nowMs = Date.now()) => {
      const row = db.prepare('SELECT value FROM meta WHERE key=?').get(`chrome:login:${key}`) || {};
      const until = Number(row.value);
      return Number.isFinite(until) && until > nowMs;
    },
    /// One statement, so two processes can't both see the brand's Chrome free and both take it.
    acquireLease(brandKey, owner, ttlMs = 15 * 60000) {
      const tNow = new Date();
      const result = db.prepare(`
        INSERT INTO leases (brand_key, owner, acquired_at, expires_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(brand_key) DO UPDATE SET
          owner=excluded.owner,
          acquired_at=excluded.acquired_at,
          expires_at=excluded.expires_at
        WHERE leases.owner = excluded.owner OR leases.expires_at <= ?
      `).run(brandKey, owner, tNow.toISOString(), new Date(tNow.getTime() + ttlMs).toISOString(), tNow.toISOString());
      return Number(result.changes) > 0;
    },
    releaseLease(brandKey, owner) {
      db.prepare('DELETE FROM leases WHERE brand_key=? AND owner=?').run(brandKey, owner);
    },
  };
}

/// Run logs, titles, links and error text live here: only this user may read them (the database with its WAL files,
/// fixed for files made before this rule too). The folder too, but only the sidecar's own data folder: a custom
/// SIDECAR_DB may sit in a shared folder whose other files aren't ours to lock.
function restrictToOwner(dbPath, { ownFolder }) {
  const dir = path.dirname(dbPath);
  if (ownFolder) try { fs.chmodSync(dir, 0o700); } catch {}
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try { if (fs.existsSync(file)) fs.chmodSync(file, 0o600); } catch {}
  }
  const thumbs = path.join(dir, 'thumbs');
  if (ownFolder) try { if (fs.existsSync(thumbs)) fs.chmodSync(thumbs, 0o700); } catch {}
}

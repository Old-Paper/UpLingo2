import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_RULES_PATH = path.join(__dirname, 'platform-rules.json');

export const OVERRIDE_FILENAME = 'platform-rules.override.json';
export const MAX_OVERRIDE_BYTES = 256 * 1024;
export const BUILTIN_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEA9ejmKEG7XTmDO8bOPaJOA/TvgtpA49x+/eFGM5D/Rtk=',
  '-----END PUBLIC KEY-----',
].join('\n');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

let cachedBuiltIn = null;

export function loadBuiltInPlatformRules() {
  if (cachedBuiltIn) return cachedBuiltIn;
  const raw = fs.readFileSync(BUILTIN_RULES_PATH, 'utf8');
  cachedBuiltIn = JSON.parse(raw);
  return cachedBuiltIn;
}

export function hasForbiddenKeys(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeys(item));
  }
  const keys = Object.getOwnPropertyNames(value);
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys(value[key])) return true;
  }
  return false;
}

function sortValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sortValue(item));
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = sortValue(value[key]);
  }
  return sorted;
}

export function canonicalJsonBytes(value) {
  return Buffer.from(JSON.stringify(sortValue(value)), 'utf8');
}

export function verifyOverrideSignature(rulesObj, signatureB64, publicKeyPem = BUILTIN_PUBLIC_KEY_PEM) {
  if (!rulesObj || typeof rulesObj !== 'object' || Array.isArray(rulesObj)) return false;
  if (typeof signatureB64 !== 'string' || !signatureB64.trim()) return false;
  if (hasForbiddenKeys(rulesObj)) return false;
  try {
    const keyObj = crypto.createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(signatureB64.trim(), 'base64');
    if (sigBuf.length === 0) return false;
    return crypto.verify(null, canonicalJsonBytes(rulesObj), keyObj, sigBuf);
  } catch {
    return false;
  }
}

function mergePlainObjects(base, override) {
  const out = { ...base };
  for (const key of Object.keys(override)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const baseVal = base[key];
    const nextVal = override[key];
    if (
      baseVal &&
      typeof baseVal === 'object' &&
      !Array.isArray(baseVal) &&
      nextVal &&
      typeof nextVal === 'object' &&
      !Array.isArray(nextVal)
    ) {
      out[key] = mergePlainObjects(baseVal, nextVal);
    } else if (typeof nextVal === 'string' || typeof nextVal === 'number' || typeof nextVal === 'boolean') {
      out[key] = nextVal;
    } else if (
      nextVal &&
      typeof nextVal === 'object' &&
      !Array.isArray(nextVal) &&
      baseVal === undefined
    ) {
      out[key] = mergePlainObjects({}, nextVal);
    }
  }
  return out;
}

export function getPlatformRules({
  dataDir = process.env.INCHWISE_SIDECAR_DATA_DIR || '',
  publicKeyPem = BUILTIN_PUBLIC_KEY_PEM,
  maxBytes = MAX_OVERRIDE_BYTES,
} = {}) {
  const builtIn = loadBuiltInPlatformRules();
  const dir = typeof dataDir === 'string' ? dataDir.trim() : '';
  if (!dir) return builtIn;

  const overridePath = path.join(dir, OVERRIDE_FILENAME);
  try {
    const dirStat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return builtIn;
    const fileStat = fs.lstatSync(overridePath);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return builtIn;
    if (fileStat.size <= 0 || fileStat.size > maxBytes) return builtIn;

    const raw = fs.readFileSync(overridePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return builtIn;
    if (hasForbiddenKeys(parsed)) return builtIn;

    const candidateRules = parsed.rules;
    const signature = parsed.signature;
    if (!candidateRules || typeof candidateRules !== 'object' || Array.isArray(candidateRules)) {
      return builtIn;
    }
    if (candidateRules.platforms !== undefined) {
      if (
        !candidateRules.platforms ||
        typeof candidateRules.platforms !== 'object' ||
        Array.isArray(candidateRules.platforms)
      ) {
        return builtIn;
      }
    }
    if (!verifyOverrideSignature(candidateRules, signature, publicKeyPem)) {
      return builtIn;
    }
    return {
      version: typeof candidateRules.version === 'number' ? candidateRules.version : builtIn.version,
      platforms: mergePlainObjects(builtIn.platforms || {}, candidateRules.platforms || {}),
    };
  } catch {
    return builtIn;
  }
}

export function buildLoginPages(rules = loadBuiltInPlatformRules()) {
  const out = {};
  const platforms = rules?.platforms || {};
  for (const [slug, cfg] of Object.entries(platforms)) {
    if (cfg && typeof cfg.loginUrl === 'string' && cfg.loginUrl) {
      out[slug] = cfg.loginUrl;
    }
  }
  return out;
}

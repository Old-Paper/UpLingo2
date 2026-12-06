import { isDemoBridgeActive, type AccountDto } from '../api';
import { normalizePlatformName } from '../components/sketchbook/PlatformLogo';
import { addDaysToCivilDay } from './followerTrends';

const MAX_NUMERIC_VALUE = 1_000_000_000_000;

export function parseChineseNumberSync(raw: string): number | null {
  const text = raw
    .replace(/[\u3000\u00A0]/g, ' ')
    .trim()
    .replace(/[,，]/g, '');
  if (!text || text.startsWith('-')) return null;
  const match = /^\+?\s*(\d+(?:\.\d+)?|\.\d+)\s*(万|w|W|千|k|K)?$/.exec(text);
  if (!match) return null;
  const numPart = match[1];
  const unit = match[2];
  if (!unit && numPart.includes('.')) return null;
  const base = Number(numPart);
  const factor =
    unit === '万' || unit === 'w' || unit === 'W'
      ? 10_000
      : unit === '千' || unit === 'k' || unit === 'K'
        ? 1_000
        : 1;
  const result = Math.round(base * factor);
  if (!Number.isFinite(result) || result < 0 || result > MAX_NUMERIC_VALUE) {
    return null;
  }
  return result;
}

const WEEKDAY_CHAR_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 0,
  天: 0,
};

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function formatCivilDayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const wd = WEEKDAY_LABELS[dt.getUTCDay()] ?? '';
  return `${day} ${wd}`;
}

function validateCivilDate(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseRelativeDateSync(
  rawToken: string,
  todayDay: string,
): { day: string; label: string } | null {
  const token = rawToken.trim();
  if (!token) return null;

  if (token === '今天' || token.toLowerCase() === 'today') {
    return { day: todayDay, label: formatCivilDayLabel(todayDay) };
  }
  if (token === '明天' || token === '明日' || token.toLowerCase() === 'tomorrow') {
    const d = addDaysToCivilDay(todayDay, 1);
    return { day: d, label: formatCivilDayLabel(d) };
  }
  if (token === '后天') {
    const d = addDaysToCivilDay(todayDay, 2);
    return { day: d, label: formatCivilDayLabel(d) };
  }
  if (token === '大后天') {
    const d = addDaysToCivilDay(todayDay, 3);
    return { day: d, label: formatCivilDayLabel(d) };
  }
  if (token === '昨天') {
    const d = addDaysToCivilDay(todayDay, -1);
    return { day: d, label: formatCivilDayLabel(d) };
  }

  // 周一..周日 / 星期一..星期日 / 下周一..下周日
  const wdMatch = /^(下)?(?:周|星期)([一二三四五六日天])$/.exec(token);
  if (wdMatch) {
    const isNextWeek = Boolean(wdMatch[1]);
    const targetDow = WEEKDAY_CHAR_MAP[wdMatch[2]];
    const tm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayDay);
    if (tm && targetDow !== undefined) {
      const todayUtc = new Date(Date.UTC(Number(tm[1]), Number(tm[2]) - 1, Number(tm[3])));
      const curDow = todayUtc.getUTCDay(); // 0=Sun..6=Sat
      let offset: number;
      if (isNextWeek) {
        // Next Monday is ((8 - curDow) % 7 || 7) days away if Sun=0 -> Monday is +1?
        // Using ISO week (Mon=1..Sun=7): days until next Monday = 8 - isoCur
        const isoCur = curDow === 0 ? 7 : curDow;
        const isoTarget = targetDow === 0 ? 7 : targetDow;
        offset = 7 - isoCur + isoTarget;
      } else {
        offset = (targetDow - curDow + 7) % 7;
        if (offset === 0) offset = 7;
      }
      const d = addDaysToCivilDay(todayDay, offset);
      return { day: d, label: formatCivilDayLabel(d) };
    }
  }

  // YYYY-MM-DD or YYYY/MM/DD
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(token);
  if (ymd) {
    const valid = validateCivilDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    if (valid) return { day: valid, label: formatCivilDayLabel(valid) };
    return null;
  }

  // MM-DD or MM/DD or M月D日 (roll over to next year when scheduling across year-end)
  const md = /^(\d{1,2})[-/](\d{1,2})$/.exec(token) ?? /^(\d{1,2})月(\d{1,2})[日号]?$/.exec(token);
  if (md) {
    const curYear = Number(todayDay.slice(0, 4)) || new Date().getFullYear();
    const monthNum = Number(md[1]);
    const dayNum = Number(md[2]);
    let valid = validateCivilDate(curYear, monthNum, dayNum);
    if (valid && valid < addDaysToCivilDay(todayDay, -60)) {
      valid = validateCivilDate(curYear + 1, monthNum, dayNum) ?? valid;
    }
    if (valid) return { day: valid, label: formatCivilDayLabel(valid) };
    return null;
  }

  return null;
}

export type ParsedPaletteCommand =
  | {
      kind: 'recordFollowers';
      followersRaw: string;
      previewCount: number | null;
      selectorTokens: string[];
      candidates: AccountDto[];
      incompleteHint: string | null;
    }
  | {
      kind: 'createSchedule';
      scheduledDay: string;
      dayLabel: string;
      title: string;
      incompleteHint: string | null;
    }
  | {
      kind: 'openShareCard';
    };

function accountMatchesAllTokens(acc: AccountDto, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const plat = normalizePlatformName(acc.platform).toLowerCase();
  const haystack = [
    acc.brand,
    acc.platform,
    plat,
    acc.displayName,
  ]
    .join(' ')
    .toLowerCase();
  return tokens.every((tok) => {
    const normTok = normalizePlatformName(tok).toLowerCase();
    const rawTok = tok.toLowerCase();
    return haystack.includes(rawTok) || haystack.includes(normTok);
  });
}

export function parsePaletteCommand(
  rawQuery: string,
  accounts: readonly AccountDto[],
  todayDay: string,
): ParsedPaletteCommand | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  // 1. Open growth share card
  if (/^(?:战报|分享|增长战报|生成战报)$/i.test(trimmed)) {
    return { kind: 'openShareCard' };
  }

  // 2. Record followers: "记粉 ..." or "jf ..."
  const jfMatch = /^(?:记粉|jf)(?:\s+(.*))?$/i.exec(trimmed);
  if (jfMatch) {
    const rest = (jfMatch[1] ?? '').trim();
    const enabledAccounts = accounts.filter((a) => a.enabled);
    if (!rest) {
      return {
        kind: 'recordFollowers',
        followersRaw: '',
        previewCount: null,
        selectorTokens: [],
        candidates: enabledAccounts,
        incompleteHint: '格式：记粉 [平台/品牌] 粉丝数（例：记粉 B站 1.28万）',
      };
    }

    const rawParts = rest.split(/\s+/).filter(Boolean);
    const parts = [...rawParts];
    if (
      parts.length >= 2 &&
      /^(?:万|w|W|千|k|K)$/.test(parts[parts.length - 1])
    ) {
      const unitTok = parts.pop()!;
      parts[parts.length - 1] = `${parts[parts.length - 1]}${unitTok}`;
    }
    const lastToken = parts[parts.length - 1] ?? '';
    const parsedNum = parseChineseNumberSync(lastToken);
    if (parsedNum === null) {
      return {
        kind: 'recordFollowers',
        followersRaw: '',
        previewCount: null,
        selectorTokens: parts,
        candidates: enabledAccounts.filter((a) => accountMatchesAllTokens(a, parts)),
        incompleteHint: '请在末尾输入粉丝数（支持整数或 1.28万 / 8.5k）',
      };
    }

    const selectorTokens = parts.slice(0, -1);
    const candidates = enabledAccounts.filter((a) =>
      accountMatchesAllTokens(a, selectorTokens),
    );
    return {
      kind: 'recordFollowers',
      followersRaw: lastToken,
      previewCount: parsedNum,
      selectorTokens,
      candidates,
      incompleteHint:
        candidates.length === 0
          ? `未找到匹配「${selectorTokens.join(' ')}」的启用账号`
          : null,
    };
  }

  // 3. Create publish schedule: "排期 ..." or "pq ..."
  const pqMatch = /^(?:排期|pq)(?:\s+(.*))?$/i.exec(trimmed);
  if (pqMatch) {
    const rest = (pqMatch[1] ?? '').trim();
    const defaultTomorrow = addDaysToCivilDay(todayDay, 1);
    if (!rest) {
      return {
        kind: 'createSchedule',
        scheduledDay: defaultTomorrow,
        dayLabel: formatCivilDayLabel(defaultTomorrow),
        title: '',
        incompleteHint: '格式：排期 [今天/明天/周五/MM-DD] 选题标题',
      };
    }

    const parts = rest.split(/\s+/).filter(Boolean);
    const maybeDate = parseRelativeDateSync(parts[0], todayDay);
    if (maybeDate) {
      const title = parts.slice(1).join(' ').trim();
      return {
        kind: 'createSchedule',
        scheduledDay: maybeDate.day,
        dayLabel: maybeDate.label,
        title,
        incompleteHint: title ? null : '请继续输入排期选题标题',
      };
    }

    return {
      kind: 'createSchedule',
      scheduledDay: defaultTomorrow,
      dayLabel: formatCivilDayLabel(defaultTomorrow),
      title: rest,
      incompleteHint: null,
    };
  }

  return null;
}

export const RECENT_PALETTE_STORAGE_KEY = 'inchwise.ui.recentPaletteIds';
const MAX_RECENT_PALETTE_ITEMS = 5;

export interface RecentPaletteEntry {
  kind: 'work' | 'benchmark' | 'account';
  id: string;
}

export function readRecentPaletteEntries(): RecentPaletteEntry[] {
  try {
    const raw = window.localStorage.getItem(RECENT_PALETTE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: RecentPaletteEntry[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        ('kind' in item) &&
        ('id' in item) &&
        ((item as RecentPaletteEntry).kind === 'work' ||
          (item as RecentPaletteEntry).kind === 'benchmark' ||
          (item as RecentPaletteEntry).kind === 'account') &&
        typeof (item as RecentPaletteEntry).id === 'string' &&
        (item as RecentPaletteEntry).id.trim().length > 0
      ) {
        valid.push({
          kind: (item as RecentPaletteEntry).kind,
          id: (item as RecentPaletteEntry).id.trim(),
        });
      }
      if (valid.length >= MAX_RECENT_PALETTE_ITEMS) break;
    }
    return valid;
  } catch {
    return [];
  }
}

export function recordRecentPaletteEntry(entry: RecentPaletteEntry): RecentPaletteEntry[] {
  const prev = readRecentPaletteEntries();
  if (isDemoBridgeActive()) {
    return prev;
  }
  const next = [
    entry,
    ...prev.filter((e) => !(e.kind === entry.kind && e.id === entry.id)),
  ].slice(0, MAX_RECENT_PALETTE_ITEMS);
  try {
    window.localStorage.setItem(RECENT_PALETTE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

const TRAILING_SHARE_PUNCT = /[.,!?;:'"]+$/;

function isValidShareHostname(hostname: string): boolean {
  if (!hostname) return false;
  if (hostname === 'localhost') return true;
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true;
  if (hostname.startsWith('.') || hostname.endsWith('.') || !hostname.includes('.')) {
    return false;
  }
  const labels = hostname.split('.');
  return labels.every(
    (label) =>
      label.length > 0 &&
      !label.startsWith('-') &&
      !label.endsWith('-') &&
      /^[a-z0-9-]+$/i.test(label),
  );
}

const SHARE_URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

/**
 * Extracts the first valid HTTP(S) URL from raw input or Chinese platform share text
 * (e.g. `7.43 复制打开抖音… https://v.douyin.com/xxx/，复制打开`), stopping before
 * whitespace or non-ASCII CJK text, preserving balanced parentheses inside URLs,
 * stripping unmatched trailing delimiters and punctuation, and skipping malformed URL-like tokens.
 */
export function extractShareUrl(raw: string): string | null {
  for (const m of raw.matchAll(SHARE_URL_RE)) {
    let cleaned = m[0];
    while (cleaned.length > 0) {
      const prev = cleaned;
      cleaned = cleaned.replace(TRAILING_SHARE_PUNCT, '');
      if (cleaned.endsWith(')')) {
        const opens = (cleaned.match(/\(/g) ?? []).length;
        const closes = (cleaned.match(/\)/g) ?? []).length;
        if (closes > opens) cleaned = cleaned.slice(0, -1);
      }
      if (cleaned.endsWith(']')) {
        const opens = (cleaned.match(/\[/g) ?? []).length;
        const closes = (cleaned.match(/\]/g) ?? []).length;
        if (closes > opens) cleaned = cleaned.slice(0, -1);
      }
      if (cleaned === prev) break;
    }
    try {
      const parsed = new URL(cleaned);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        isValidShareHostname(parsed.hostname)
      ) {
        return cleaned;
      }
    } catch {
      // Continue scanning subsequent matches in multi-URL text
    }
  }
  return null;
}

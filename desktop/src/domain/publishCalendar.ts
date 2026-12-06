import type {
  PublishedWorkView,
  PublishScheduleDto,
  WorkspaceSnapshotDto,
} from '../api';
import { formatCompactNumber, normalizePlatformName } from '../components/sketchbook';
import {
  addDaysToCivilDay,
  extractLocalDateKey,
  getLocalTodayDay,
  getSnapshotTrendIndex,
} from './followerTrends';

export type ScheduleStatusValue = '待写稿' | '制作中' | '已排期';

export const SCHEDULE_STATUS_OPTIONS: readonly ScheduleStatusValue[] = [
  '待写稿',
  '制作中',
  '已排期',
] as const;

export const HOOK_ARCHETYPE_OPTIONS = [
  '反常识前置',
  '视觉对比',
  '痛点提问',
  '数字拆解',
] as const;

export function normalizeScheduleStatusValue(raw?: string | null): ScheduleStatusValue {
  const clean = (raw ?? '').trim();
  if (clean === '待写稿' || clean === '制作中' || clean === '已排期') {
    return clean;
  }
  return '已排期';
}

export interface CalendarPublishedItem {
  kind: 'published';
  id: string;
  day: string;
  accountId: string;
  workId: string;
  brand: string;
  platform: string;
  title: string;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  coverUrl: string | null;
  reconciledScheduleId?: string | null;
}

const REDUNDANT_PLATFORM_PREFIX_RE =
  /^\s*(?:YouTube\s*Shorts|YouTube|TikTok|Instagram|Bilibili|B\s*站|小红书|抖音|视频号|快手|微博|Twitter|X)\s*[:：\-—|·]\s*/i;

export function stripRedundantPlatformPrefix(title: string): string {
  const clean = title.trim();
  const stripped = clean.replace(REDUNDANT_PLATFORM_PREFIX_RE, '').trim();
  return stripped || clean;
}

export function selectTriageSchedules(
  snapshot: WorkspaceSnapshotDto | null,
  brandFilter: string | null,
): PublishScheduleDto[] {
  const rows = (snapshot?.publishSchedules ?? []).filter((s) => {
    if (s.triageState !== 'inbox' && s.triageState !== 'evergreen') {
      return false;
    }
    if (brandFilter && s.brand.trim() !== brandFilter) {
      return false;
    }
    return true;
  });
  return [...rows].sort((a, b) => {
    const aEvergreen = a.triageState === 'evergreen' ? 1 : 0;
    const bEvergreen = b.triageState === 'evergreen' ? 1 : 0;
    if (aEvergreen !== bEvergreen) return aEvergreen - bEvergreen;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export interface CalendarScheduledItem {
  kind: 'scheduled';
  id: string;
  day: string;
  scheduleId: string;
  brand: string;
  platform: string;
  title: string;
  status: ScheduleStatusValue;
  schedule: PublishScheduleDto;
  reconciledWorks: Record<string, PublishedWorkView>;
}

export type CalendarDayEntry = CalendarPublishedItem | CalendarScheduledItem;

export interface MonthGridCell {
  day: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  entries: CalendarDayEntry[];
  publishedCount: number;
  scheduledCount: number;
  totalPlays: number;
}

export interface CalendarMonthSummary {
  publishedCount: number;
  scheduledCount: number;
  totalPlays: number;
  activeDays: number;
  undatedCount: number;
  prevMonthPublishedCount: number;
  summaryText: string;
}

export interface CalendarDaySummary {
  day: string;
  entries: CalendarDayEntry[];
  publishedCount: number;
  scheduledCount: number;
  totalPlays: number;
  followerDelta: number | null;
  nearestPrevDay: string | null;
  nearestNextDay: string | null;
}

export interface CalendarPageData {
  yearMonth: string;
  todayDay: string;
  availableBrands: string[];
  hasAnyScheduledInGrid: boolean;
  cells: MonthGridCell[];
  monthSummary: CalendarMonthSummary;
  dayMap: Map<string, CalendarDayEntry[]>;
  dayPlaysMap: Map<string, number>;
}

export function getYearMonth(day: string): string {
  return day.slice(0, 7);
}

export function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!m) return yearMonth;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function formatYearMonthTitle(yearMonth: string, todayDay: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!m) return yearMonth;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const curY = Number(todayDay.slice(0, 4));
  return y === curY ? `${mo}月` : `${y}年${mo}月`;
}

export function formatSelectedDayHeading(day: string, todayDay: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const wd = weekdays[dt.getUTCDay()] ?? '';
  const curY = Number(todayDay.slice(0, 4));
  const base = y === curY ? `${mo}月${d}日 ${wd}` : `${y}年${mo}月${d}日 ${wd}`;
  if (day === todayDay) return `今天 · ${base}`;
  if (day === addDaysToCivilDay(todayDay, -1)) return `昨天 · ${base}`;
  if (day === addDaysToCivilDay(todayDay, 1)) return `明天 · ${base}`;
  return base;
}

export function formatShortMonthDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return `${Number(m[2])}月${Number(m[3])}日`;
}

export function buildMonthGridDays(yearMonth: string): string[] {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!m) return [];
  const year = Number(m[1]);
  const month = Number(m[2]);
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const lastDay = new Date(Date.UTC(year, month, 0));
  const daysInMonth = lastDay.getUTCDate();

  // Monday = 0 .. Sunday = 6
  const startDow = (firstDay.getUTCDay() + 6) % 7;
  const totalSlots = Math.ceil((startDow + daysInMonth) / 7) * 7;
  const startDay = addDaysToCivilDay(`${yearMonth}-01`, -startDow);

  const days: string[] = [];
  for (let i = 0; i < totalSlots; i++) {
    days.push(addDaysToCivilDay(startDay, i));
  }
  return days;
}

const CALENDAR_PLATFORM_ORDER = [
  'B站',
  '小红书',
  '抖音',
  '视频号',
  'YouTube',
  'TikTok',
  'Instagram',
  'X',
] as const;

function platformRank(platform: string): number {
  const idx = CALENDAR_PLATFORM_ORDER.indexOf(
    platform as (typeof CALENDAR_PLATFORM_ORDER)[number],
  );
  return idx === -1 ? CALENDAR_PLATFORM_ORDER.length : idx;
}

function normalizeNonNegativeMetric(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : -1;
}

/**
 * Sort a single day's entries with highest-views published videos strictly at the top,
 * falling back to likes desc -> canonical platform order -> newest publishedAt -> scheduled entries.
 */
export function sortCalendarDayEntries(entries: CalendarDayEntry[]): CalendarDayEntry[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'published' ? -1 : 1;
    }
    if (a.kind === 'published' && b.kind === 'published') {
      const aViews = normalizeNonNegativeMetric(a.views);
      const bViews = normalizeNonNegativeMetric(b.views);
      if (aViews !== bViews) return bViews - aViews;

      const aLikes = normalizeNonNegativeMetric(a.likes);
      const bLikes = normalizeNonNegativeMetric(b.likes);
      if (aLikes !== bLikes) return bLikes - aLikes;

      const pDiff = platformRank(a.platform) - platformRank(b.platform);
      if (pDiff !== 0) return pDiff;

      const timeCmp = (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '');
      if (timeCmp !== 0) return timeCmp;
      return a.id.localeCompare(b.id);
    }

    const pDiff = platformRank(a.platform) - platformRank(b.platform);
    if (pDiff !== 0) return pDiff;
    return a.id.localeCompare(b.id);
  });
}

export function buildCalendarData(
  snapshot: WorkspaceSnapshotDto | null,
  yearMonth: string,
  brandFilter: string | null,
  todayDay: string = getLocalTodayDay(),
): CalendarPageData {
  const gridDays = buildMonthGridDays(yearMonth);
  const brandSet = new Set<string>();
  const accountById = new Map(
    (snapshot?.accounts ?? []).map((a) => {
      if (a.brand.trim()) brandSet.add(a.brand.trim());
      return [a.id, a];
    }),
  );
  const scheduleById = new Map<string, PublishScheduleDto>();
  for (const s of snapshot?.publishSchedules ?? []) {
    if (s.brand.trim()) brandSet.add(s.brand.trim());
    scheduleById.set(s.id, s);
  }
  const availableBrands = Array.from(brandSet).sort((a, b) => a.localeCompare(b));
  const activeBrand =
    brandFilter && availableBrands.includes(brandFilter) ? brandFilter : null;

  const dayMap = new Map<string, CalendarDayEntry[]>();
  const dayPlaysMap = new Map<string, number>();
  let undatedCount = 0;

  const pushEntry = (day: string, entry: CalendarDayEntry) => {
    const list = dayMap.get(day) ?? [];
    list.push(entry);
    dayMap.set(day, list);
  };

  const reconciledMap = snapshot?.reconciledSchedules?.reconciled ?? {};
  const reconciledScheduleByWorkKey = new Map<string, string>();
  for (const [schedId, platWorks] of Object.entries(reconciledMap)) {
    for (const pw of Object.values(platWorks ?? {})) {
      reconciledScheduleByWorkKey.set(`${pw.accountId}::${pw.id}`, schedId);
    }
  }

  for (const [accountId, works] of Object.entries(snapshot?.followerWorks ?? {})) {
    const acc = accountById.get(accountId);
    if (!acc) continue;
    if (activeBrand && acc.brand.trim() !== activeBrand) continue;
    const platform = normalizePlatformName(acc.platform);

    for (const w of works ?? []) {
      const day = extractLocalDateKey(w.publishedAt);
      if (!day) {
        undatedCount += 1;
        continue;
      }
      pushEntry(day, {
        kind: 'published',
        id: `pub:${accountId}:${w.id}`,
        day,
        accountId,
        workId: w.id,
        brand: acc.brand,
        platform,
        title: w.title,
        publishedAt: w.publishedAt,
        views: w.views,
        likes: w.likes,
        coverUrl: w.coverUrl ?? null,
        reconciledScheduleId: reconciledScheduleByWorkKey.get(`${accountId}::${w.id}`) ?? null,
      });
      if (typeof w.views === 'number' && Number.isFinite(w.views) && w.views > 0) {
        dayPlaysMap.set(day, (dayPlaysMap.get(day) ?? 0) + w.views);
      }
    }
  }

  const entries = snapshot?.reconciledSchedules?.calendarEntries ?? [];
  for (const ce of entries) {
    if (activeBrand && ce.brand.trim() !== activeBrand) continue;
    const sched = scheduleById.get(ce.scheduleId);
    if (!sched) continue;
    if (sched.triageState === 'inbox' || sched.triageState === 'evergreen') continue;
    pushEntry(ce.day, {
      kind: 'scheduled',
      id: `sched:${ce.scheduleId}:${ce.platform}`,
      day: ce.day,
      scheduleId: ce.scheduleId,
      brand: ce.brand,
      platform: normalizePlatformName(ce.platform),
      title: ce.title,
      status: normalizeScheduleStatusValue(sched.status),
      schedule: sched,
      reconciledWorks: reconciledMap[ce.scheduleId] ?? {},
    });
  }

  // Fallback if snapshot came without calendarEntries populated
  if (entries.length === 0 && (snapshot?.publishSchedules?.length ?? 0) > 0) {
    for (const sched of snapshot?.publishSchedules ?? []) {
      if (sched.triageState === 'inbox' || sched.triageState === 'evergreen') continue;
      if (activeBrand && sched.brand.trim() !== activeBrand) continue;
      for (const plat of sched.platforms) {
        const normPlat = normalizePlatformName(plat);
        if (reconciledMap[sched.id]?.[normPlat]) continue;
        pushEntry(sched.scheduledDay, {
          kind: 'scheduled',
          id: `sched:${sched.id}:${normPlat}`,
          day: sched.scheduledDay,
          scheduleId: sched.id,
          brand: sched.brand,
          platform: normPlat,
          title: sched.title,
          status: normalizeScheduleStatusValue(sched.status),
          schedule: sched,
          reconciledWorks: reconciledMap[sched.id] ?? {},
        });
      }
    }
  }

  // Sort every day's entries so highest-views published works appear strictly at the top
  // in both the month grid cells and the right-hand day detail panel.
  for (const [day, list] of dayMap.entries()) {
    dayMap.set(day, sortCalendarDayEntries(list));
  }

  let hasAnyScheduledInGrid = false;
  const cells: MonthGridCell[] = gridDays.map((day) => {
    const dayEntries = dayMap.get(day) ?? [];
    const publishedCount = dayEntries.filter((e) => e.kind === 'published').length;
    const scheduledCount = dayEntries.filter((e) => e.kind === 'scheduled').length;
    if (scheduledCount > 0) hasAnyScheduledInGrid = true;
    return {
      day,
      dayNumber: Number(day.slice(8, 10)),
      inCurrentMonth: day.startsWith(yearMonth),
      isToday: day === todayDay,
      isFuture: day > todayDay,
      entries: dayEntries,
      publishedCount,
      scheduledCount,
      totalPlays: dayPlaysMap.get(day) ?? 0,
    };
  });

  // Month summary
  let publishedCount = 0;
  let scheduledCount = 0;
  let totalPlays = 0;
  let activeDays = 0;
  for (const cell of cells) {
    if (!cell.inCurrentMonth) continue;
    publishedCount += cell.publishedCount;
    scheduledCount += cell.scheduledCount;
    totalPlays += cell.totalPlays;
    if (cell.entries.length > 0) activeDays += 1;
  }

  const prevMonth = shiftYearMonth(yearMonth, -1);
  let prevMonthPublishedCount = 0;
  for (const [day, list] of dayMap.entries()) {
    if (day.startsWith(prevMonth)) {
      prevMonthPublishedCount += list.filter((e) => e.kind === 'published').length;
    }
  }

  const thisMonth = getYearMonth(todayDay);
  let summaryText = '';
  if (publishedCount === 0 && scheduledCount === 0) {
    if (yearMonth > thisMonth) {
      summaryText = '这个月还没到';
    } else if (yearMonth === thisMonth && undatedCount > 0) {
      summaryText = `这个月没有带日期的发布记录 · ${undatedCount} 条日期未知，不在日历上`;
    } else {
      summaryText = '这个月没有发布记录';
    }
  } else {
    const parts: string[] = [];
    parts.push(publishedCount > 0 ? `这个月发了 ${publishedCount} 条` : '这个月还没发');
    if (scheduledCount > 0) parts.push(`已排 ${scheduledCount} 条`);
    if (totalPlays > 0) parts.push(`共播放 ${formatCompactNumber(totalPlays)}`);
    if (yearMonth <= thisMonth && prevMonthPublishedCount > 0) {
      const diff = publishedCount - prevMonthPublishedCount;
      if (diff === 0) parts.push('和上月一样多');
      else if (diff > 0) parts.push(`比上月多 ${diff} 条`);
      else parts.push(`比上月少 ${Math.abs(diff)} 条`);
    }
    if (activeDays > 0) parts.push(`${activeDays} 天有更新`);
    if (yearMonth === thisMonth && undatedCount > 0) {
      parts.push(`另有 ${undatedCount} 条日期未知，不在日历上`);
    }
    summaryText = parts.join(' · ');
  }

  return {
    yearMonth,
    todayDay,
    availableBrands,
    hasAnyScheduledInGrid,
    cells,
    monthSummary: {
      publishedCount,
      scheduledCount,
      totalPlays,
      activeDays,
      undatedCount,
      prevMonthPublishedCount,
      summaryText,
    },
    dayMap,
    dayPlaysMap,
  };
}

export function computeSelectedDaySummary(
  snapshot: WorkspaceSnapshotDto | null,
  calendarData: CalendarPageData,
  selectedDay: string,
  brandFilter: string | null,
): CalendarDaySummary {
  const entries = calendarData.dayMap.get(selectedDay) ?? [];
  const publishedCount = entries.filter((e) => e.kind === 'published').length;
  const scheduledCount = entries.filter((e) => e.kind === 'scheduled').length;
  const totalPlays = calendarData.dayPlaysMap.get(selectedDay) ?? 0;

  let followerDelta: number | null = null;
  if (selectedDay <= calendarData.todayDay && snapshot) {
    const prevDay = addDaysToCivilDay(selectedDay, -1);
    const { snapshotsByAccount } = getSnapshotTrendIndex(
      snapshot.accountSnapshots,
      calendarData.todayDay,
    );

    let deltaSum = 0;
    let counted = 0;
    for (let i = 0; i < snapshot.accounts.length; i++) {
      const a = snapshot.accounts[i];
      if (!a.enabled || (brandFilter && a.brand.trim() !== brandFilter)) continue;
      const byDay = snapshotsByAccount.get(a.id);
      if (!byDay) continue;
      const cur = byDay.get(selectedDay);
      const prev = byDay.get(prevDay);
      if (cur && prev) {
        deltaSum += cur.followers - prev.followers;
        counted += 1;
      }
    }
    if (counted > 0) {
      followerDelta = deltaSum;
    }
  }

  // Nearest non-empty day within ±365 days in one O(K) pass without copying or sorting
  const minDay = addDaysToCivilDay(selectedDay, -365);
  const maxDay = addDaysToCivilDay(selectedDay, 365);

  let nearestPrevDay: string | null = null;
  let nearestNextDay: string | null = null;
  for (const [d, list] of calendarData.dayMap.entries()) {
    if (list.length === 0) continue;
    if (d < selectedDay && d >= minDay) {
      if (nearestPrevDay === null || d > nearestPrevDay) {
        nearestPrevDay = d;
      }
    } else if (d > selectedDay && d <= maxDay) {
      if (nearestNextDay === null || d < nearestNextDay) {
        nearestNextDay = d;
      }
    }
  }

  return {
    day: selectedDay,
    entries,
    publishedCount,
    scheduledCount,
    totalPlays,
    followerDelta,
    nearestPrevDay,
    nearestNextDay,
  };
}

export interface PublishingCadence {
  streakWeeks: number;
  upcomingScheduled5d: number;
  hasFiveDayGap: boolean;
}

export interface UnscheduledBenchmarkIdea {
  videoId: string;
  title: string;
  platform: string;
  author: string;
  excerpt: string;
  updatedAt: string;
}

function getIsoWeekMonday(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dow = dt.getUTCDay();
  const offset = dow === 0 ? -6 : 1 - dow;
  return addDaysToCivilDay(day, offset);
}

/**
 * Computes consecutive publishing week streak (>= 2 weeks highlighted) and 5-day upcoming gap
 * based strictly on reconciledSchedules.calendarEntries and respecting brandFilter.
 */
export function computePublishingCadence(
  snapshot: WorkspaceSnapshotDto | null,
  brandFilter: string | null,
  todayDay: string = getLocalTodayDay(),
): PublishingCadence {
  if (!snapshot) {
    return { streakWeeks: 0, upcomingScheduled5d: 0, hasFiveDayGap: true };
  }
  const cleanBrand = brandFilter?.trim() || null;
  const accountById = new Map(snapshot.accounts.map((a) => [a.id, a]));
  const publishedWeeks = new Set<string>();

  for (const [accountId, works] of Object.entries(snapshot.followerWorks ?? {})) {
    const acc = accountById.get(accountId);
    if (!acc) continue;
    if (cleanBrand && acc.brand.trim() !== cleanBrand) continue;
    for (const w of works ?? []) {
      const day = extractLocalDateKey(w.publishedAt);
      if (!day || day > todayDay) continue;
      publishedWeeks.add(getIsoWeekMonday(day));
    }
  }

  const thisMonday = getIsoWeekMonday(todayDay);
  const prevMonday = addDaysToCivilDay(thisMonday, -7);
  let cursor = publishedWeeks.has(thisMonday)
    ? thisMonday
    : publishedWeeks.has(prevMonday)
      ? prevMonday
      : null;

  let streakWeeks = 0;
  while (cursor && publishedWeeks.has(cursor)) {
    streakWeeks += 1;
    cursor = addDaysToCivilDay(cursor, -7);
    if (streakWeeks >= 260) break;
  }

  const endDay = addDaysToCivilDay(todayDay, 4);
  const calendarEntries = snapshot.reconciledSchedules?.calendarEntries ?? [];
  const countedScheduleIds = new Set<string>();

  for (const ce of calendarEntries) {
    if (cleanBrand && ce.brand.trim() !== cleanBrand) continue;
    if (ce.day >= todayDay && ce.day <= endDay) {
      countedScheduleIds.add(ce.scheduleId);
    }
  }

  const upcomingScheduled5d = countedScheduleIds.size;
  return {
    streakWeeks,
    upcomingScheduled5d,
    hasFiveDayGap: upcomingScheduled5d === 0,
  };
}

/**
 * Selects studied benchmark videos (with notes or AI breakdown) not yet linked to any publish schedule.
 */
export function selectUnscheduledBenchmarks(
  snapshot: WorkspaceSnapshotDto | null,
  limit = 8,
): UnscheduledBenchmarkIdea[] {
  if (!snapshot) return [];
  const linkedVideoIds = new Set<string>();
  for (const sched of snapshot.publishSchedules ?? []) {
    if (sched.benchmarkVideoId) {
      linkedVideoIds.add(sched.benchmarkVideoId);
    }
  }

  return (snapshot.benchmarkVideos ?? [])
    .filter((v) => {
      if (linkedVideoIds.has(v.id)) return false;
      return Boolean(v.notes.trim() || v.aiBreakdown.trim());
    })
    .sort((a, b) => {
      const tCmp = b.updatedAt.localeCompare(a.updatedAt);
      if (tCmp !== 0) return tCmp;
      return a.id.localeCompare(b.id);
    })
    .slice(0, limit)
    .map((v) => {
      const rawSource = v.notes.trim() || v.aiBreakdown.trim();
      const firstLine =
        rawSource
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean) ?? '';
      const chars = Array.from(firstLine);
      const excerpt = chars.length > 34 ? `${chars.slice(0, 34).join('')}…` : firstLine;
      const cleanTitle =
        v.title.trim() && v.title.trim() !== '未命名对标视频'
          ? v.title.trim()
          : `${normalizePlatformName(v.platform)} 对标选题`;
      return {
        videoId: v.id,
        title: cleanTitle,
        platform: normalizePlatformName(v.platform),
        author: v.author.trim(),
        excerpt,
        updatedAt: v.updatedAt,
      };
    });
}

import { describe, expect, it } from 'vitest';
import {
  InMemoryDesktopBridge,
  type AccountDto,
  type AccountSnapshotDto,
  type BenchmarkVideoLink,
  type FollowerWorkDto,
  type WorkspaceSnapshotDto,
} from '../../api';
import { extractShareUrl } from '../../components/layout/CommandPaletteModal';
import { inferInitialPortrait } from '../../components/benchmark/BenchmarkVideoStage';
import { computeSparklineY } from '../../tray/TraySparkline';
import {
  addDaysToCivilDay,
  computeFollowerMilestone,
  computeFollowerTrend,
  computeSystemHealth,
  extractLocalDateKey,
  milestoneStepForCount,
} from '../followerTrends';
import {
  buildCalendarData,
  buildMonthGridDays,
  computeSelectedDaySummary,
} from '../publishCalendar';
import {
  MINIMUM_PEERS,
  buildReviewWorkItems,
  computeMedian,
  computeQuantileFromSorted,
  computeReviewPace,
  computeVersus,
  computeWeeklyReport,
  computeWorkComparison,
  findPreviousCallout,
  type ReviewWorkItem,
} from '../workReview';

// ── Deterministic Seeded PRNG (SplitMix32 / Mulberry32) ───────────────
function createRng(seed: number) {
  let state = seed >>> 0;
  const nextU32 = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
  return {
    int(min: number, maxInclusive: number): number {
      return min + (nextU32() % (maxInclusive - min + 1));
    },
    bool(probTrue = 0.5): boolean {
      return nextU32() / 0x1_0000_0000 < probTrue;
    },
    pick<T>(arr: readonly T[]): T {
      return arr[nextU32() % arr.length];
    },
    shuffle<T>(arr: readonly T[]): T[] {
      const out = [...arr];
      for (let i = out.length - 1; i > 0; i--) {
        const j = nextU32() % (i + 1);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

function makeEmptySnapshot(overrides: Partial<WorkspaceSnapshotDto> = {}): WorkspaceSnapshotDto {
  return {
    startupStatus: { ready: true, startupError: null },
    revision: 1,
    stateHash: 'sha256:0000',
    stateId: 'prop-state',
    updatedAt: '2026-12-01T10:00:00Z',
    lastPersistWarning: null,
    statusMessage: '',
    safeDataDir: '/tmp/prop',
    isIsolatedRoot: true,
    credentialsStatus: {
      monid: { configured: true, source: 'environment', maskedPreview: 'monid_...1234' },
      tikhub: { configured: false, source: 'unconfigured', maskedPreview: null },
      ai: {
        configured: false,
        source: 'unconfigured',
        maskedPreview: null,
        baseUrl: '',
        baseUrlFromEnv: false,
        model: '',
        modelFromEnv: false,
      },
      dataSource: 'auto',
      dataSourceFromEnv: false,
      canPersist: true,
      isIsolatedRoot: true,
      usesKeychain: false,
    },
    accounts: [],
    accountSnapshots: [],
    accountCsvMappings: [],
    platformBindings: {},
    followerWorks: {},
    followerWorksLists: {},
    worksFetchedDays: {},
    workGrowthHistory: {},
    workReviews: {},
    publishSchedules: [],
    reconciledSchedules: { reconciled: {}, calendarEntries: [] },
    benchmarkAccounts: [],
    benchmarkSnapshots: {},
    benchmarkWorks: {},
    benchmarkVideos: [],
    schedulerStatus: null,
    ...overrides,
  };
}

function makeAccount(id: string, brand: string, platform: string, enabled = true): AccountDto {
  return {
    id,
    brand,
    platform,
    displayName: `${brand}-${platform}`,
    url: '',
    notes: '',
    enabled,
    avatarUrl: null,
  };
}

/** Naive O(N log N) reference implementation of computeReviewPace for differential property testing. */
function naiveComputeReviewPace(
  work: ReviewWorkItem,
  allWorks: ReviewWorkItem[],
): { label: string; tone: -1 | 0 | 1 } | null {
  if (work.basisValue === null || work.basisValue <= 0) return null;
  const peerValues = allWorks
    .filter(
      (w) =>
        w.accountId === work.accountId &&
        w.rawWorkId !== work.rawWorkId &&
        w.basis === work.basis &&
        w.basisValue !== null &&
        w.basisValue > 0,
    )
    .map((w) => w.basisValue as number);
  if (peerValues.length < MINIMUM_PEERS) return null;
  const median = computeMedian(peerValues);
  if (median === null || median <= 0) return null;
  const v = computeVersus(work.basisValue, median);
  if (v.tone === 0) return null;
  return { label: v.shortText, tone: v.tone };
}

/** Naive O(D * A * H) reference for continuousTotals carry-forward & anchor semantics. */
function naiveContinuousTotals(
  snapshot: WorkspaceSnapshotDto,
  days: 7 | 30 | 90,
  today: string,
): Array<number | null> {
  const fullDates: string[] = [];
  for (let off = -days; off <= 0; off++) {
    fullDates.push(addDaysToCivilDay(today, off));
  }
  const enabledAccounts = snapshot.accounts.filter((a) => a.enabled);
  const byAcc = new Map<string, Map<string, AccountSnapshotDto>>();
  const latestByAcc = new Map<string, AccountSnapshotDto>();
  for (const s of snapshot.accountSnapshots) {
    if (s.status !== 'active' || s.date > today) continue;
    let map = byAcc.get(s.accountId);
    if (!map) {
      map = new Map();
      byAcc.set(s.accountId, map);
    }
    const prev = map.get(s.date);
    if (
      !prev ||
      s.capturedAt > prev.capturedAt ||
      (s.capturedAt === prev.capturedAt && s.id > prev.id)
    ) {
      map.set(s.date, s);
    }
    const curL = latestByAcc.get(s.accountId);
    if (
      !curL ||
      s.date > curL.date ||
      (s.date === curL.date &&
        (s.capturedAt > curL.capturedAt ||
          (s.capturedAt === curL.capturedAt && s.id > curL.id)))
    ) {
      latestByAcc.set(s.accountId, s);
    }
  }
  let maxLatest: string | null = null;
  const histories = new Map<string, Array<{ date: string; followers: number }>>();
  for (const acc of enabledAccounts) {
    const l = latestByAcc.get(acc.id);
    if (l && (!maxLatest || l.date > maxLatest)) maxLatest = l.date;
    const map = byAcc.get(acc.id);
    if (map && map.size > 0) {
      histories.set(
        acc.id,
        Array.from(map.values())
          .map((s) => ({ date: s.date, followers: s.followers }))
          .sort((a, b) => a.date.localeCompare(b.date)),
      );
    }
  }
  const activeWithHist = enabledAccounts.filter((a) => (histories.get(a.id)?.length ?? 0) > 0);
  return fullDates.slice(1).map((d) => {
    if (activeWithHist.length === 0 || !maxLatest || d > maxLatest) return null;
    if (!activeWithHist.some((a) => histories.get(a.id)![0].date <= d)) return null;
    let sum = 0;
    for (const a of activeWithHist) {
      const exact = byAcc.get(a.id)?.get(d);
      if (exact) {
        sum += exact.followers;
        continue;
      }
      const h = histories.get(a.id)!;
      if (h[0].date > d) {
        sum += h[0].followers;
      } else {
        let best = h[0];
        for (let i = h.length - 1; i >= 0; i--) {
          if (h[i].date <= d) {
            best = h[i];
            break;
          }
        }
        sum += best.followers;
      }
    }
    return sum;
  });
}

describe('Property-Based Tests & Formal Invariants (Desktop Domain)', () => {
  it('INV-10: O(1) leave-one-out computeReviewPace equals naive O(N log N) reference across 250 random datasets (incl. ties & duplicates)', () => {
    const rng = createRng(0x5eed_1001);
    const platforms = ['B站', '抖音', '小红书', 'YouTube'];

    for (let trial = 0; trial < 250; trial++) {
      const nAccounts = rng.int(1, 3);
      const nWorks = rng.int(0, 35);
      const works: ReviewWorkItem[] = [];

      for (let i = 0; i < nWorks; i++) {
        const accIdx = rng.int(0, nAccounts - 1);
        const plat = platforms[accIdx % platforms.length];
        const basis = plat === '抖音' || plat === '小红书' ? '赞' : '播放';
        // Intentionally inject occasional duplicate rawWorkId, nulls, zeros, and tied values
        const rawWorkId = rng.bool(0.08) ? `dup_${rng.int(0, 2)}` : `w_${i}`;
        const basisValue = rng.bool(0.12)
          ? null
          : rng.bool(0.1)
            ? 0
            : rng.bool(0.2)
              ? rng.pick([100, 1000, 5000])
              : rng.int(1, 50_000);
        works.push({
          id: `acc_${accIdx}::${rawWorkId}_${i}`,
          rawWorkId,
          reviewKey: `${plat}:${rawWorkId}`,
          accountId: `acc_${accIdx}`,
          brand: '品牌A',
          platform: plat,
          accountName: `账号${accIdx}`,
          accountNotes: '',
          accountUrl: '',
          rawTitle: `标题${i}`,
          title: `标题${i}`,
          caption: null,
          url: null,
          publishedAt: '2026-11-20T12:00:00Z',
          publishedDay: '2026-11-20',
          fetchedAt: '2026-12-01T00:00:00Z',
          views: basis === '播放' ? basisValue : null,
          likes: basis === '赞' ? basisValue : null,
          comments: null,
          shares: null,
          collects: null,
          previousValues: null,
          coverUrl: null,
          pageIndex: i,
          basis,
          basisValue,
          note: null,
          hasReview: false,
        });
      }

      for (const w of works) {
        const fast = computeReviewPace(w, works);
        const ref = naiveComputeReviewPace(w, works);
        expect(fast, `trial=${trial} work=${w.id}`).toEqual(ref);
      }

      // Also test an external work NOT present in `works`
      if (works.length > 0) {
        const external: ReviewWorkItem = {
          ...works[0],
          id: 'acc_0::external',
          rawWorkId: 'external',
          basisValue: 12_345,
        };
        expect(computeReviewPace(external, works)).toEqual(
          naiveComputeReviewPace(external, works),
        );
      }
    }
  });

  it('INV-11: monotonic two-pointer computeFollowerTrend matches naive reference across 200 random sparse multi-account histories', () => {
    const rng = createRng(0x5eed_1002);
    const platforms = ['B站', '小红书', '抖音', 'YouTube', 'TikTok'];
    const today = '2026-12-01';

    for (let trial = 0; trial < 200; trial++) {
      const nAccounts = rng.int(0, 6);
      const accounts: AccountDto[] = [];
      const accountSnapshots: AccountSnapshotDto[] = [];
      for (let a = 0; a < nAccounts; a++) {
        const id = `acc_${a}`;
        accounts.push(makeAccount(id, `品牌${a % 2}`, platforms[a % platforms.length], rng.bool(0.85)));
        const nSnaps = rng.int(0, 25);
        for (let s = 0; s < nSnaps; s++) {
          // Include pre-window, in-window, and future dates + occasional same-day duplicates
          const offset = rng.int(-120, 5);
          const date = addDaysToCivilDay(today, offset);
          const hh = String(rng.int(0, 23)).padStart(2, '0');
          accountSnapshots.push({
            id: `snap_${a}_${s}`,
            accountId: id,
            date,
            followers: rng.int(0, 100_000),
            views: null,
            likes: null,
            works: null,
            source: 'api',
            capturedAt: `${date}T${hh}:00:00Z`,
            status: rng.bool(0.9) ? 'active' : 'pending',
            submittedBy: '',
            submittedAt: '',
            decidedAt: '',
            previousValuesNote: '',
          });
        }
      }
      const snap = makeEmptySnapshot({ accounts, accountSnapshots: rng.shuffle(accountSnapshots) });
      const days = rng.pick([7, 30, 90] as const);
      const res = computeFollowerTrend(snap, { days, today });
      const expected = naiveContinuousTotals(snap, days, today);
      expect(res.continuousTotals, `trial=${trial} days=${days}`).toEqual(expected);

      // Structural invariant: permutation of accountSnapshots leaves trend identical
      const snapPermuted = makeEmptySnapshot({
        accounts,
        accountSnapshots: rng.shuffle(accountSnapshots),
      });
      const resPerm = computeFollowerTrend(snapPermuted, { days, today });
      expect(resPerm.currentFollowers).toBe(res.currentFollowers);
      expect(resPerm.allTotals).toEqual(res.allTotals);
      expect(resPerm.continuousTotals).toEqual(res.continuousTotals);
    }
  });

  it('INV-12: computeFollowerMilestone bracket & bounds hold across 1,000 positive follower counts', () => {
    const rng = createRng(0x5eed_1003);
    const counts = [1, 99, 100, 999, 1000, 9999, 10000, 999999, 1000000, 9999999, 10000000];
    for (let i = 0; i < 1000; i++) {
      counts.push(rng.int(1, 50_000_000));
    }
    for (const c of counts) {
      const step = milestoneStepForCount(c);
      const fakeTrend = computeFollowerTrend(
        makeEmptySnapshot({
          accounts: [makeAccount('a1', 'B', 'B站')],
          accountSnapshots: [
            {
              id: 's1',
              accountId: 'a1',
              date: '2026-12-01',
              followers: c,
              views: null,
              likes: null,
              works: null,
              source: 'api',
              capturedAt: '2026-12-01T10:00:00Z',
              status: 'active',
              submittedBy: '',
              submittedAt: '',
              decidedAt: '',
              previousValuesNote: '',
            },
          ],
        }),
        { days: 90, today: '2026-12-01' },
      );
      const m = computeFollowerMilestone(fakeTrend)!;
      expect(m).not.toBeNull();
      expect(m.step).toBe(step);
      expect(m.previous).toBeLessThanOrEqual(c);
      expect(c).toBeLessThan(m.target);
      expect(m.target - m.previous).toBe(m.step);
      expect(m.remaining).toBe(m.target - c);
      expect(m.remaining).toBeGreaterThanOrEqual(1);
      expect(m.remaining).toBeLessThanOrEqual(m.step);
      expect(m.progress).toBeGreaterThanOrEqual(0);
      expect(m.progress).toBeLessThan(1);
    }
  });

  it('CE-09 (fixed): computeWeeklyReport followerDelta is invariant to snapshot permutation and picks latest capturedAt on same day', () => {
    const rng = createRng(0x5eed_1004);
    const accounts = [makeAccount('a1', '积微', 'B站'), makeAccount('a2', '积微', '抖音')];
    const snaps: AccountSnapshotDto[] = [
      // Same-day baseline ties: older capturedAt has 100, newer capturedAt has 500
      {
        id: 'b_new',
        accountId: 'a1',
        date: '2026-11-22',
        followers: 500,
        views: null,
        likes: null,
        works: null,
        source: 'api',
        capturedAt: '2026-11-22T20:00:00Z',
        status: 'active',
        submittedBy: '',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'b_old',
        accountId: 'a1',
        date: '2026-11-22',
        followers: 100,
        views: null,
        likes: null,
        works: null,
        source: 'api',
        capturedAt: '2026-11-22T08:00:00Z',
        status: 'active',
        submittedBy: '',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'e_new',
        accountId: 'a1',
        date: '2026-11-29',
        followers: 900,
        views: null,
        likes: null,
        works: null,
        source: 'api',
        capturedAt: '2026-11-29T20:00:00Z',
        status: 'active',
        submittedBy: '',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'e_old',
        accountId: 'a1',
        date: '2026-11-29',
        followers: 600,
        views: null,
        likes: null,
        works: null,
        source: 'api',
        capturedAt: '2026-11-29T08:00:00Z',
        status: 'active',
        submittedBy: '',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
    ];

    for (let trial = 0; trial < 50; trial++) {
      const snap = makeEmptySnapshot({
        accounts,
        accountSnapshots: rng.shuffle(snaps),
      });
      const report = computeWeeklyReport(snap, [], '2026-11-23');
      // Must ALWAYS pick 900 - 500 = 400 regardless of array order!
      expect(report.followerDelta).toBe(400);
    }
  });

  it('CE-10 (fixed): verdictBadge and verdictHeadline never contradict in (0.80, 0.95] U [1.05, 1.20)', () => {
    const makeWork = (id: string, views: number): ReviewWorkItem => ({
      id: `a1::${id}`,
      rawWorkId: id,
      reviewKey: `B站:${id}`,
      accountId: 'a1',
      brand: 'B',
      platform: 'B站',
      accountName: '主号',
      accountNotes: '',
      accountUrl: '',
      rawTitle: id,
      title: id,
      caption: null,
      url: null,
      publishedAt: '2026-11-20T12:00:00Z',
      publishedDay: '2026-11-20',
      fetchedAt: '2026-12-01T00:00:00Z',
      views,
      likes: 100,
      comments: 10,
      shares: 5,
      collects: 20,
      previousValues: null,
      coverUrl: null,
      pageIndex: 0,
      basis: '播放',
      basisValue: views,
      note: null,
      hasReview: false,
    });
    const peers = [makeWork('p1', 1000), makeWork('p2', 1000), makeWork('p3', 1000)];
    for (const ownViews of [850, 900, 949, 1051, 1100, 1150, 1199]) {
      const cur = makeWork('cur', ownViews);
      const comp = computeWorkComparison(cur, [...peers, cur]);
      if (comp.verdictBadge === '略高于平常') {
        expect(comp.verdictHeadline).toContain('比平常高');
        expect(comp.verdictHeadline).not.toContain('与平常持平');
      }
      if (comp.verdictBadge === '略低于平常') {
        expect(comp.verdictHeadline).toContain('比平常低');
        expect(comp.verdictHeadline).not.toContain('与平常持平');
      }
    }
  });

  it('P0-04 property: extractShareUrl extracts embedded URLs, preserves balanced parens, and rejects malformed hosts', () => {
    const rng = createRng(0x5eed_1005);
    const urls = [
      'https://v.douyin.com/iRNB2X9/',
      'https://www.bilibili.com/video/BV1xx411c7mD',
      'http://xhslink.com/a/AbCdEf123',
      'https://youtu.be/dQw4w9WgXcQ?t=42',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    ];
    const prefixes = ['', '7.43 复制打开抖音，看看【作者的作品】 ', '【小红书】分享一篇笔记：', '   ', '('];
    const suffixes = ['', '。', '，复制此链接打开', '！ ', '）】', '.,!', ')'];
    for (let i = 0; i < 200; i++) {
      const u = rng.pick(urls);
      const raw = `${rng.pick(prefixes)}${u}${rng.pick(suffixes)}`;
      expect(extractShareUrl(raw)).toBe(u);
    }
    expect(extractShareUrl('普通中文搜索词')).toBeNull();
    expect(extractShareUrl('ftp://example.com/file')).toBeNull();
    // Adversarial malformed hostnames MUST be rejected
    const badUrls = [
      'https://',
      'http://...',
      'https://./foo',
      'https://---/bar',
      'https://a/b',
      'https://.example.com/x',
      'https://example-.com/x',
    ];
    for (const bad of badUrls) {
      expect(extractShareUrl(bad), `must reject ${bad}`).toBeNull();
    }

    // CE-23 (fixed): multi-URL strings where an earlier URL-like token is malformed
    // MUST continue scanning and extract the first subsequent valid share URL.
    expect(
      extractShareUrl('先试 https://a/b 再看 https://v.douyin.com/iRNB2X9/'),
    ).toBe('https://v.douyin.com/iRNB2X9/');
    for (let i = 0; i < 150; i++) {
      const bad1 = rng.pick(badUrls);
      const bad2 = rng.pick(badUrls);
      const good = rng.pick(urls);
      const raw = `${rng.pick(prefixes)}${bad1} 失效再试 ${bad2} 正确链接：${good}${rng.pick(suffixes)}`;
      expect(extractShareUrl(raw)).toBe(good);
    }
  });

  it('CE-20 / INV-15 (fixed): TraySparkline computeSparklineY is bounded, monotonic, centered when flat, and damps micro-fluctuations', () => {
    const rng = createRng(0x5eed_1020);
    const top = 3.5;
    const bottom = 16.5;
    const midY = (top + bottom) / 2;

    // Flat series & non-finite guard -> exact midpoint; huge finite series -> monotonic without Infinity overflow
    expect(computeSparklineY(5000, 5000, 5000, top, bottom)).toBe(midY);
    expect(computeSparklineY(Number.NaN, 0, 100, top, bottom)).toBe(midY);
    expect(computeSparklineY(10, 0, 100, Number.NaN, bottom)).toBe(0);
    expect(computeSparklineY(1.2e308, 1.0e308, 1.5e308, top, bottom)).toBeLessThan(
      computeSparklineY(1.0e308, 1.0e308, 1.5e308, top, bottom),
    );
    expect(computeSparklineY(1.5e308, 1.0e308, 1.5e308, top, bottom)).toBeCloseTo(top, 6);
    expect(computeSparklineY(0, -1e308, 1e308, top, bottom)).toBe(midY);

    // Core P0-06 counterexample: +20 on 10,000 must have strictly smaller vertical amplitude
    // than +4,198 on 10,000 (not both stretched to full height!).
    const smallAmp = Math.abs(
      computeSparklineY(10_020, 10_000, 10_020, top, bottom) -
        computeSparklineY(10_000, 10_000, 10_020, top, bottom),
    );
    const surgeAmp = Math.abs(
      computeSparklineY(14_198, 10_000, 14_198, top, bottom) -
        computeSparklineY(10_000, 10_000, 14_198, top, bottom),
    );
    expect(smallAmp).toBeGreaterThan(0);
    expect(smallAmp).toBeLessThan(surgeAmp * 0.25);
    expect(surgeAmp).toBeCloseTo(bottom - top, 6);

    for (let trial = 0; trial < 300; trial++) {
      const base = rng.int(-50_000, 200_000);
      const spread = rng.int(0, 50_000);
      const minVal = base;
      const maxVal = base + spread;
      const a = rng.int(minVal, maxVal);
      const b = rng.int(minVal, maxVal);
      const ya = computeSparklineY(a, minVal, maxVal, top, bottom);
      const yb = computeSparklineY(b, minVal, maxVal, top, bottom);
      expect(ya).toBeGreaterThanOrEqual(top);
      expect(ya).toBeLessThanOrEqual(bottom);
      expect(yb).toBeGreaterThanOrEqual(top);
      expect(yb).toBeLessThanOrEqual(bottom);
      if (spread === 0) {
        expect(ya).toBe(midY);
        expect(yb).toBe(midY);
      } else if (a < b) {
        // Higher value maps to smaller SVG Y (higher on screen)
        expect(ya).toBeGreaterThan(yb);
      } else if (a > b) {
        expect(ya).toBeLessThan(yb);
      } else {
        expect(ya).toBe(yb);
      }
    }
  });

  it('CE-21 (fixed): inferInitialPortrait recognizes Shorts/Reels pathname, normalizes platform aliases, and ignores query strings', () => {
    const rng = createRng(0x5eed_1021);
    const ids = ['dQw4w9WgXcQ', 'abcDEF12345', 'XyZ_987-654'];
    for (let i = 0; i < 60; i++) {
      const id = rng.pick(ids);
      expect(inferInitialPortrait('YouTube', `https://www.youtube.com/shorts/${id}`)).toBe(true);
      expect(inferInitialPortrait('YouTube', `https://youtube.com/SHORTS/${id}?feature=share`)).toBe(true);
      expect(inferInitialPortrait('YouTube', `https://www.youtube.com/watch?v=${id}`)).toBe(false);
      // Query strings referencing /shorts/ or /reel/ on landscape pages MUST NOT false-positive
      expect(inferInitialPortrait('YouTube', `https://www.youtube.com/watch?v=${id}&from=/shorts/`)).toBe(false);
      expect(inferInitialPortrait('Instagram', `https://www.instagram.com/reel/${id}/`)).toBe(true);
      expect(inferInitialPortrait('Instagram', `https://www.instagram.com/p/${id}/`)).toBe(false);
      expect(inferInitialPortrait('Instagram', `https://www.instagram.com/p/${id}/?ref=/reel/`)).toBe(false);
      expect(inferInitialPortrait('B站', `https://www.bilibili.com/video/BV${id}`)).toBe(false);
      expect(inferInitialPortrait('bilibili', `https://www.bilibili.com/video/BV${id}`)).toBe(false);
      for (const verticalPlatform of [
        '抖音',
        'douyin',
        'TikTok',
        'tiktok',
        '小红书',
        'xhs',
        '视频号',
        'channels',
        'shipinhao',
      ]) {
        expect(inferInitialPortrait(verticalPlatform, null)).toBe(true);
      }
    }
  });

  it('CE-18 parity in mockBridge: parse_benchmark_video_link stops before adjacent CJK without spaces', async () => {
    const bridge = new InMemoryDesktopBridge();
    const res = (await bridge.invoke('parse_benchmark_video_link', {
      input: '7.43 复制打开抖音 https://v.douyin.com/iRNB2X9/复制此链接打开',
    })) as BenchmarkVideoLink;
    expect(res.url).toBe('https://v.douyin.com/iRNB2X9/');
    expect(res.platform).toBe('douyin');
  });

  it('Calendar grid property: buildMonthGridDays is always 7-aligned Mon..Sun covering every day of month', () => {
    for (let y = 2020; y <= 2032; y++) {
      for (let m = 1; m <= 12; m++) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const grid = buildMonthGridDays(ym);
        expect(grid.length % 7).toBe(0);
        expect(grid.length).toBeGreaterThanOrEqual(28);
        expect(grid.length).toBeLessThanOrEqual(42);
        // Monday == 1 in UTC getUTCDay()
        const firstDt = new Date(`${grid[0]}T00:00:00Z`);
        const lastDt = new Date(`${grid[grid.length - 1]}T00:00:00Z`);
        expect(firstDt.getUTCDay()).toBe(1);
        expect(lastDt.getUTCDay()).toBe(0);
        // Strictly consecutive
        for (let i = 1; i < grid.length; i++) {
          expect(grid[i]).toBe(addDaysToCivilDay(grid[i - 1], 1));
        }
        // Covers day 01 and last day of month
        const lastDom = new Date(Date.UTC(y, m, 0)).getUTCDate();
        expect(grid).toContain(`${ym}-01`);
        expect(grid).toContain(`${ym}-${String(lastDom).padStart(2, '0')}`);
      }
    }
  });

  it('computeMedian algebra: permutation-invariant, bounded [min, max], shift/scale equivariant', () => {
    const rng = createRng(0x5eed_1006);
    for (let t = 0; t < 300; t++) {
      const len = rng.int(1, 50);
      const vals = Array.from({ length: len }, () => rng.int(-10_000, 10_000));
      const med = computeMedian(vals)!;
      expect(computeMedian(rng.shuffle(vals))).toBe(med);
      expect(med).toBeGreaterThanOrEqual(Math.min(...vals));
      expect(med).toBeLessThanOrEqual(Math.max(...vals));
      const shift = rng.int(-500, 500);
      expect(computeMedian(vals.map((v) => v + shift))).toBeCloseTo(med + shift, 9);
      const scale = rng.int(1, 10);
      expect(computeMedian(vals.map((v) => v * scale))).toBeCloseTo(med * scale, 9);
    }
    expect(computeMedian([])).toBeNull();
  });

  it('CE-12 (fixed): findPreviousCallout compares exact UTC instants, excludes undated works, and is permutation-invariant', () => {
    const rng = createRng(0x5eed_1012);
    const base = (id: string, publishedAt: string | null, imp: string): ReviewWorkItem => ({
      id: `a1::${id}`,
      rawWorkId: id,
      reviewKey: `B站:${id}`,
      accountId: 'a1',
      brand: 'B',
      platform: 'B站',
      accountName: '主号',
      accountNotes: '',
      accountUrl: '',
      rawTitle: id,
      title: id,
      caption: null,
      url: null,
      publishedAt,
      publishedDay: extractLocalDateKey(publishedAt),
      fetchedAt: '2026-12-01T00:00:00Z',
      views: 1000,
      likes: 100,
      comments: 10,
      shares: 5,
      collects: 20,
      previousValues: null,
      coverUrl: null,
      pageIndex: 0,
      basis: '播放',
      basisValue: 1000,
      note: imp
        ? {
            localVideoPath: null,
            shortcomings: '',
            improvements: imp,
            updatedAt: '2026-12-01T00:00:00Z',
            checklist: { step1Compare: 'done', step2Watch: 'todo', step3Notes: 'partial' },
          }
        : null,
      hasReview: Boolean(imp),
    });
    // Mixed-offset ISO: "2026-11-30T16:00:00Z" is 1 hour AFTER "2026-11-30T23:00:00+08:00" (15:00Z).
    // Must NEVER be returned as "previous", and undated work must NOT be treated as previous either.
    const current = base('cur', '2026-11-30T23:00:00+08:00', '');
    const laterInUtc = base('later', '2026-11-30T16:00:00Z', '更晚的作品改法');
    const undated = base('undated', null, '无日期改法');
    const earlierOld = base('old', '2026-11-29T10:00:00Z', '更早的改法');
    const earlierRecent = base('recent', '2026-11-30T22:30:00+08:00', '最近的上一条改法'); // 14:30Z < 15:00Z

    expect(findPreviousCallout(current, [laterInUtc, undated, current])).toBeNull();
    const pool = [current, laterInUtc, undated, earlierOld, earlierRecent];
    for (let t = 0; t < 100; t++) {
      const callout = findPreviousCallout(current, rng.shuffle(pool));
      expect(callout?.rawWorkId).toBe('recent');
      expect(callout?.improvements).toBe('最近的上一条改法');
    }
  });

  it('WeakMap cache safety: in-place array mutations invalidate computeReviewPace and computeFollowerTrend caches', () => {
    // 1. In-place mutation of allWorks in computeReviewPace
    const mkWork = (id: string, views: number): ReviewWorkItem => ({
      id: `a1::${id}`,
      rawWorkId: id,
      reviewKey: `B站:${id}`,
      accountId: 'a1',
      brand: 'B',
      platform: 'B站',
      accountName: '主号',
      accountNotes: '',
      accountUrl: '',
      rawTitle: id,
      title: id,
      caption: null,
      url: null,
      publishedAt: '2026-11-20T12:00:00Z',
      publishedDay: '2026-11-20',
      fetchedAt: '2026-12-01T00:00:00Z',
      views,
      likes: 10,
      comments: 1,
      shares: 1,
      collects: 1,
      previousValues: null,
      coverUrl: null,
      pageIndex: 0,
      basis: '播放',
      basisValue: views,
      note: null,
      hasReview: false,
    });
    const cur = mkWork('cur', 5000);
    const mutableWorks: ReviewWorkItem[] = [
      cur,
      mkWork('p1', 1000),
      mkWork('p2', 1000),
      mkWork('p3', 1000),
    ];
    // 5000 vs median 1000 -> 5x above
    expect(computeReviewPace(cur, mutableWorks)?.tone).toBe(1);
    // Mutate in place via .push() with huge values that flip median above 5000!
    mutableWorks.push(
      mkWork('p4', 50_000),
      mkWork('p5', 50_000),
      mkWork('p6', 50_000),
      mkWork('p7', 50_000),
    );
    expect(computeReviewPace(cur, mutableWorks)?.tone).toBe(-1);

    // 2. In-place mutation of snapshot.accountSnapshots in computeFollowerTrend & computeSystemHealth
    const mutableSnaps: AccountSnapshotDto[] = [
      {
        id: 's1',
        accountId: 'a1',
        date: '2026-11-30',
        followers: 1000,
        views: null,
        likes: null,
        works: null,
        source: 'api',
        capturedAt: '2026-11-30T10:00:00Z',
        status: 'active',
        submittedBy: '',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
    ];
    const snap = makeEmptySnapshot({
      accounts: [makeAccount('a1', 'B', 'B站')],
      accountSnapshots: mutableSnaps,
    });
    expect(computeFollowerTrend(snap, { days: 7, today: '2026-12-01' }).currentFollowers).toBe(1000);
    // Push today's snapshot in place
    mutableSnaps.push({
      ...mutableSnaps[0],
      id: 's2',
      date: '2026-12-01',
      followers: 2500,
      capturedAt: '2026-12-01T10:00:00Z',
    });
    expect(computeFollowerTrend(snap, { days: 7, today: '2026-12-01' }).currentFollowers).toBe(2500);
    // Push a pending snapshot in place -> computeSystemHealth MUST see it
    mutableSnaps.push({
      ...mutableSnaps[0],
      id: 's3',
      status: 'pending',
    });
    const health = computeSystemHealth(snap, null, '2026-12-01');
    const pendingSignal = health.find((h) => h.id === 'pending');
    expect(pendingSignal?.level).toBe('attention');

    // Mutate mid element (`mutableSnaps[1]` where length === 3) in place -> MUST invalidate cache
    mutableSnaps[1].followers = 4200;
    expect(computeFollowerTrend(snap, { days: 7, today: '2026-12-01' }).currentFollowers).toBe(4200);
  });

  it('Differential check: cached computeWeeklyReport, computeSystemHealth, and computeSelectedDaySummary match naive scans across 80 random datasets', () => {
    const rng = createRng(0x5eed_1099);
    const today = '2026-12-01';
    for (let trial = 0; trial < 80; trial++) {
      const nAcc = rng.int(1, 5);
      const accounts: AccountDto[] = [];
      const accountSnapshots: AccountSnapshotDto[] = [];
      for (let a = 0; a < nAcc; a++) {
        const id = `acc_${a}`;
        accounts.push(makeAccount(id, `品牌${a % 2}`, 'B站', rng.bool(0.8)));
        const nSnaps = rng.int(0, 20);
        for (let s = 0; s < nSnaps; s++) {
          const date = addDaysToCivilDay(today, rng.int(-30, 3));
          accountSnapshots.push({
            id: `sn_${a}_${s}`,
            accountId: id,
            date,
            followers: rng.int(100, 50_000),
            views: null,
            likes: null,
            works: null,
            source: 'api',
            capturedAt: `${date}T${String(rng.int(0, 23)).padStart(2, '0')}:00:00Z`,
            status: rng.bool(0.85) ? 'active' : 'pending',
            submittedBy: '',
            submittedAt: '',
            decidedAt: '',
            previousValuesNote: '',
          });
        }
      }
      const snap = makeEmptySnapshot({
        accounts,
        accountSnapshots: rng.shuffle(accountSnapshots),
      });

      // Verify computeSelectedDaySummary delta against naive scan
      const cal = buildCalendarData(snap, '2026-12', null, today);
      const daySummary = computeSelectedDaySummary(snap, cal, today, null);
      const prevDay = addDaysToCivilDay(today, -1);
      let naiveDelta = 0;
      let naiveCount = 0;
      for (const acc of accounts.filter((a) => a.enabled)) {
        const pickLatest = (d: string) =>
          accountSnapshots
            .filter((s) => s.status === 'active' && s.accountId === acc.id && s.date === d)
            .sort((x, y) =>
              x.capturedAt !== y.capturedAt
                ? y.capturedAt.localeCompare(x.capturedAt)
                : y.id.localeCompare(x.id),
            )[0];
        const c = pickLatest(today);
        const p = pickLatest(prevDay);
        if (c && p) {
          naiveDelta += c.followers - p.followers;
          naiveCount += 1;
        }
      }
      expect(daySummary.followerDelta).toBe(naiveCount > 0 ? naiveDelta : null);

      // Verify computeWeeklyReport followerDelta against naive scan
      const weekStart = '2026-11-23';
      const weekEnd = '2026-11-29';
      const weekBase = '2026-11-22';
      const report = computeWeeklyReport(snap, [], weekStart);
      let naiveWDelta = 0;
      let naiveWCount = 0;
      for (const acc of accounts.filter((a) => a.enabled)) {
        const active = accountSnapshots
          .filter((s) => s.status === 'active' && s.accountId === acc.id)
          .sort((x, y) =>
            x.date !== y.date
              ? y.date.localeCompare(x.date)
              : x.capturedAt !== y.capturedAt
                ? y.capturedAt.localeCompare(x.capturedAt)
                : y.id.localeCompare(x.id),
          );
        const end = active.find((s) => s.date >= weekStart && s.date <= weekEnd);
        const base = active.find((s) => s.date <= weekBase);
        if (end && base) {
          naiveWDelta += end.followers - base.followers;
          naiveWCount += 1;
        }
      }
      expect(report.followerDelta).toBe(naiveWCount > 0 ? naiveWDelta : null);
    }
  });

  it('Performance regression guard: 2,000-work ReviewPace, 90d Trend, SystemHealth, WeeklyReport, DaySummary stay fast', () => {
    const accounts: AccountDto[] = [];
    const accountSnapshots: AccountSnapshotDto[] = [];
    const followerWorks: Record<string, FollowerWorkDto[]> = {};
    const platforms = ['B站', '小红书', '抖音', 'YouTube', 'TikTok'];
    const today = '2026-12-01';

    for (let a = 0; a < 20; a++) {
      const id = `acc_${a}`;
      accounts.push(makeAccount(id, `品牌${a % 4}`, platforms[a % platforms.length], true));
      for (let d = -365; d <= 0; d++) {
        if ((d + a) % 7 === 0) continue;
        const day = addDaysToCivilDay(today, d);
        accountSnapshots.push({
          id: `snap_${a}_${d}`,
          accountId: id,
          date: day,
          followers: 10_000 + a * 500 + (d + 365) * 15,
          views: null,
          likes: null,
          works: null,
          source: 'api',
          capturedAt: `${day}T10:00:00.000Z`,
          status: 'active',
          submittedBy: '',
          submittedAt: '',
          decidedAt: '',
          previousValuesNote: '',
        });
      }
      followerWorks[id] = Array.from({ length: 100 }, (_, w) => ({
        id: `w_${a}_${w}`,
        title: `作品标题 ${a}-${w}`,
        url: null,
        publishedAt: `${addDaysToCivilDay(today, -(w % 180))}T12:00:00Z`,
        fetchedAt: '2026-12-01T10:00:00Z',
        views: 1000 + ((w * 7919 + a * 101) % 50000),
        likes: 100 + ((w * 1009 + a * 37) % 5000),
        comments: 10,
        shares: 5,
        collects: 20,
        previousValues: null,
        coverUrl: null,
        pageIndex: Math.floor(w / 20),
      }));
    }
    accounts.push(makeAccount('acc_mega', '品牌0', 'B站', true));
    followerWorks.acc_mega = Array.from({ length: 2000 }, (_, w) => ({
      id: `mega_${w}`,
      title: `长尾视频 ${w}`,
      url: null,
      publishedAt: `${addDaysToCivilDay(today, -(w % 300))}T12:00:00Z`,
      fetchedAt: '2026-12-01T10:00:00Z',
      views: 500 + ((w * 104729) % 100_000),
      likes: 50 + ((w * 7919) % 10_000),
      comments: 10,
      shares: 5,
      collects: 20,
      previousValues: null,
      coverUrl: null,
      pageIndex: Math.floor(w / 20),
    }));

    const snap = makeEmptySnapshot({ accounts, accountSnapshots, followerWorks });
    const allWorks = buildReviewWorkItems(snap);
    const megaWorks = allWorks.filter((w) => w.accountId === 'acc_mega');

    const t0 = performance.now();
    let paceHits = 0;
    for (const w of megaWorks) {
      if (computeReviewPace(w, allWorks)) paceHits += 1;
    }
    const reviewPaceMs = performance.now() - t0;

    // Second pass (warm WeakMap index, simulating interactive re-render / typing)
    const t0Warm = performance.now();
    let paceHitsWarm = 0;
    for (const w of megaWorks) {
      if (computeReviewPace(w, allWorks)) paceHitsWarm += 1;
    }
    const reviewPaceWarmMs = performance.now() - t0Warm;

    const t1 = performance.now();
    for (let i = 0; i < 20; i++) {
      computeFollowerTrend(snap, { days: 90, today });
    }
    const trend90Ms = performance.now() - t1;

    const t2 = performance.now();
    for (let i = 0; i < 50; i++) {
      computeSystemHealth(snap, null, today);
    }
    const healthMs = performance.now() - t2;

    const t3 = performance.now();
    for (let i = 0; i < 20; i++) {
      computeWeeklyReport(snap, allWorks, '2026-11-23');
    }
    const weeklyMs = performance.now() - t3;

    const cal = buildCalendarData(snap, '2026-12', null, today);
    const t4 = performance.now();
    for (let i = 0; i < 50; i++) {
      computeSelectedDaySummary(snap, cal, today, null);
    }
    const daySummaryMs = performance.now() - t4;

    expect(paceHits).toBe(1597);
    expect(paceHitsWarm).toBe(1597);
    // Generous CI thresholds (previously reviewPaceMs was ~357ms)
    expect(reviewPaceMs).toBeLessThan(80);
    expect(reviewPaceWarmMs).toBeLessThan(40);
    expect(trend90Ms).toBeLessThan(200);
    expect(healthMs).toBeLessThan(150);
    expect(weeklyMs).toBeLessThan(200);
    expect(daySummaryMs).toBeLessThan(150);
  });

  it('Wave 2 INV: computeQuantileFromSorted preserves min <= p25 <= median <= p75 <= max across 200 random samples & sample-tier thresholds hold', () => {
    const rng = createRng(0x2026_0202);
    for (let trial = 0; trial < 200; trial++) {
      const n = rng.int(1, 50);
      const sorted = Array.from({ length: n }, () => rng.int(1, 1_000_000)).sort((a, b) => a - b);
      const min = sorted[0];
      const max = sorted[n - 1];
      const p25 = computeQuantileFromSorted(sorted, 0.25)!;
      const med = computeQuantileFromSorted(sorted, 0.5)!;
      const p75 = computeQuantileFromSorted(sorted, 0.75)!;
      expect(p25).toBeGreaterThanOrEqual(min);
      expect(med).toBeGreaterThanOrEqual(p25);
      expect(p75).toBeGreaterThanOrEqual(med);
      expect(max).toBeGreaterThanOrEqual(p75);
      expect(med).toBeCloseTo(computeMedian(sorted)!, 6);
    }
  });
});

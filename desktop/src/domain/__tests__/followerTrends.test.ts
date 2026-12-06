import { describe, expect, it } from 'vitest';
import { InMemoryDesktopBridge, type WorkspaceSnapshotDto } from '../../api';
import {
  buildPublishedWorks,
  computeFollowerInsights,
  computeFollowerMilestone,
  computeFollowerTrend,
  computeSystemHealth,
  extractLocalDateKey,
  getLocalTodayDay,
} from '../followerTrends';

function buildBaseSnapshot(): WorkspaceSnapshotDto {
  const bridge = new InMemoryDesktopBridge();
  return bridge.buildWorkspaceSnapshot();
}

describe('followerTrends domain calculations', () => {
  it('separates currentFollowers from allTotals when one account misses a day and detects lagging accounts', () => {
    const snap = buildBaseSnapshot();
    snap.accounts = [
      {
        id: 'acc-b',
        brand: '主号',
        platform: 'B站',
        displayName: 'B站主号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
      {
        id: 'acc-xhs',
        brand: '主号',
        platform: '小红书',
        displayName: '小红书主号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
      {
        id: 'acc-off',
        brand: '主号',
        platform: '抖音',
        displayName: '停用抖音',
        url: '',
        enabled: false,
        notes: '',
        avatarUrl: null,
      },
    ];
    snap.accountSnapshots = [
      // B站 has 2026-11-25 and 2026-11-26 (plus tie-break same-day snapshot)
      {
        id: 's1',
        accountId: 'acc-b',
        date: '2026-11-25',
        followers: 10000,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-25T10:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 's2-old',
        accountId: 'acc-b',
        date: '2026-11-26',
        followers: 10100,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T08:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 's2-new',
        accountId: 'acc-b',
        date: '2026-11-26',
        followers: 10500,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      // 小红书 only has 2026-11-25 (missing today 2026-11-26 -> lagging)
      {
        id: 's3',
        accountId: 'acc-xhs',
        date: '2026-11-25',
        followers: 5000,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-25T10:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      // Disabled account should never count
      {
        id: 's4',
        accountId: 'acc-off',
        date: '2026-11-26',
        followers: 99999,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
    ];

    const trend = computeFollowerTrend(snap, {
      days: 7,
      today: '2026-11-26',
    });

    // currentFollowers sums latest active snapshots across enabled accounts (10500 + 5000)
    expect(trend.currentFollowers).toBe(15500);
    // allTotals on 2026-11-25 is 10000 + 5000 = 15000, on 2026-11-26 is null because 小红书 lacks today
    const idx25 = trend.displayedDates.indexOf('2026-11-25');
    const idx26 = trend.displayedDates.indexOf('2026-11-26');
    expect(trend.allTotals[idx25]).toBe(15000);
    expect(trend.allTotals[idx26]).toBeNull();
    expect(trend.laggingAccounts).toHaveLength(1);
    expect(trend.laggingAccounts[0].account.id).toBe('acc-xhs');
    expect(trend.lateStartNote).toContain('B站');
  });

  it('computes 90-day milestone with streak, etaDays, and crossedOn celebration', () => {
    const snap = buildBaseSnapshot();
    snap.accounts = [
      {
        id: 'acc-1',
        brand: '主号',
        platform: 'B站',
        displayName: 'UP',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
    ];
    // Build 12 consecutive daily snapshots crossing 10,000 on 2026-11-25
    const days = [
      ['2026-11-15', 9100],
      ['2026-11-16', 9200],
      ['2026-11-17', 9300],
      ['2026-11-18', 9400],
      ['2026-11-19', 9500],
      ['2026-11-20', 9600],
      ['2026-11-21', 9700],
      ['2026-11-22', 9800],
      ['2026-11-23', 9900],
      ['2026-11-24', 9980],
      ['2026-11-25', 10050],
      // 2026-11-26 intentionally missing to verify trailing-null skip in streak
    ] as const;

    snap.accountSnapshots = days.map(([date, followers], idx) => ({
      id: `m-${idx}`,
      accountId: 'acc-1',
      date,
      followers,
      views: null,
      likes: null,
      works: null,
      source: 'manual',
      capturedAt: `${date}T12:00:00Z`,
      status: 'active',
      submittedBy: 'manual',
      submittedAt: '',
      decidedAt: '',
      previousValuesNote: '',
    }));

    const trend90 = computeFollowerTrend(snap, { days: 90, today: '2026-11-26' });
    const milestone = computeFollowerMilestone(trend90);
    expect(milestone).not.toBeNull();
    expect(milestone?.previous).toBe(10000);
    expect(milestone?.target).toBe(20000);
    expect(milestone?.streak).toBe(10); // 10 positive daily deltas (Nov 16..Nov 25)
    expect(milestone?.crossedOn).toBe('2026-11-25');
    expect(milestone?.etaDays).toBeGreaterThan(0);
  });

  it('computes 4-dimension insights and 4 SystemHealth signals accurately', () => {
    const snap = buildBaseSnapshot();
    snap.credentialsStatus.monid.configured = true;
    snap.credentialsStatus.monid.source = 'localFile';
    snap.accounts = [
      {
        id: 'acc-b',
        brand: '主号',
        platform: 'B站',
        displayName: 'B站号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
      {
        id: 'acc-yt',
        brand: '主号',
        platform: 'YouTube',
        displayName: 'YT号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
    ];
    snap.accountSnapshots = [
      {
        id: 'b0',
        accountId: 'acc-b',
        date: '2026-11-19',
        followers: 1000,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-19T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'b0-pre',
        accountId: 'acc-b',
        date: '2026-11-24',
        followers: 1050,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-24T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'b1',
        accountId: 'acc-b',
        date: '2026-11-25',
        followers: 1100,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-25T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'b2',
        accountId: 'acc-b',
        date: '2026-11-26',
        followers: 1500,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'y0',
        accountId: 'acc-yt',
        date: '2026-11-19',
        followers: 500,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-19T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'y0-pre',
        accountId: 'acc-yt',
        date: '2026-11-24',
        followers: 510,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-24T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'y1',
        accountId: 'acc-yt',
        date: '2026-11-25',
        followers: 520,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-25T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'y2',
        accountId: 'acc-yt',
        date: '2026-11-26',
        followers: 600,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T09:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'p1',
        accountId: 'acc-b',
        date: '2026-11-26',
        followers: 1550,
        views: null,
        likes: null,
        works: null,
        source: 'agent:inbox',
        capturedAt: '2026-11-26T10:00:00Z',
        status: 'pending',
        submittedBy: 'agent',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
    ];
    snap.followerWorks = {
      'acc-b': [
        {
          id: 'w-b1',
          title: 'B站复盘视频',
          url: null,
          publishedAt: '2026-11-26T08:00:00Z',
          fetchedAt: '2026-11-26T09:00:00Z',
          views: 20000,
          likes: 2000,
          comments: 200,
          shares: 100,
          collects: 100,
          previousValues: null,
          pageIndex: 0,
          coverUrl: null,
        },
      ],
      'acc-yt': [
        {
          id: 'w-y1',
          title: 'YT Shorts',
          url: null,
          publishedAt: '2026-11-26T07:00:00Z',
          fetchedAt: '2026-11-26T09:00:00Z',
          views: 5000,
          likes: 100,
          comments: 5,
          shares: 0,
          collects: 0,
          previousValues: null,
          pageIndex: 0,
          coverUrl: null,
        },
      ],
    };

    const trend7 = computeFollowerTrend(snap, { days: 7, today: '2026-11-26' });
    const works = buildPublishedWorks(snap);
    const insights = computeFollowerInsights(trend7, works);

    expect(insights.map((i) => i.id)).toEqual([
      'growth',
      'publishDay',
      'views',
      'engagement',
    ]);

    const health = computeSystemHealth(
      snap,
      {
        platform: 'macos',
        readyCount: 4,
        totalCount: 4,
        tools: [
          {
            id: 'node',
            name: 'Node.js',
            status: 'ready',
            path: null,
            version: 'v22.15.0',
            requirement: null,
            hint: '',
            installCommand: null,
            packageManager: null,
          },
          {
            id: 'chrome',
            name: 'Google Chrome',
            status: 'ready',
            path: null,
            version: '136',
            requirement: null,
            hint: '',
            installCommand: null,
            packageManager: null,
          },
        ],
      },
      '2026-11-26',
    );

    expect(health.find((s) => s.id === 'followers')?.level).toBe('ok');
    expect(health.find((s) => s.id === 'gateway')?.level).toBe('ok');
    expect(health.find((s) => s.id === 'sidecar')?.level).toBe('ok');
    expect(health.find((s) => s.id === 'pending')?.level).toBe('attention');
    expect(health.find((s) => s.id === 'pending')?.detail).toBe('1 条待审');
  });

  it('breaks milestone streak at an intermediate missing day even when today has a count, and uses UTF-16 code unit tie-breaker', () => {
    const snap = buildBaseSnapshot();
    snap.accounts = [
      {
        id: 'acc-1',
        brand: '主号',
        platform: 'B站',
        displayName: 'UP',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
    ];
    // 2026-11-21..24 gain +10/day, 2026-11-25 missing, 2026-11-26 has two same-timestamp snapshots
    // ('snap-Z' = 1111 vs 'snap-a' = 1050; UTF-16 code units: 'a'(97) > 'Z'(90) -> 'snap-a' wins)
    snap.accountSnapshots = [
      {
        id: 'd1',
        accountId: 'acc-1',
        date: '2026-11-21',
        followers: 1000,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-21T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'd2',
        accountId: 'acc-1',
        date: '2026-11-22',
        followers: 1010,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-22T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'd3',
        accountId: 'acc-1',
        date: '2026-11-23',
        followers: 1020,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-23T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'd4',
        accountId: 'acc-1',
        date: '2026-11-24',
        followers: 1030,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-24T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'snap-Z',
        accountId: 'acc-1',
        date: '2026-11-26',
        followers: 1111,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
      {
        id: 'snap-a',
        accountId: 'acc-1',
        date: '2026-11-26',
        followers: 1050,
        views: null,
        likes: null,
        works: null,
        source: 'manual',
        capturedAt: '2026-11-26T12:00:00Z',
        status: 'active',
        submittedBy: 'manual',
        submittedAt: '',
        decidedAt: '',
        previousValuesNote: '',
      },
    ];

    const trend90 = computeFollowerTrend(snap, { days: 90, today: '2026-11-26' });
    expect(trend90.currentFollowers).toBe(1050);

    const milestone = computeFollowerMilestone(trend90);
    expect(milestone).not.toBeNull();
    expect(milestone?.streak).toBe(0);
  });

  it('builds continuousTotals with baseline anchor for newly-bound accounts and carry-forward for lagging accounts without fake jumps', () => {
    const snap = buildBaseSnapshot();
    snap.accounts = [
      {
        id: 'acc-b',
        brand: '主号',
        platform: 'B站',
        displayName: 'B站主号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
      {
        id: 'acc-xhs',
        brand: '主号',
        platform: '小红书',
        displayName: '小红书主号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
      {
        id: 'acc-tt',
        brand: '主号',
        platform: 'TikTok',
        displayName: 'TikTok新号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
    ];

    const mk = (id: string, accountId: string, date: string, followers: number) => ({
      id,
      accountId,
      date,
      followers,
      views: null,
      likes: null,
      works: null,
      source: 'manual',
      capturedAt: `${date}T12:00:00Z`,
      status: 'active' as const,
      submittedBy: 'manual',
      submittedAt: '',
      decidedAt: '',
      previousValuesNote: '',
    });

    snap.accountSnapshots = [
      // B站 has Nov 24..27
      mk('b1', 'acc-b', '2026-11-24', 50000),
      mk('b2', 'acc-b', '2026-11-25', 51000),
      mk('b3', 'acc-b', '2026-11-26', 52000),
      mk('b4', 'acc-b', '2026-11-27', 52300),
      // 小红书 has Nov 24..26 (lagging on today Nov 27)
      mk('x1', 'acc-xhs', '2026-11-24', 30000),
      mk('x2', 'acc-xhs', '2026-11-25', 30100),
      mk('x3', 'acc-xhs', '2026-11-26', 30200),
      // TikTok newly bound on Nov 26 with 5,000 existing followers
      mk('t1', 'acc-tt', '2026-11-26', 5000),
      mk('t2', 'acc-tt', '2026-11-27', 5010),
    ];

    const trend = computeFollowerTrend(snap, { days: 7, today: '2026-11-27' });
    const i24 = trend.displayedDates.indexOf('2026-11-24');
    const i25 = trend.displayedDates.indexOf('2026-11-25');
    const i26 = trend.displayedDates.indexOf('2026-11-26');
    const i27 = trend.displayedDates.indexOf('2026-11-27');

    // Strict allTotals only had Nov 26 (1 single point -> previously couldn't draw a line!)
    expect(trend.allTotals[i24]).toBeNull();
    expect(trend.allTotals[i25]).toBeNull();
    expect(trend.allTotals[i26]).toBe(87200);
    expect(trend.allTotals[i27]).toBeNull();

    // Continuous totals: TikTok anchored to 5000 before Nov 26 (zero fake cliff!), 小红书 carried forward on Nov 27
    expect(trend.continuousTotals[i24]).toBe(85000);
    expect(trend.continuousTotals[i25]).toBe(86100);
    expect(trend.continuousTotals[i26]).toBe(87200);
    expect(trend.continuousTotals[i27]).toBe(87510);
    expect(trend.currentFollowers).toBe(87510);

    // Daily deltas accurately reflect real growth without any fake +5000 TikTok cliff
    expect(trend.continuousDailyDeltas[i25]).toBe(1100);
    expect(trend.continuousDailyDeltas[i26]).toBe(1100);
    expect(trend.continuousDailyDeltas[i27]).toBe(310);
    expect(trend.continuousTodayDelta).toBe(310);

    // Day metadata transparently tracks anchored & carried platforms
    expect(trend.continuousDayMeta[i24].anchoredPlatforms).toEqual(['TikTok']);
    expect(trend.continuousDayMeta[i26].exact).toBe(true);
    expect(trend.continuousDayMeta[i27].carriedPlatforms).toEqual(['小红书']);
  });

  it('CE-11: extractLocalDateKey resolves midnight UTC timestamps to local civil day instead of UTC slice(0,10)', () => {
    const snap = buildBaseSnapshot();
    snap.accounts = [
      {
        id: 'acc-b',
        brand: '主号',
        platform: 'B站',
        displayName: 'B站主号',
        url: '',
        enabled: true,
        notes: '',
        avatarUrl: null,
      },
    ];
    // Construct a timestamp whose local day & UTC day are tested via real Date() conversion
    const lateUtcIso = '2026-11-25T23:30:00Z';
    const expectedLocalDay = getLocalTodayDay(new Date(lateUtcIso));
    expect(extractLocalDateKey(lateUtcIso)).toBe(expectedLocalDay);
    expect(extractLocalDateKey('2026-11-25')).toBe('2026-11-25');

    // Also verify explicit offset timestamp converts accurately to runtime local day
    const offsetIso = '2026-11-25T16:30:00Z';
    const expectedOffsetLocalDay = getLocalTodayDay(new Date(offsetIso));
    snap.followerWorks = {
      'acc-b': [
        {
          id: 'w-midnight',
          title: '凌晨发布的视频',
          url: null,
          publishedAt: offsetIso,
          fetchedAt: '2026-11-26T01:00:00Z',
          views: 1200,
          likes: 50,
          comments: 3,
          shares: 1,
          collects: 2,
          previousValues: null,
          coverUrl: null,
          pageIndex: 0,
        },
      ],
    };
    const works = buildPublishedWorks(snap);
    expect(works[0].publishedDay).toBe(expectedOffsetLocalDay);
  });
});

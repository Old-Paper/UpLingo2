import type { Page } from '@playwright/test';
import type {
  AccountDto,
  AiCommentInsight,
  BenchmarkAccountDto,
  BenchmarkSnapshotDto,
  BenchmarkVideoDto,
  BenchmarkWorksCacheDto,
  CalendarScheduleEntry,
  LocalCommentInsights,
  PublishedWorkView,
  PublishScheduleDto,
  ReconciledSchedulesResult,
  WorkCommentFile,
  WorkGrowthSampleDto,
  WorkReviewNoteDto,
} from '../../src/api/types';

export interface SeedAccount {
  id: string;
  brand: string;
  platform: string;
  displayName: string;
  url?: string;
  avatarUrl?: string | null;
  enabled?: boolean;
  notes?: string;
  remoteId?: string;
  remoteHandle?: string;
}

export interface SeedSnapshot {
  id: string;
  accountId: string;
  date: string;
  followers: number;
  status?: 'active' | 'pending' | 'rejected';
  source?: string;
  capturedAt?: string;
  note?: string;
}

export interface SeedWork {
  id: string;
  title: string;
  url?: string | null;
  publishedAt: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares?: number | null;
  collects?: number | null;
  coverUrl?: string | null;
}

export interface SeedSidecarConfig {
  nodeReady?: boolean;
  nodeVersion?: string | null;
  browserReady?: boolean;
  browserName?: string | null;
  widgetRunning?: boolean;
  doctorLines?: string[];
}

// The mock state is rebuilt from sessionStorage JSON, so it is typed as `any` and
// `Array.isArray()` narrows to `any[]`; name the two tombstone queues explicitly so
// their `.filter((item) => ...)` callbacks keep a real element type.
interface DeletedBenchmarkAccountTombstone {
  stateId: string;
  account: BenchmarkAccountDto;
  snapshots?: unknown;
  works?: unknown;
}

interface DeletedBenchmarkVideoTombstone {
  stateId: string;
  video: BenchmarkVideoDto;
}

export interface MockBridgeSeed {
  monidKey?: string | null;
  tikhubKey?: string | null;
  aiKey?: string | null;
  dataSource?: 'auto' | 'monid' | 'tikHub';
  accounts?: SeedAccount[];
  snapshots?: SeedSnapshot[];
  followerWorks?: Record<string, SeedWork[]>;
  workReviews?: Record<string, WorkReviewNoteDto>;
  workGrowthHistory?: Record<string, Record<string, WorkGrowthSampleDto[]>>;
  workComments?: Record<string, WorkCommentFile>;
  publishSchedules?: PublishScheduleDto[];
  benchmarkAccounts?: BenchmarkAccountDto[];
  benchmarkSnapshots?: Record<string, BenchmarkSnapshotDto[]>;
  benchmarkWorks?: Record<string, BenchmarkWorksCacheDto>;
  benchmarkVideos?: BenchmarkVideoDto[];
  benchmarkDownloadMode?: 'success' | 'fail' | 'pending';
  benchmarkTranscribeMode?: 'success' | 'fail' | 'pending';
  sidecar?: SeedSidecarConfig;
  onboardingCompleted?: boolean;
  themeOverride?: 'system' | 'light' | 'dark';
  trendColorScheme?: 'red-up-green-down' | 'green-up-red-down';
}

// 15s 64x36 VP8 silent WebM (1083 bytes) generated via ffmpeg for Range 206 E2E playback
export const E2E_TINY_WEBM_BASE64 =
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAQLEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggP17AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAzUwAAAAAABZUrmvXrgEAAAAAAABO14EBc8WIQuL7GP/CuaqcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgUC6gSSagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3PVY8CLY8WIQuL7GP/CuapnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MTUuMDAwMDAwMDAwAB9DtnVA5+eBAKOrgQAAgNACAJ0BKkAAJAABhwiFhYiZhIgIAgJ08ma2LmY834WA/vv+/0G7AKOlgQPoAFECAAYQHAAYCADS3EbdJAAaFC1iAP7+wvsMApQbBZHKwKOigQfQABECAAYQEAAYABpP9AwAAdX/+AD+/y6pvVp9tCXeAKOigQu4ABECAAYQEAAYABpP9AwAAdX/+AD+/y6pvVp9tCXeAKOigQ+gABECAAYQEAAYABpP9AwAAdX/+AD+/y6pvVp9tCXeAKOigROIABECAAYQEAAYABpP9AwAAdX/+AD+/y6pvVp9tCXeAB9DtnVA3OeCF3CjooEAAAARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooED6AARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooEH0AARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooELuAARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooEPoAARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooETiAARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gAfQ7Z18OeCLuCjooEAAAARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooED6AARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gCjooEH0AARAgAGEBAAGAAaT/QMAAHV//gA/v8uqb1afbQl3gAcU7trkbuPs4EAt4r3gQHxggGx8IED';

export function localCivilDay(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isoAtOffsetHours(baseDay: string, hoursAfter: number): string {
  const [y, m, d] = baseDay.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d, 10, 0, 0) + hoursAfter * 3_600_000;
  return new Date(ms).toISOString();
}

export function makeSvgCoverDataUrl(title: string, bg: string, fg: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="${bg}"/><rect x="8" y="8" width="304" height="164" rx="8" fill="none" stroke="${fg}" stroke-opacity="0.24" stroke-width="1.5" stroke-dasharray="4 3"/><text x="160" y="92" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="16" font-weight="600" fill="${fg}">${title}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function makeSvgBuffer(label: string, bg: string, fg: string): Buffer {
  const escaped = label.replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="${bg}"/><rect x="8" y="8" width="304" height="164" rx="8" fill="none" stroke="${fg}" stroke-opacity="0.28" stroke-width="1.5" stroke-dasharray="4 3"/><text x="160" y="92" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="16" font-weight="600" fill="${fg}">${escaped}</text></svg>`;
  return Buffer.from(svg, 'utf8');
}

export function buildDemoMultiBrandSeed(): MockBridgeSeed {
  const today = localCivilDay(0);
  const d1 = localCivilDay(-1);
  const d2 = localCivilDay(-2);
  const d3 = localCivilDay(-3);
  const d4 = localCivilDay(-4);
  const d5 = localCivilDay(-5);
  const d7 = localCivilDay(-7);
  const d10 = localCivilDay(-10);
  const d14 = localCivilDay(-14);
  const d20 = localCivilDay(-20);
  const d30 = localCivilDay(-30);

  return {
    monidKey: 'monid_live_e2e_demo_9988',
    tikhubKey: 'tikhub_e2e_demo_7766',
    dataSource: 'auto',
    onboardingCompleted: true,
    accounts: [
      {
        id: 'acc-bili-1',
        brand: '积微工坊',
        platform: 'B站',
        displayName: '积微实验室',
        remoteId: '4028192',
        remoteHandle: '@inchwise_lab',
      },
      {
        id: 'acc-xhs-1',
        brand: '积微工坊',
        platform: '小红书',
        displayName: '积微笔记',
        remoteId: 'xhs-8821',
        remoteHandle: 'inchwise_notes',
      },
      {
        id: 'acc-dy-1',
        brand: '灵感手账',
        platform: '抖音',
        displayName: '手账日常',
        remoteId: 'dy-3109',
        remoteHandle: 'sketch_daily',
      },
      {
        id: 'acc-yt-1',
        brand: '灵感手账',
        platform: 'YouTube',
        displayName: 'Inchwise Studio',
        remoteId: 'UC_demo_studio',
        remoteHandle: '@inchwise_studio',
      },
    ],
    snapshots: [
      { id: 's-b-30', accountId: 'acc-bili-1', date: d30, followers: 16800 },
      { id: 's-b-20', accountId: 'acc-bili-1', date: d20, followers: 17450 },
      { id: 's-b-14', accountId: 'acc-bili-1', date: d14, followers: 17900 },
      { id: 's-b-10', accountId: 'acc-bili-1', date: d10, followers: 18400 },
      { id: 's-b-7', accountId: 'acc-bili-1', date: d7, followers: 19120 },
      { id: 's-b-5', accountId: 'acc-bili-1', date: d5, followers: 19650 },
      { id: 's-b-4', accountId: 'acc-bili-1', date: d4, followers: 19920 },
      { id: 's-b-3', accountId: 'acc-bili-1', date: d3, followers: 20180 },
      { id: 's-b-2', accountId: 'acc-bili-1', date: d2, followers: 20420 },
      { id: 's-b-1', accountId: 'acc-bili-1', date: d1, followers: 20650 },
      { id: 's-b-0', accountId: 'acc-bili-1', date: today, followers: 20998 },

      { id: 's-x-30', accountId: 'acc-xhs-1', date: d30, followers: 5400 },
      { id: 's-x-20', accountId: 'acc-xhs-1', date: d20, followers: 5620 },
      { id: 's-x-14', accountId: 'acc-xhs-1', date: d14, followers: 5840 },
      { id: 's-x-10', accountId: 'acc-xhs-1', date: d10, followers: 5980 },
      { id: 's-x-7', accountId: 'acc-xhs-1', date: d7, followers: 6100 },
      { id: 's-x-5', accountId: 'acc-xhs-1', date: d5, followers: 6210 },
      { id: 's-x-4', accountId: 'acc-xhs-1', date: d4, followers: 6320 },
      { id: 's-x-3', accountId: 'acc-xhs-1', date: d3, followers: 6410 },
      { id: 's-x-2', accountId: 'acc-xhs-1', date: d2, followers: 6490 },
      { id: 's-x-1', accountId: 'acc-xhs-1', date: d1, followers: 6580 },
      { id: 's-x-0', accountId: 'acc-xhs-1', date: today, followers: 6724 },

      { id: 's-d-30', accountId: 'acc-dy-1', date: d30, followers: 4200 },
      { id: 's-d-20', accountId: 'acc-dy-1', date: d20, followers: 4380 },
      { id: 's-d-14', accountId: 'acc-dy-1', date: d14, followers: 4520 },
      { id: 's-d-10', accountId: 'acc-dy-1', date: d10, followers: 4630 },
      { id: 's-d-7', accountId: 'acc-dy-1', date: d7, followers: 4720 },
      { id: 's-d-5', accountId: 'acc-dy-1', date: d5, followers: 4800 },
      { id: 's-d-4', accountId: 'acc-dy-1', date: d4, followers: 4840 },
      { id: 's-d-3', accountId: 'acc-dy-1', date: d3, followers: 4880 },
      { id: 's-d-2', accountId: 'acc-dy-1', date: d2, followers: 4910 },
      { id: 's-d-1', accountId: 'acc-dy-1', date: d1, followers: 4930 },
      { id: 's-d-0', accountId: 'acc-dy-1', date: today, followers: 4950 },

      { id: 's-y-30', accountId: 'acc-yt-1', date: d30, followers: 2600 },
      { id: 's-y-20', accountId: 'acc-yt-1', date: d20, followers: 2720 },
      { id: 's-y-14', accountId: 'acc-yt-1', date: d14, followers: 2810 },
      { id: 's-y-10', accountId: 'acc-yt-1', date: d10, followers: 2890 },
      { id: 's-y-7', accountId: 'acc-yt-1', date: d7, followers: 2980 },
      { id: 's-y-5', accountId: 'acc-yt-1', date: d5, followers: 3020 },
      { id: 's-y-4', accountId: 'acc-yt-1', date: d4, followers: 3050 },
      { id: 's-y-3', accountId: 'acc-yt-1', date: d3, followers: 3080 },
      { id: 's-y-2', accountId: 'acc-yt-1', date: d2, followers: 3110 },
      { id: 's-y-1', accountId: 'acc-yt-1', date: d1, followers: 3140 },
      { id: 's-y-0', accountId: 'acc-yt-1', date: today, followers: 3196 },
    ],
    followerWorks: {
      'acc-bili-1': [
        {
          id: 'w-b-1',
          title: '素描本桌面工作流拆解',
          publishedAt: `${d1}T10:00:00Z`,
          views: 28400,
          likes: 1920,
          comments: 146,
          coverUrl: makeSvgCoverDataUrl('素描本工作流', '#E8F2FF', '#1A1A1D'),
        },
        {
          id: 'w-b-2',
          title: '多账号增长复盘方法论',
          publishedAt: `${d5}T12:00:00Z`,
          views: 19200,
          likes: 1310,
          comments: 92,
          coverUrl: makeSvgCoverDataUrl('增长复盘方法', '#E8F7EE', '#1A1A1D'),
        },
      ],
      'acc-xhs-1': [
        {
          id: 'w-x-1',
          title: '周更复盘模板：数据颗粒度怎么定',
          publishedAt: `${today}T08:30:00Z`,
          views: 11200,
          likes: 860,
          comments: 64,
          coverUrl: makeSvgCoverDataUrl('周更复盘模板', '#FFEBEF', '#1A1A1D'),
        },
      ],
    },
  };
}

export function buildM3FullWorkbenchSeed(): MockBridgeSeed {
  const today = localCivilDay(0);
  const d1 = localCivilDay(-1);
  const d3 = localCivilDay(-3);
  const d5 = localCivilDay(-5);
  const d7 = localCivilDay(-7);
  const d10 = localCivilDay(-10);
  const d14 = localCivilDay(-14);
  const plus2 = localCivilDay(2);
  const plus4 = localCivilDay(4);

  const makeGrowth = (day: string, v1: number, v2: number, v3: number): WorkGrowthSampleDto[] => [
    { at: isoAtOffsetHours(day, 6), values: { views: v1 } },
    { at: isoAtOffsetHours(day, 24), values: { views: v2 } },
    { at: isoAtOffsetHours(day, 72), values: { views: v3 } },
  ];

  return {
    monidKey: 'monid_live_e2e_m3_8844',
    tikhubKey: 'tikhub_e2e_m3_5522',
    aiKey: 'sk-e2e-m3-deepseek-0011',
    dataSource: 'auto',
    onboardingCompleted: true,
    accounts: [
      {
        id: 'acc-bili-1',
        brand: '积微工坊',
        platform: 'B站',
        displayName: '积微实验室',
        url: 'https://space.bilibili.com/4028192',
        remoteId: '4028192',
        remoteHandle: '@inchwise_lab',
      },
      {
        id: 'acc-xhs-1',
        brand: '积微工坊',
        platform: '小红书',
        displayName: '积微笔记',
        url: 'https://www.xiaohongshu.com/user/profile/xhs8821',
        remoteId: '640000000000000001000001',
        remoteHandle: 'inchwise_notes',
      },
      {
        id: 'acc-dy-1',
        brand: '积微工坊',
        platform: '抖音',
        displayName: '积微短视频',
        url: 'https://www.douyin.com/user/dy3109',
        remoteId: 'MS4wLjABAAAAmockDouyinSecUid0001',
        remoteHandle: 'inchwise_dy',
      },
      {
        id: 'acc-wx-1',
        brand: '积微工坊',
        platform: '视频号',
        displayName: '积微视频号',
        url: 'https://channels.weixin.qq.com/',
        remoteId: 'v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder',
        remoteHandle: 'inchwise_wx',
      },
      {
        id: 'acc-yt-1',
        brand: '积微工坊',
        platform: 'YouTube',
        displayName: 'Inchwise Studio',
        url: 'https://www.youtube.com/channel/UCmockChannel0000000001',
        remoteId: 'UCmockChannel0000000001',
        remoteHandle: '@mockcreatoryt',
      },
      {
        id: 'acc-tt-1',
        brand: '积微工坊',
        platform: 'TikTok',
        displayName: 'Inchwise Global',
        url: 'https://www.tiktok.com/@tiktok_mock_01',
        remoteId: 'MS4wLjABAAAAmockTikTokSecUid0001',
        remoteHandle: '@tiktok_mock_01',
      },
    ],
    snapshots: [
      { id: 's-b-14', accountId: 'acc-bili-1', date: d14, followers: 18900 },
      { id: 's-b-7', accountId: 'acc-bili-1', date: d7, followers: 19600 },
      { id: 's-b-1', accountId: 'acc-bili-1', date: d1, followers: 20450 },
      { id: 's-b-0', accountId: 'acc-bili-1', date: today, followers: 20998 },

      { id: 's-x-7', accountId: 'acc-xhs-1', date: d7, followers: 6100 },
      { id: 's-x-1', accountId: 'acc-xhs-1', date: d1, followers: 6580 },
      { id: 's-x-0', accountId: 'acc-xhs-1', date: today, followers: 6724 },

      { id: 's-d-7', accountId: 'acc-dy-1', date: d7, followers: 9100 },
      { id: 's-d-1', accountId: 'acc-dy-1', date: d1, followers: 9480 },
      { id: 's-d-0', accountId: 'acc-dy-1', date: today, followers: 9650 },

      { id: 's-w-7', accountId: 'acc-wx-1', date: d7, followers: 4800 },
      { id: 's-w-1', accountId: 'acc-wx-1', date: d1, followers: 5020 },
      { id: 's-w-0', accountId: 'acc-wx-1', date: today, followers: 5180 },

      { id: 's-y-7', accountId: 'acc-yt-1', date: d7, followers: 14100 },
      { id: 's-y-1', accountId: 'acc-yt-1', date: d1, followers: 14520 },
      { id: 's-y-0', accountId: 'acc-yt-1', date: today, followers: 14800 },

      { id: 's-t-7', accountId: 'acc-tt-1', date: d7, followers: 7400 },
      { id: 's-t-1', accountId: 'acc-tt-1', date: d1, followers: 7780 },
      { id: 's-t-0', accountId: 'acc-tt-1', date: today, followers: 7990 },
    ],
    followerWorks: {
      'acc-bili-1': [
        {
          id: 'BV1m3demo001',
          title: '前 3 秒黄金钩子拆解与节奏复盘',
          url: 'https://www.bilibili.com/video/BV1m3demo001',
          publishedAt: `${d1}T10:00:00Z`,
          views: 34200,
          likes: 2180,
          comments: 184,
          shares: 96,
          collects: 840,
          coverUrl: 'https://i0.hdslb.com/bfs/archive/e2e_bili_1.jpg',
        },
        {
          id: 'BV1m3demo002',
          title: '如何把长图文改写成高完播口播脚本',
          url: 'https://www.bilibili.com/video/BV1m3demo002',
          publishedAt: `${d3}T10:00:00Z`,
          views: 18600,
          likes: 1120,
          comments: 92,
          shares: 48,
          collects: 420,
          coverUrl: 'https://i0.hdslb.com/bfs/archive/e2e_bili_2.jpg',
        },
        {
          id: 'BV1m3demo003',
          title: '桌面效率工具实测：数据复盘工作流',
          url: 'https://www.bilibili.com/video/BV1m3demo003',
          publishedAt: `${d7}T10:00:00Z`,
          views: 14900,
          likes: 880,
          comments: 65,
          shares: 31,
          collects: 310,
          coverUrl: 'https://i0.hdslb.com/bfs/archive/e2e_bili_3.jpg',
        },
        {
          id: 'BV1m3demo004',
          title: '新手常踩的 3 个剪辑节奏坑',
          url: 'https://www.bilibili.com/video/BV1m3demo004',
          publishedAt: `${d14}T10:00:00Z`,
          views: 11800,
          likes: 640,
          comments: 44,
          shares: 22,
          collects: 210,
          coverUrl: 'https://i0.hdslb.com/bfs/archive/e2e_bili_4.jpg',
        },
      ],
      'acc-xhs-1': [
        {
          id: 'xhs-demo-1',
          title: '小红书封面构图 4 个模板',
          url: 'https://www.xiaohongshu.com/explore/xhsdemo1',
          publishedAt: `${today}T09:00:00Z`,
          views: null,
          likes: 940,
          comments: 72,
          collects: 410,
          coverUrl: 'https://sns-img-qc.xhscdn.com/note/e2e_xhs_1.jpg',
        },
      ],
      'acc-dy-1': [
        {
          id: 'dy-demo-1',
          title: '抖音口播开场对比实验 #创作复盘',
          url: 'https://www.douyin.com/video/7440000000000000001',
          publishedAt: `${today}T08:00:00Z`,
          views: null,
          likes: 1420,
          comments: 98,
          shares: 52,
          collects: 290,
          coverUrl: 'https://p3.douyinpic.com/img/e2e_dy_1.jpeg',
        },
      ],
      'acc-wx-1': [
        {
          id: 'wx-demo-1',
          title: '视频号封面 Token 拼接与高清展示',
          url: 'https://channels.weixin.qq.com/sph/wx_demo_1',
          publishedAt: `${d1}T11:00:00Z`,
          views: null,
          likes: 620,
          comments: 49,
          shares: 38,
          collects: 150,
          coverUrl: 'https://finder.video.qq.com/251/20304/stodownload?m=e2e_wx&token=mockTokenE2E',
        },
      ],
      'acc-yt-1': [
        {
          id: 'ShtMock0001',
          title: 'YouTube Shorts：30秒拆解留存钩子',
          url: 'https://www.youtube.com/shorts/ShtMock0001',
          publishedAt: `${today}T07:30:00Z`,
          views: 45600,
          likes: 2450,
          comments: 132,
          coverUrl: 'https://i1.ytimg.com/vi/ShtMock0001/hqdefault.jpg',
        },
        {
          id: 'TKOg6RiC96g',
          title: 'YouTube Longform：完整制作复盘',
          url: 'https://www.youtube.com/watch?v=TKOg6RiC96g',
          publishedAt: `${d5}T12:00:00Z`,
          views: 16800,
          likes: 820,
          comments: 54,
          coverUrl: 'https://i1.ytimg.com/vi/TKOg6RiC96g/hqdefault.jpg',
        },
      ],
      'acc-tt-1': [
        {
          id: 'tt-demo-1',
          title: 'TikTok EU CDN 封面与完播测试',
          url: 'https://www.tiktok.com/@tiktok_mock_01/video/7550000000000000001',
          publishedAt: `${today}T06:00:00Z`,
          views: 38200,
          likes: 1890,
          comments: 76,
          shares: 45,
          coverUrl: 'https://p16-pu-sign-no.tiktokcdn-eu.com/e2e_tiktok_cover.jpeg',
        },
      ],
    },
    workReviews: {
      'B站:BV1m3demo001': {
        localVideoPath: 'benchmarks/videos/demo-review.webm',
        shortcomings: '前 3 秒铺垫稍慢，背景音乐人声对比还可以再拉开。',
        improvements: '下条前 2 秒直接上前后对比结果，字幕字号放大 15%。',
        updatedAt: `${today}T09:30:00Z`,
        checklist: {
          step1Compare: 'done',
          step2Watch: 'done',
          step3Notes: 'done',
        },
      },
    },
    workGrowthHistory: {
      'acc-bili-1': {
        BV1m3demo001: makeGrowth(d1, 8200, 19400, 34200),
        BV1m3demo002: makeGrowth(d3, 5100, 11800, 18600),
        BV1m3demo003: makeGrowth(d7, 4200, 9600, 14900),
        BV1m3demo004: makeGrowth(d14, 3400, 7800, 11800),
      },
    },
    workComments: {
      'acc-bili-1::BV1m3demo001': {
        platform: 'B站',
        accountId: 'acc-bili-1',
        workId: 'BV1m3demo001',
        fetchedAt: `${today}T09:15:00Z`,
        total: 6,
        comments: [
          {
            id: 'c1',
            author: '观众甲',
            text: '节奏很清晰，请问前 3 秒用的什么字体模板？',
            likes: 86,
            time: `${d1} 20:10`,
            replies: [{ id: 'c1-r1', author: '作者', text: '用的是思源黑体加粗描边。', likes: 12 }],
          },
          { id: 'c2', author: '观众乙', text: '对照案例非常实用，已三连！', likes: 54, time: `${d1} 21:05` },
          { id: 'c3', author: '观众丙', text: '怎么控制口播语速不卡壳？求续集拆解。', likes: 41, time: `${d1} 22:00` },
          { id: 'c4', author: '观众丁', text: '对比画面一目了然，干货满满。', likes: 28, time: `${today} 08:15` },
          { id: 'c5', author: '观众戊', text: '请问bgm音量设置多少合适？', likes: 19, time: `${today} 08:40` },
          { id: 'c6', author: '观众己', text: '干货太实在了，收藏反复看！', likes: 15, time: `${today} 09:00` },
        ],
      },
    },
    publishSchedules: [
      {
        id: 'sched-demo-1',
        title: '口播脚本拆解第 2 期',
        brand: '积微工坊',
        platforms: ['B站', '小红书'],
        scheduledDay: plus2,
        status: '制作中',
        notes: '重点对照前 3 秒钩子留存',
        benchmarkVideoId: 'bvid-demo-1',
        linkedWorkId: null,
        createdAt: `${today}T08:00:00Z`,
        updatedAt: `${today}T08:00:00Z`,
      },
      {
        id: 'sched-demo-2',
        title: '高效工作流清单',
        brand: '积微工坊',
        platforms: ['抖音'],
        scheduledDay: plus4,
        status: '待写稿',
        notes: '补充 3 个真实桌面截图',
        benchmarkVideoId: null,
        linkedWorkId: null,
        createdAt: `${today}T08:30:00Z`,
        updatedAt: `${today}T08:30:00Z`,
      },
    ],
    benchmarkAccounts: [
      {
        id: 'bacc-demo-1',
        platform: 'B站',
        binding: '88001122',
        name: '效率方法研究所',
        url: 'https://space.bilibili.com/88001122',
        addedAt: `${d10}T09:00:00Z`,
      },
    ],
    benchmarkSnapshots: {
      'bacc-demo-1': [
        { day: d7, followers: 82400, at: `${d7}T09:00:00Z` },
        { day: today, followers: 86900, at: `${today}T09:00:00Z` },
      ],
    },
    benchmarkWorks: {
      'bacc-demo-1': {
        fetchedAt: `${today}T09:00:00Z`,
        works: [
          {
            id: 'bw-1',
            title: '3 分钟讲清高留存开场模板',
            url: 'https://www.bilibili.com/video/BV1bench0001',
            publishedAt: `${d3}T10:00:00Z`,
            fetchedAt: `${today}T09:00:00Z`,
            views: 92400,
            likes: 6100,
            comments: 310,
            shares: 240,
            collects: 1950,
            previousValues: null,
            pageIndex: 0,
            coverUrl: null,
          },
        ],
      },
    },
    benchmarkVideos: [
      {
        id: 'bvid-demo-1',
        platform: 'B站',
        sourceUrl: 'https://www.bilibili.com/video/BV1bench0001',
        canonicalId: 'BV1bench0001',
        author: '效率方法研究所',
        title: '3 分钟讲清高留存开场模板',
        summaryText: '拆解黄金前 3 秒对比法与节奏切换点。',
        publishedAt: `${d3}T10:00:00Z`,
        views: 92400,
        likes: 6100,
        comments: 310,
        shares: 240,
        collects: 1950,
        durationSeconds: 15,
        localVideoFilename: 'bvid-demo-1.webm',
        coverFilename: null,
        playbackUrl: 'http://localhost:1420/__e2e_media__/benchmarks/videos/bvid-demo-1.webm',
        coverUrl: null,
        fileSizeBytes: 1083,
        downloadState: 'ready',
        downloadError: null,
        notes: '[00:03] 反常识开场提问\n[00:08] 插入前后对照画面',
        transcript: '[00:00] 为什么大多数视频前 3 秒就被划走？\n[00:06] 用一个对比案例告诉你答案。',
        aiBreakdown:
          '1. 前 3 秒钩子：直接用反常识问题抓痛点。\n2. 内容节奏：每 5 秒切换一次画面景别。',
        sourceBenchmarkAccountId: 'bacc-demo-1',
        addedAt: `${d3}T12:00:00Z`,
        updatedAt: `${today}T09:00:00Z`,
      },
    ],
    sidecar: {
      nodeReady: true,
      nodeVersion: 'v22.14.0',
      browserReady: true,
      browserName: 'Google Chrome',
      widgetRunning: false,
    },
  };
}

export async function installMockBridge(
  page: Page,
  seed: MockBridgeSeed = {},
): Promise<void> {
  // Serve controlled E2E video (HTTP 206 Range VP8 WebM) & SVG images without touching external CDNs
  await page.route('**/__e2e_media__/**', async (route) => {
    const req = route.request();
    const urlStr = req.url();
    const cleanPath = urlStr.split('?')[0].toLowerCase();
    if (/\.(mp4|webm|mov|m4v|mkv)$/.test(cleanPath)) {
      const videoBuf = Buffer.from(E2E_TINY_WEBM_BASE64, 'base64');
      const total = videoBuf.length;
      const rangeHeader = req.headers()['range'];
      if (rangeHeader && /^bytes=\d+-\d*$/i.test(rangeHeader.trim())) {
        const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim())!;
        const start = Math.min(Number(match[1]), total - 1);
        const rawEnd = match[2] ? Number(match[2]) : total - 1;
        const end = Math.min(Math.max(start, rawEnd), total - 1);
        const slice = videoBuf.subarray(start, end + 1);
        await route.fulfill({
          status: 206,
          contentType: 'video/webm',
          headers: {
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(slice.length),
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          },
          body: slice,
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'video/webm',
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(total),
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        },
        body: videoBuf,
      });
      return;
    }

    const label = decodeURIComponent(cleanPath.split('/').pop() || 'Cover');
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
      body: makeSvgBuffer(label, '#EDEAE2', '#1A1A1D'),
    });
  });

  // Intercept external CDN cover URLs deterministically (WeChat, TikTok, YouTube, Bilibili, Xiaohongshu, Douyin)
  const cdnRoutes: Array<{ pattern: string; label: string; bg: string }> = [
    { pattern: 'https://channels.weixin.qq.com/**', label: '视频号封面', bg: '#E6F5ED' },
    { pattern: 'https://finder.video.qq.com/**', label: '视频号 Token 封面', bg: '#E6F5ED' },
    { pattern: 'https://*.tiktokcdn.com/**', label: 'TikTok 封面', bg: '#EEF1FA' },
    { pattern: 'https://*.tiktokcdn-eu.com/**', label: 'TikTok EU 封面', bg: '#EEF1FA' },
    { pattern: 'https://*.tiktokcdn-us.com/**', label: 'TikTok US 封面', bg: '#EEF1FA' },
    { pattern: 'https://*.ibyteimg.com/**', label: 'TikTok 图集封面', bg: '#EEF1FA' },
    { pattern: 'https://*.ytimg.com/**', label: 'YouTube 封面', bg: '#FCECEC' },
    { pattern: 'https://*.hdslb.com/**', label: 'B站封面', bg: '#E8F2FF' },
    { pattern: 'https://*.xhscdn.com/**', label: '小红书封面', bg: '#FFEBEF' },
    { pattern: 'https://*.douyinpic.com/**', label: '抖音封面', bg: '#F2EEF9' },
  ];
  for (const cfg of cdnRoutes) {
    await page.route(cfg.pattern, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
        body: makeSvgBuffer(cfg.label, cfg.bg, '#1A1A1D'),
      });
    });
  }

  await page.addInitScript((initSeed: MockBridgeSeed) => {
    const STORAGE_KEY = '__inchwise_e2e_bridge_state_v1__';
    const LOG_KEY = '__inchwise_e2e_log_v1__';
    const EVENT_LOG_KEY = '__inchwise_e2e_events_v1__';
    const isFirstInit = !sessionStorage.getItem(STORAGE_KEY);
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    if (isFirstInit) {
      if (initSeed.onboardingCompleted !== undefined) {
        localStorage.setItem(
          'inchwise.ui.onboardingCompleted',
          JSON.stringify(initSeed.onboardingCompleted),
        );
      }
      if (initSeed.themeOverride !== undefined) {
        localStorage.setItem(
          'inchwise.ui.themeOverride',
          JSON.stringify(initSeed.themeOverride),
        );
      }
      if (initSeed.trendColorScheme !== undefined) {
        localStorage.setItem(
          'inchwise.ui.trendColorScheme',
          JSON.stringify(initSeed.trendColorScheme),
        );
      }
    }

    const todayStr = () => {
      const d = new Date();
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    const toE2eMediaUrl = (rawPath: string) => {
      const s = String(rawPath || '').trim();
      if (!s) return s;
      if (/^inchwise-media:\/\/localhost\//i.test(s)) {
        return `http://localhost:1420/__e2e_media__/${s.replace(/^inchwise-media:\/\/localhost\//i, '')}`;
      }
      if (/^https?:\/\//i.test(s)) return s;
      return `http://localhost:1420/__e2e_media__/${s.replace(/^\/+/, '')}`;
    };

    const parseCnNumber = (raw: string, fieldName = '数字'): number => {
      const label = fieldName.trim() || '数字';
      const s = String(raw || '')
        .replace(/[\u3000\u00A0]/g, ' ')
        .trim()
        .replace(/[,，]/g, '');
      if (!s) throw new Error(`${label}不能为空`);
      if (s.startsWith('-')) throw new Error(`${label}不能为负数`);
      const m = /^\+?\s*(\d+(?:\.\d+)?|\.\d+)\s*(万|w|千|k)?$/i.exec(s);
      if (!m) throw new Error(`无法解析${label}: ${raw}`);
      const numPart = m[1];
      const unit = (m[2] || '').toLowerCase();
      if (!unit && numPart.includes('.')) {
        throw new Error(`${label}需要整数或带「万/w/千/k」单位`);
      }
      const num = Number(numPart);
      const factor =
        unit === '万' || unit === 'w' ? 10000 : unit === '千' || unit === 'k' ? 1000 : 1;
      const result = Math.round(num * factor);
      if (!Number.isFinite(result) || result < 0 || result > 1_000_000_000_000) {
        throw new Error(`${label}超出有效范围`);
      }
      return result;
    };

    const normalizePlatform = (raw: string): string => {
      const lower = String(raw || '').trim().toLowerCase();
      if (lower === 'bilibili' || lower === 'b站') return 'B站';
      if (lower === 'xiaohongshu' || lower === 'xhs' || lower === '小红书') return '小红书';
      if (lower === 'douyin' || lower === '抖音') return '抖音';
      if (lower === 'shipinhao' || lower === 'wechatchannels' || lower === '视频号') return '视频号';
      if (lower === 'youtube') return 'YouTube';
      if (lower === 'x' || lower === 'twitter') return 'X';
      if (lower === 'instagram') return 'Instagram';
      if (lower === 'tiktok') return 'TikTok';
      return String(raw || '').trim();
    };

    const normalizeScheduleStatus = (raw?: string | null): '待写稿' | '制作中' | '已排期' => {
      const clean = String(raw ?? '').trim();
      if (clean === '待写稿' || clean === '制作中' || clean === '已排期') {
        return clean;
      }
      return '已排期';
    };

    const normalizeDay = (raw: string): string => {
      const clean = String(raw || '').trim();
      const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(clean);
      if (!m) throw new Error(`无效日期格式: ${raw}`);
      return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    };

    const civilDayToEpochDays = (day: string): number | null => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
      if (!m) return null;
      return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
    };

    const addDaysToDay = (day: string, offset: number): string => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
      if (!m) return day;
      const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + offset));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    };

    const toLocalDateKey = (raw: string): string | null => {
      const trimmed = String(raw || '').trim();
      if (!trimmed) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
      if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
        const dt = new Date(trimmed);
        if (!Number.isNaN(dt.getTime())) {
          const y = dt.getFullYear();
          const m = String(dt.getMonth() + 1).padStart(2, '0');
          const d = String(dt.getDate()).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
      }
      const m = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
      return m ? m[1] : null;
    };

    const parseMockBenchmarkVideoLink = (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed) throw new Error('请粘贴视频链接。');
      const urlMatches = trimmed.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
      if (urlMatches.length > 1) throw new Error('一次请只粘贴一条视频链接。');
      const url = urlMatches[0] ?? trimmed;
      if (!/^https?:\/\//i.test(url)) throw new Error('请提供有效的 http(s) 视频链接。');

      let host = '';
      let path = '';
      try {
        const parsed = new URL(url);
        host = parsed.hostname.toLowerCase();
        path = parsed.pathname.toLowerCase();
      } catch {
        throw new Error('请提供有效的 http(s) 视频链接。');
      }
      const matchesDomain = (d: string) => host === d || host.endsWith(`.${d}`);
      let platform: string | null = null;
      if (matchesDomain('bilibili.com') || host === 'b23.tv' || host === 'bili2233.cn') platform = 'bilibili';
      else if (matchesDomain('xiaohongshu.com') || host === 'xhslink.com' || host === 'xhslink.cn') platform = 'xiaohongshu';
      else if (matchesDomain('douyin.com') || matchesDomain('iesdouyin.com')) platform = 'douyin';
      else if (matchesDomain('youtube.com') || host === 'youtu.be') platform = 'youTube';
      else if (matchesDomain('tiktok.com')) platform = 'tikTok';
      else if (matchesDomain('channels.weixin.qq.com') || (host === 'weixin.qq.com' && path.startsWith('/sph/'))) platform = 'weChatChannels';

      if (!platform) {
        throw new Error('未识别到受支持的视频链接（支持抖音、TikTok、B站、小红书、YouTube、视频号）。');
      }
      let canonicalId: string | null = null;
      if (platform === 'bilibili') {
        canonicalId = /(BV[0-9A-Za-z]{10})/i.exec(url)?.[1] ?? /(av\d+)/i.exec(url)?.[1] ?? null;
      } else if (platform === 'xiaohongshu') {
        canonicalId = /(?:explore|discovery\/item)\/([0-9a-fA-F]{16,32})/.exec(url)?.[1] ?? null;
      } else if (platform === 'douyin') {
        canonicalId = /(?:video|note)\/(\d+)/.exec(url)?.[1] ?? /v\.douyin\.com\/([A-Za-z0-9]+)/.exec(url)?.[1] ?? null;
      } else if (platform === 'youTube') {
        canonicalId =
          /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url)?.[1] ??
          /[?&]v=([A-Za-z0-9_-]{11})/.exec(url)?.[1] ??
          /\/shorts\/([A-Za-z0-9_-]{11})/.exec(url)?.[1] ??
          null;
      } else if (platform === 'tikTok') {
        canonicalId = /\/video\/(\d+)/.exec(url)?.[1] ?? /vm\.tiktok\.com\/([A-Za-z0-9]+)/.exec(url)?.[1] ?? null;
      }
      if (!canonicalId) {
        canonicalId = url.replace(/https?:\/\//i, '').replace(/[^A-Za-z0-9_-]+/g, '-').slice(-24) || 'link-item';
      }
      return { url, platform, canonicalId };
    };

    const buildLocalInsights = (file: WorkCommentFile): LocalCommentInsights => {
      const comments = file.comments ?? [];
      const questions = comments
        .filter((c) => /[？?]|怎么|如何|哪里|多少|什么|求/.test(c.text))
        .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0))
        .slice(0, 8)
        .map((c) => ({ text: c.text, likes: c.likes ?? 0 }));
      const tokenCounts = new Map<string, number>();
      const stop = new Set(['这个', '那个', '真的', '觉得', '感觉', '就是', '还是', '可以', '非常']);
      for (const c of comments) {
        const perComment = new Set<string>();
        const matches = c.text.match(/[\u4e00-\u9fa5]{2,4}|[A-Za-z0-9]{2,}/g) ?? [];
        for (const token of matches) {
          if (!stop.has(token)) perComment.add(token);
        }
        for (const token of perComment) {
          tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
        }
      }
      const keywords = Array.from(tokenCounts.entries())
        .filter(([, count]) => count >= 2)
        .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([word, count]) => ({ word, count }));
      return {
        total: comments.length,
        questions,
        questionCount: questions.length,
        keywords:
          keywords.length > 0
            ? keywords
            : comments.length > 0
              ? [{ word: '内容', count: Math.min(comments.length, 3) }]
              : [],
        praise: comments.filter((c) => /好|棒|喜欢|赞|厉害|实用|干货/.test(c.text)).length,
        complaints: comments.filter((c) => /差|慢|难|卡|贵|水|听不清/.test(c.text)).length,
        summary: `共分析 ${comments.length} 条评论，发现 ${questions.length} 条观众提问（本地分析）`,
      };
    };

    const loadOrCreateState = () => {
      const existing = sessionStorage.getItem(STORAGE_KEY);
      if (existing) {
        return JSON.parse(existing);
      }
      const bindings: Record<string, unknown> = {};
      const accounts = (initSeed.accounts || []).map((a) => {
        if (a.remoteId) {
          bindings[a.id] = {
            id: a.remoteId,
            platform: a.platform,
          };
        }
        return {
          id: a.id,
          brand: a.brand,
          platform: a.platform,
          displayName: a.displayName,
          url: a.url || '',
          avatarUrl: a.avatarUrl ?? null,
          enabled: a.enabled ?? true,
          notes: a.notes || '',
          createdAt: new Date().toISOString(),
        };
      });

      const snapshots = (initSeed.snapshots || []).map((s) => {
        const status = s.status || 'active';
        const capturedAt = s.capturedAt || `${s.date}T09:00:00.000Z`;
        return {
          id: s.id,
          accountId: s.accountId,
          date: s.date,
          followers: s.followers,
          views: null,
          likes: null,
          works: null,
          source: s.source || 'manual',
          capturedAt,
          status,
          submittedBy: s.source || 'manual',
          submittedAt: capturedAt,
          decidedAt: status === 'active' ? capturedAt : '',
          previousValuesNote: s.note || '',
        };
      });

      const followerWorks: Record<string, unknown[]> = {};
      for (const [accId, works] of Object.entries(initSeed.followerWorks || {})) {
        followerWorks[accId] = works.map((w) => ({
          id: w.id,
          title: w.title,
          url: w.url ?? null,
          publishedAt: w.publishedAt,
          fetchedAt: new Date().toISOString(),
          views: w.views,
          likes: w.likes,
          comments: w.comments,
          shares: w.shares ?? null,
          collects: w.collects ?? null,
          coverUrl: w.coverUrl ?? null,
          pageIndex: 0,
          previousValues: null,
        }));
      }

      const benchmarkVideos = (initSeed.benchmarkVideos || []).map((v) => ({
        ...v,
        playbackUrl: v.playbackUrl ? toE2eMediaUrl(v.playbackUrl) : null,
      }));

      const initial = {
        revision: 1,
        idSeq: 200,
        monidKey: initSeed.monidKey ?? null,
        tikhubKey: initSeed.tikhubKey ?? null,
        aiKey: initSeed.aiKey ?? null,
        aiBaseUrl: 'https://api.deepseek.com',
        aiModel: 'deepseek-flash',
        dataSource: initSeed.dataSource ?? 'auto',
        accounts,
        bindings,
        snapshots,
        followerWorks,
        csvMappings: [],
        workReviews: initSeed.workReviews ?? {},
        workGrowthHistory: initSeed.workGrowthHistory ?? {},
        workComments: initSeed.workComments ?? {},
        benchmarkAccounts: initSeed.benchmarkAccounts ?? [],
        benchmarkSnapshots: initSeed.benchmarkSnapshots ?? {},
        benchmarkWorks: initSeed.benchmarkWorks ?? {},
        benchmarkVideos,
        publishSchedules: initSeed.publishSchedules ?? [],
        benchmarkDownloadMode: initSeed.benchmarkDownloadMode ?? 'success',
        benchmarkTranscribeMode: initSeed.benchmarkTranscribeMode ?? 'success',
        sidecar: {
          running: initSeed.sidecar?.widgetRunning ?? false,
          port: 8787,
          nodeReady: initSeed.sidecar?.nodeReady ?? true,
          nodeVersion: initSeed.sidecar?.nodeVersion !== undefined ? initSeed.sidecar.nodeVersion : 'v22.14.0',
          browserReady: initSeed.sidecar?.browserReady ?? true,
          browserName: initSeed.sidecar?.browserName !== undefined ? initSeed.sidecar.browserName : 'Google Chrome',
          doctorLines: initSeed.sidecar?.doctorLines ?? ['B站：已登录', '视频号：已登录'],
          lastMessage: null as string | null,
        },
        lastDeletedTombstone: null,
        deletedBenchmarkAccounts: [] as DeletedBenchmarkAccountTombstone[],
        deletedBenchmarkVideos: [] as DeletedBenchmarkVideoTombstone[],
        backups: [{ fileName: 'state-2026-11-26-090000.json', sizeBytes: 4096 }],
        backupPayloads: {},
        trayVisible: true,
        trayCardVisible: false,
        schedulerStatus: {
          enabled: true,
          minuteOfDay: 540,
          timeText: '09:00',
          includeWorks: true,
          includeBenchmarks: false,
          isIsolatedRoot: true,
          isRunning: false,
          scheduleHint: '每日 09:00 自动刷新（预览模式）',
          statusText: '独立测试工作区（不自动后台请求）',
          todayRecord: null,
        },
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
      return initial;
    };

    const saveState = (st: ReturnType<typeof loadOrCreateState>) => {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    };

    const appendLog = (cmd: string, args: unknown) => {
      const prev = JSON.parse(sessionStorage.getItem(LOG_KEY) || '[]');
      prev.push({ cmd, args, at: Date.now() });
      sessionStorage.setItem(LOG_KEY, JSON.stringify(prev));
      (window as unknown as Record<string, unknown>).__INCHWISE_E2E_LOG__ = prev;
    };

    (window as unknown as Record<string, unknown>).__INCHWISE_E2E_LOG__ = JSON.parse(
      sessionStorage.getItem(LOG_KEY) || '[]',
    );
    (window as unknown as Record<string, unknown>).__INCHWISE_E2E_EVENTS__ = JSON.parse(
      sessionStorage.getItem(EVENT_LOG_KEY) || '[]',
    );

    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    const emit = (ev: string, payload: unknown) => {
      const prevEvents = JSON.parse(sessionStorage.getItem(EVENT_LOG_KEY) || '[]');
      prevEvents.push({ event: ev, payload, at: Date.now() });
      sessionStorage.setItem(EVENT_LOG_KEY, JSON.stringify(prevEvents));
      (window as unknown as Record<string, unknown>).__INCHWISE_E2E_EVENTS__ = prevEvents;
      const set = listeners.get(ev);
      if (!set) return;
      for (const fn of set) {
        fn(payload);
      }
    };

    const buildReconciledSchedules = (st: ReturnType<typeof loadOrCreateState>): ReconciledSchedulesResult => {
      const accountById = new Map<string, AccountDto>();
      for (const acc of st.accounts as AccountDto[]) {
        accountById.set(acc.id, acc);
      }
      const publishedWorks: Array<{ work: PublishedWorkView; day: string }> = [];
      for (const [accountId, works] of Object.entries(st.followerWorks as Record<string, Array<Record<string, unknown>>>)) {
        const acc = accountById.get(accountId);
        if (!acc) continue;
        const platform = normalizePlatform(acc.platform);
        for (const w of works) {
          const pub = w.publishedAt ? String(w.publishedAt) : '';
          const day = toLocalDateKey(pub);
          if (!day) continue;
          publishedWorks.push({
            day,
            work: {
              id: String(w.id),
              workId: String(w.id),
              accountId,
              brand: acc.brand,
              platform,
              title: String(w.title ?? ''),
              url: w.url ? String(w.url) : null,
              publishedAt: pub,
              views: (w.views as number | null) ?? null,
              likes: (w.likes as number | null) ?? null,
              comments: (w.comments as number | null) ?? null,
              shares: (w.shares as number | null) ?? null,
              collects: (w.collects as number | null) ?? null,
            },
          });
        }
      }

      const candidates: Array<{
        scheduleId: string;
        scheduleDay: string;
        platform: string;
        work: PublishedWorkView;
        score: number;
        dayDist: number;
      }> = [];

      const activeSchedules = (st.publishSchedules as PublishScheduleDto[]).filter(
        (sched) => sched.triageState !== 'inbox' && sched.triageState !== 'evergreen',
      );
      for (const sched of activeSchedules) {
        const schedEpoch = civilDayToEpochDays(sched.scheduledDay);
        for (const rawPlat of sched.platforms) {
          const platform = normalizePlatform(rawPlat);
          const variantTitle = sched.platformVariants?.[platform]?.trim();
          const schedTitle = (variantTitle || sched.title).trim().toLowerCase();
          for (const pw of publishedWorks) {
            if (pw.work.brand !== sched.brand || pw.work.platform !== platform) continue;
            const explicitLink =
              Boolean(sched.linkedWorkId) &&
              (sched.linkedWorkId === pw.work.id || sched.linkedWorkId === pw.work.workId);
            const workEpoch = civilDayToEpochDays(pw.day);
            const dayDist =
              schedEpoch !== null && workEpoch !== null ? Math.abs(workEpoch - schedEpoch) : 999;
            if (!explicitLink && dayDist > 1) continue;
            const workTitle = pw.work.title.trim().toLowerCase();
            const exactTitle = schedTitle.length > 0 && schedTitle === workTitle;
            const substrTitle =
              schedTitle.length > 0 && (workTitle.includes(schedTitle) || schedTitle.includes(workTitle));
            const score = (explicitLink ? 10 : 0) + (exactTitle ? 3 : substrTitle ? 2 : 0) + (dayDist === 0 ? 1 : 0);
            candidates.push({
              scheduleId: sched.id,
              scheduleDay: sched.scheduledDay,
              platform,
              work: pw.work,
              score,
              dayDist,
            });
          }
        }
      }

      candidates.sort(
        (a, b) =>
          b.score - a.score ||
          a.dayDist - b.dayDist ||
          a.scheduleDay.localeCompare(b.scheduleDay) ||
          a.scheduleId.localeCompare(b.scheduleId) ||
          a.work.id.localeCompare(b.work.id),
      );

      const matchedSlotKeys = new Set<string>();
      const matchedWorkKeys = new Set<string>();
      const reconciled: Record<string, Record<string, PublishedWorkView>> = {};

      for (const cand of candidates) {
        const slotKey = `${cand.scheduleId}::${cand.platform}`;
        const workKey = `${cand.work.accountId}::${cand.work.id}`;
        if (matchedSlotKeys.has(slotKey) || matchedWorkKeys.has(workKey)) continue;
        matchedSlotKeys.add(slotKey);
        matchedWorkKeys.add(workKey);
        if (!reconciled[cand.scheduleId]) reconciled[cand.scheduleId] = {};
        reconciled[cand.scheduleId][cand.platform] = cand.work;
      }

      const calendarEntries: CalendarScheduleEntry[] = [];
      for (const sched of activeSchedules) {
        for (const rawPlat of sched.platforms) {
          const platform = normalizePlatform(rawPlat);
          const slotKey = `${sched.id}::${platform}`;
          if (matchedSlotKeys.has(slotKey)) continue;
          const variantTitle = sched.platformVariants?.[platform]?.trim();
          calendarEntries.push({
            day: sched.scheduledDay,
            accountId: null,
            brand: sched.brand,
            platform,
            title: variantTitle || sched.title,
            state: 'scheduled',
            scheduleId: sched.id,
          });
        }
      }

      return { reconciled, calendarEntries };
    };

    const buildSnapshot = (st: ReturnType<typeof loadOrCreateState>) => ({
      startupStatus: { ready: true, startupError: null },
      revision: st.revision,
      stateHash: `sha256:e2e_rev_${st.revision}`,
      updatedAt: new Date().toISOString(),
      stateId: 'e2e-mock-state-id',
      lastPersistWarning: null,
      statusMessage: 'E2E 内存工作区就绪',
      safeDataDir: '/tmp/inchwise-e2e-isolated',
      isIsolatedRoot: true,
      accounts: st.accounts,
      platformBindings: st.bindings,
      accountSnapshots: st.snapshots,
      accountCsvMappings: st.csvMappings,
      followerWorks: st.followerWorks,
      followerWorksLists: {},
      workGrowthHistory: st.workGrowthHistory,
      workReviews: st.workReviews,
      benchmarkAccounts: st.benchmarkAccounts,
      benchmarkSnapshots: st.benchmarkSnapshots,
      benchmarkWorks: st.benchmarkWorks,
      benchmarkVideos: st.benchmarkVideos,
      publishSchedules: st.publishSchedules,
      reconciledSchedules: buildReconciledSchedules(st),
      credentialsStatus: {
        monid: {
          configured: Boolean(st.monidKey),
          source: st.monidKey ? 'localFile' : 'unconfigured',
          maskedPreview: st.monidKey ? `${st.monidKey.slice(0, 10)}...${st.monidKey.slice(-4)}` : null,
        },
        tikhub: {
          configured: Boolean(st.tikhubKey),
          source: st.tikhubKey ? 'localFile' : 'unconfigured',
          maskedPreview: st.tikhubKey ? `${st.tikhubKey.slice(0, 8)}...${st.tikhubKey.slice(-4)}` : null,
        },
        ai: {
          configured: Boolean(st.aiKey),
          source: st.aiKey ? 'localFile' : 'unconfigured',
          maskedPreview: st.aiKey ? `sk-...${st.aiKey.slice(-4)}` : null,
          baseUrl: st.aiBaseUrl,
          baseUrlFromEnv: false,
          model: st.aiModel,
          modelFromEnv: false,
        },
        feishu: {
          configured: Boolean(st.feishuWebhook),
          source: st.feishuWebhook ? 'localFile' : 'unconfigured',
          maskedPreview: st.feishuWebhook ? `htt...${String(st.feishuWebhook).slice(-4)}` : null,
        },
        dataSource: st.dataSource,
        dataSourceFromEnv: false,
        canPersist: true,
        isIsolatedRoot: true,
        usesKeychain: false,
      },
      schedulerStatus: st.schedulerStatus,
    });

    const activeDownloads = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    const activeTranscribes = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

    const performAccountRefresh = (st: ReturnType<typeof loadOrCreateState>, acc: Record<string, unknown>) => {
      const today = todayStr();
      const accId = String(acc.id);
      const latest = (st.snapshots as Array<{ accountId: string; status: string; date: string; followers: number }>)
        .filter((s) => s.accountId === accId && s.status === 'active')
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      const nextFollowers = (latest ? latest.followers : 10000) + 125;
      st.snapshots = (st.snapshots as Array<{ accountId: string; date: string; status: string }>).filter(
        (s) => !(s.accountId === accId && s.date === today && s.status === 'active'),
      );
      const nowIso = new Date().toISOString();
      st.snapshots.push({
        id: `snap-ref-${st.idSeq++}`,
        accountId: accId,
        date: today,
        followers: nextFollowers,
        views: 50000,
        likes: 3200,
        works: 12,
        source: 'gateway:monid',
        capturedAt: nowIso,
        status: 'active',
        submittedBy: 'monid',
        submittedAt: nowIso,
        decidedAt: nowIso,
        previousValuesNote: '',
      });
      if (!st.followerWorks[accId] || st.followerWorks[accId].length === 0) {
        st.followerWorks[accId] = [
          {
            id: `w-ref-${accId}`,
            title: `${String(acc.displayName)} 最新动态`,
            url: null,
            publishedAt: `${today}T09:00:00Z`,
            fetchedAt: nowIso,
            views: 9400,
            likes: 620,
            comments: 48,
            shares: 15,
            collects: 80,
            coverUrl: null,
            pageIndex: 0,
            previousValues: null,
          },
        ];
      }
      return {
        accountId: accId,
        followers: nextFollowers,
        worksKept: st.followerWorks[accId].length,
        warning: null,
        source: 'monid',
      };
    };

    const bridge = {
      async invoke(cmd: string, args: Record<string, unknown> = {}) {
        appendLog(cmd, args);
        const st = loadOrCreateState();

        switch (cmd) {
          case 'ping':
            return 'pong';
          case 'app_info':
            return {
              name: 'Inchwise',
              version: '1.1.2',
              platform: 'macos',
              arch: 'aarch64',
              rootDir: '/tmp/inchwise-e2e-isolated',
              isIsolatedRoot: true,
              stateSchemaVersion: 2,
            };
          case 'workspace_startup_status':
            return { ready: true, startupError: null };
          case 'get_safe_data_dir':
            return {
              rootDir: '/tmp/inchwise-e2e-isolated',
              backupsDir: '/tmp/inchwise-e2e-isolated/backups',
              isIsolatedRoot: true,
            };
          case 'get_workspace_snapshot':
            return buildSnapshot(st);
          case 'list_backups':
            return st.backups;
          case 'create_backup': {
            const seq = st.idSeq++;
            const fileName = `state-2026-11-26-e2e-${seq}.json`;
            st.backups.unshift({ fileName, sizeBytes: 4096 + seq });
            st.backupPayloads[fileName] = JSON.stringify({
              accounts: st.accounts,
              bindings: st.bindings,
              snapshots: st.snapshots,
              followerWorks: st.followerWorks,
            });
            saveState(st);
            return { fileName, sizeBytes: 4096 + seq };
          }
          case 'restore_backup': {
            const fileName = String(args.fileName || '');
            const raw = st.backupPayloads[fileName];
            if (raw) {
              const parsed = JSON.parse(raw);
              st.accounts = parsed.accounts;
              st.bindings = parsed.bindings;
              st.snapshots = parsed.snapshots;
              st.followerWorks = parsed.followerWorks;
            }
            st.revision += 1;
            st.lastDeletedTombstone = null;
            st.deletedBenchmarkAccounts = [];
            st.deletedBenchmarkVideos = [];
            saveState(st);
            emit('workspace://state-updated', { reason: 'restore_backup', revision: st.revision });
            return {
              message: `已从备份 ${fileName} 恢复工作区（rev ${st.revision}）`,
              snapshot: buildSnapshot(st),
            };
          }
          case 'get_credential_status':
            return buildSnapshot(st).credentialsStatus;
          case 'save_credentials': {
            const input = (args.input || {}) as Record<string, { action?: string; value?: string } | string>;
            if (input.monidApiKey && typeof input.monidApiKey === 'object') {
              if (input.monidApiKey.action === 'remove') st.monidKey = null;
              else if (input.monidApiKey.action === 'set') st.monidKey = input.monidApiKey.value || null;
            }
            if (input.tikhubApiKey && typeof input.tikhubApiKey === 'object') {
              if (input.tikhubApiKey.action === 'remove') st.tikhubKey = null;
              else if (input.tikhubApiKey.action === 'set') st.tikhubKey = input.tikhubApiKey.value || null;
            }
            if (input.aiApiKey && typeof input.aiApiKey === 'object') {
              if (input.aiApiKey.action === 'remove') st.aiKey = null;
              else if (input.aiApiKey.action === 'set') st.aiKey = input.aiApiKey.value || null;
            }
            if (input.feishuWebhook && typeof input.feishuWebhook === 'object') {
              if (input.feishuWebhook.action === 'remove') st.feishuWebhook = null;
              else if (input.feishuWebhook.action === 'set') st.feishuWebhook = input.feishuWebhook.value || null;
            }
            if (input.aiBaseUrl && typeof input.aiBaseUrl === 'object') {
              if (input.aiBaseUrl.action === 'resetDefault') st.aiBaseUrl = 'https://api.deepseek.com';
              else if (input.aiBaseUrl.value) st.aiBaseUrl = input.aiBaseUrl.value;
            }
            if (input.aiModel && typeof input.aiModel === 'object') {
              if (input.aiModel.action === 'resetDefault') st.aiModel = 'deepseek-flash';
              else if (input.aiModel.value) st.aiModel = input.aiModel.value;
            }
            if (typeof input.dataSource === 'string') st.dataSource = input.dataSource;
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'save_credentials', revision: st.revision });
            return buildSnapshot(st).credentialsStatus;
          }
          case 'migrate_keychain_credentials':
            return { migratedProviders: [], status: buildSnapshot(st).credentialsStatus };
          case 'send_feishu_notification': {
            if (!st.feishuWebhook) {
              throw new Error('请先在「设置 → 团队飞书机器人通知」填写并保存 Webhook 地址。');
            }
            return { sent: true, message: '已发送飞书交互战报卡片' };
          }
          case 'test_gateway_connection': {
            const src = args.source === 'tikHub' ? 'tikHub' : 'monid';
            return {
              source: src,
              ok: true,
              balanceUsd: src === 'monid' ? 12.5 : null,
              heldUsd: 0,
              freeCreditUsd: 1.0,
              currency: 'USD',
              accountLabel: 'e2e-demo',
              topupUrl: src === 'monid' ? 'https://monid.ai' : 'https://api.tikhub.io',
              monthlyQuotaUsed: src === 'tikHub' ? 120 : null,
              monthlyQuotaLimit: src === 'tikHub' ? 5000 : null,
              summary: src === 'monid' ? 'Monid 连接成功（E2E Mock）' : 'TikHub 连接成功（E2E Mock）',
            };
          }
          case 'test_ai_connection':
            return { ok: true, message: 'AI 模型连通成功（E2E Mock）' };
          case 'get_monid_wallet_balance':
            if (!st.monidKey) throw new Error('请先在服务设置中配置 Monid API 密钥。');
            return {
              source: 'monid',
              ok: true,
              balanceUsd: 12.5,
              heldUsd: 0,
              freeCreditUsd: 1.0,
              currency: 'USD',
              accountLabel: 'e2e-demo',
              topupUrl: 'https://monid.ai',
              monthlyQuotaUsed: null,
              monthlyQuotaLimit: null,
              summary: '余额 $12.50',
            };
          case 'get_tikhub_monthly_usage':
            return { used: 120, limit: 5000, estimatedUsd: 1.2, budgetText: '120 / 5,000 次' };
          case 'get_gateway_connectivity':
            return {
              dataSource: st.dataSource,
              monid: st.monidKey
                ? {
                    source: 'monid',
                    ok: true,
                    balanceUsd: 12.5,
                    heldUsd: 0,
                    freeCreditUsd: 1.0,
                    currency: 'USD',
                    accountLabel: 'e2e-demo',
                    topupUrl: 'https://monid.ai',
                    monthlyQuotaUsed: null,
                    monthlyQuotaLimit: null,
                    summary: '余额 $12.50',
                  }
                : null,
              tikhub: null,
              tikhubUsage: { used: 120, limit: 5000, estimatedUsd: 1.2, budgetText: '120 / 5,000 次' },
            };
          case 'check_local_environment':
            return {
              platform: 'macos',
              readyCount: 4,
              totalCount: 4,
              tools: [
                { id: 'node', name: 'Node.js', status: 'ready', path: '/usr/local/bin/node', version: 'v22.23.5', requirement: '>= 22.5', hint: '已就绪', installCommand: null, packageManager: 'brew' },
                { id: 'chrome', name: 'Google Chrome', status: 'ready', path: '/Applications/Google Chrome.app', version: '136.0', requirement: null, hint: 'CDP 就绪', installCommand: null, packageManager: 'brew' },
                { id: 'yt-dlp', name: 'yt-dlp', status: 'ready', path: '/opt/homebrew/bin/yt-dlp', version: '2026.01.01', requirement: null, hint: '已就绪', installCommand: null, packageManager: 'brew' },
                { id: 'ffmpeg', name: 'FFmpeg', status: 'ready', path: '/opt/homebrew/bin/ffmpeg', version: '7.1', requirement: null, hint: '已就绪', installCommand: null, packageManager: 'brew' },
              ],
            };
          case 'get_scheduler_status':
            return st.schedulerStatus;
          case 'update_scheduler_settings': {
            const settings = (args.settings || {}) as Record<string, unknown>;
            const rawMin = Number(settings.minuteOfDay ?? st.schedulerStatus.minuteOfDay ?? 540);
            const minuteOfDay = Number.isFinite(rawMin) && rawMin >= 0 && rawMin < 1440 ? Math.round(rawMin) : 540;
            const timeText = `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
            const enabled = typeof settings.enabled === 'boolean' ? settings.enabled : Boolean(st.schedulerStatus.enabled);
            st.schedulerStatus = {
              ...st.schedulerStatus,
              ...settings,
              enabled,
              minuteOfDay,
              timeText,
              scheduleHint: enabled ? `每日 ${timeText} 自动刷新（预览模式）` : '已关闭每日自动刷新',
            };
            saveState(st);
            return st.schedulerStatus;
          }
          case 'trigger_daily_refresh': {
            const record = {
              day: todayStr(),
              attempts: 1,
              lastAttempt: new Date().toISOString(),
              followersDone: true,
              worksDone: st.schedulerStatus.includeWorks,
              benchmarksDone: st.schedulerStatus.includeBenchmarks,
              failed: false,
              note: 'E2E 手动触发完成',
            };
            st.schedulerStatus = { ...st.schedulerStatus, todayRecord: record };
            saveState(st);
            emit('scheduler://status', st.schedulerStatus);
            return record;
          }
          case 'create_account': {
            const input = (args.input || {}) as Record<string, unknown>;
            const id = `acc-e2e-${st.idSeq++}`;
            const acc = {
              id,
              brand: String(input.brand || '').trim(),
              platform: normalizePlatform(String(input.platform || '')),
              displayName: String(input.displayName || '').trim(),
              url: String(input.url || '').trim(),
              avatarUrl: null,
              enabled: true,
              notes: String(input.notes || ''),
              createdAt: new Date().toISOString(),
            };
            st.accounts.push(acc);
            if (input.followerBindingId) {
              st.bindings[id] = { id: String(input.followerBindingId), platform: acc.platform };
            }
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'create_account', revision: st.revision });
            return acc;
          }
          case 'update_account': {
            const input = (args.input || {}) as Record<string, unknown>;
            const found = st.accounts.find((a: { id: string }) => a.id === input.id);
            if (found) Object.assign(found, input);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'update_account', revision: st.revision });
            return found;
          }
          case 'set_account_enabled': {
            const id = String(args.id || '');
            const found = st.accounts.find((a: { id: string }) => a.id === id);
            if (!found) throw new Error(`Account not found: ${id}`);
            found.enabled = Boolean(args.enabled);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'set_account_enabled', revision: st.revision });
            return { ...found };
          }
          case 'rename_brand': {
            const from = String(args.oldName || '').trim();
            const to = String(args.newName || '').trim();
            if (!from || !to) throw new Error('品牌名不能为空');
            let count = 0;
            for (const a of st.accounts) {
              if (a.brand === from) {
                a.brand = to;
                count += 1;
              }
            }
            for (const s of st.publishSchedules) {
              if (s.brand === from) s.brand = to;
            }
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'rename_brand', revision: st.revision });
            return count;
          }
          case 'bind_account': {
            const input = (args.input || {}) as Record<string, unknown>;
            const id = String(input.id || '');
            const found = st.accounts.find((a: { id: string }) => a.id === id);
            if (!found) throw new Error(`Account not found: ${id}`);
            const platform = normalizePlatform(String(input.platform || found.platform || ''));
            const remoteId = String(input.remoteId || '').trim();
            found.platform = platform;
            if (typeof input.displayName === 'string' && input.displayName.trim()) {
              found.displayName = input.displayName.trim();
            }
            if (input.url != null) found.url = String(input.url).trim();
            st.bindings[id] = { id: remoteId, platform };
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'bind_account', revision: st.revision });
            return { ...found };
          }
          case 'unbind_account': {
            const id = String(args.id || '');
            delete st.bindings[id];
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'unbind_account', revision: st.revision });
            return true;
          }
          case 'delete_account': {
            const id = String(args.id || '');
            const idx = st.accounts.findIndex((a: { id: string }) => a.id === id);
            if (idx === -1) throw new Error('Account not found');
            const [acc] = st.accounts.splice(idx, 1);
            const removedSnapshots = st.snapshots.filter((s: { accountId: string }) => s.accountId === id);
            st.snapshots = st.snapshots.filter((s: { accountId: string }) => s.accountId !== id);
            const removedBinding = st.bindings[id] || null;
            delete st.bindings[id];
            const removedWorks = st.followerWorks[id] || [];
            delete st.followerWorks[id];
            const undoId = `undo-e2e-${st.idSeq++}`;
            st.lastDeletedTombstone = {
              undoId,
              account: acc,
              binding: removedBinding,
              snapshots: removedSnapshots,
              works: removedWorks,
            };
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'delete_account', revision: st.revision });
            return { undoId, displayName: acc.displayName };
          }
          case 'undo_delete_account': {
            if (!st.lastDeletedTombstone) throw new Error('没有可撤销的删除操作。');
            const tomb = st.lastDeletedTombstone;
            const requestedId = args.undoId ? String(args.undoId) : null;
            if (requestedId && requestedId !== tomb.undoId) {
              throw new Error('撤销编号已过期或不匹配。');
            }
            st.accounts.push(tomb.account);
            if (tomb.binding) st.bindings[tomb.account.id] = tomb.binding;
            st.snapshots.push(...tomb.snapshots);
            if (tomb.works && tomb.works.length > 0) st.followerWorks[tomb.account.id] = tomb.works;
            st.lastDeletedTombstone = null;
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'undo_delete_account', revision: st.revision });
            return { restoredAccountId: tomb.account.id };
          }
          case 'parse_chinese_number':
            return parseCnNumber(String(args.raw || ''), args.fieldName ? String(args.fieldName) : '数值');
          case 'normalize_civil_date':
            return String(args.raw || '').trim() || todayStr();
          case 'record_account_snapshot': {
            const input = (args.input || {}) as Record<string, unknown>;
            const accountId = String(input.accountId || '');
            const date = String(input.date || todayStr());
            const followers =
              input.followersRaw != null
                ? parseCnNumber(String(input.followersRaw), '粉丝数')
                : input.followers != null
                  ? Number(input.followers)
                  : 0;
            if (!Number.isFinite(followers) || followers < 0) throw new Error('粉丝数不能为负数');
            const views =
              input.views !== undefined && input.views !== null
                ? Number(input.views)
                : input.viewsRaw && String(input.viewsRaw).trim()
                  ? parseCnNumber(String(input.viewsRaw), '播放量')
                  : null;
            const likes =
              input.likes !== undefined && input.likes !== null
                ? Number(input.likes)
                : input.likesRaw && String(input.likesRaw).trim()
                  ? parseCnNumber(String(input.likesRaw), '获赞数')
                  : null;
            const works =
              input.works !== undefined && input.works !== null
                ? Number(input.works)
                : input.worksRaw && String(input.worksRaw).trim()
                  ? parseCnNumber(String(input.worksRaw), '作品数')
                  : null;
            const id = `snap-e2e-${st.idSeq++}`;
            const source = input.source ? String(input.source) : 'manual';
            const capturedAt = input.capturedAt ? String(input.capturedAt) : new Date().toISOString();
            const status = input.statusOverride ? String(input.statusOverride) : 'active';
            if (status === 'active') {
              st.snapshots = st.snapshots.filter(
                (s: { accountId: string; date: string; status: string }) =>
                  !(s.accountId === accountId && s.date === date && s.status === 'active'),
              );
            }
            const nowIso = new Date().toISOString();
            const snap = {
              id,
              accountId,
              date,
              followers,
              views,
              likes,
              works,
              source,
              capturedAt,
              status,
              submittedBy: source.startsWith('agent:') ? source : 'manual',
              submittedAt: nowIso,
              decidedAt: status === 'active' ? nowIso : '',
              previousValuesNote: String(input.note || ''),
            };
            st.snapshots.push(snap);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'record_account_snapshot', revision: st.revision });
            return { snapshot: snap, keptExisting: false, conflictPending: snap.status === 'pending' };
          }
          case 'delete_account_snapshot': {
            const id = String(args.id || '');
            const before = st.snapshots.length;
            st.snapshots = st.snapshots.filter((s: { id: string }) => s.id !== id);
            if (st.snapshots.length === before) return false;
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'delete_account_snapshot', revision: st.revision });
            return true;
          }
          case 'list_pending_snapshots': {
            const accountId = typeof args.accountId === 'string' ? args.accountId : null;
            return st.snapshots
              .filter((s: { status: string; accountId: string }) => s.status === 'pending' && (!accountId || s.accountId === accountId))
              .map((snap: { accountId: string; date: string; capturedAt: string }) => {
                const newer =
                  st.snapshots.find(
                    (a: { status: string; accountId: string; date: string; capturedAt: string }) =>
                      a.status === 'active' &&
                      a.accountId === snap.accountId &&
                      a.date === snap.date &&
                      a.capturedAt > snap.capturedAt,
                  ) || null;
                return { snapshot: snap, newerActiveConflict: newer };
              });
          }
          case 'approve_pending_snapshot': {
            const id = String(args.id || '');
            const force = Boolean(args.force);
            const target = st.snapshots.find((s: { id: string }) => s.id === id);
            if (!target) throw new Error('Pending snapshot not found');
            const nowIso = new Date().toISOString();
            target.decidedAt = nowIso;
            const newerActive = !force
              ? st.snapshots.find(
                  (a: { status: string; accountId: string; date: string; capturedAt: string }) =>
                    a.status === 'active' &&
                    a.accountId === target.accountId &&
                    a.date === target.date &&
                    a.capturedAt > target.capturedAt,
                ) || null
              : null;
            if (newerActive) {
              target.status = 'rejected';
              target.previousValuesNote = `没有采用：这一天已有更新的数据（${newerActive.followers}，${newerActive.source}）`;
              st.revision += 1;
              saveState(st);
              emit('workspace://state-updated', { reason: 'approve_pending_snapshot', revision: st.revision });
              return { ...target };
            }
            st.snapshots = st.snapshots.filter(
              (s: { id: string; accountId: string; date: string; status: string }) =>
                !(s.id !== id && s.accountId === target.accountId && s.date === target.date && s.status === 'active'),
            );
            target.status = 'active';
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'approve_pending_snapshot', revision: st.revision });
            return { ...target };
          }
          case 'reject_pending_snapshot': {
            const id = String(args.id || '');
            const reason = args.reason ? String(args.reason).trim() : '';
            const target = st.snapshots.find((s: { id: string }) => s.id === id);
            if (!target) throw new Error('Pending snapshot not found');
            target.status = 'rejected';
            target.decidedAt = new Date().toISOString();
            if (reason) {
              target.previousValuesNote = target.previousValuesNote
                ? `${target.previousValuesNote}; rejected: ${reason}`
                : `rejected: ${reason}`;
            }
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'reject_pending_snapshot', revision: st.revision });
            return { ...target };
          }
          case 'search_gateway_users':
            return [
              {
                id: '4028192',
                name: '积微测试创作者',
                handle: '@inchwise_e2e',
                avatarUrl: null,
                followers: 15800,
                profileUrl: 'https://space.bilibili.com/4028192',
              },
            ];
          case 'resolve_gateway_account':
            return [
              {
                id: String(args.input || '4028192'),
                name: '积微测试创作者',
                handle: '@inchwise_e2e',
                avatarUrl: null,
                followers: 15800,
                profileUrl: 'https://space.bilibili.com/4028192',
              },
            ];
          case 'refresh_account_data': {
            const acc = st.accounts.find((a: { id: string }) => a.id === String(args.accountId || ''));
            if (!acc) throw new Error('Account not found');
            const res = performAccountRefresh(st, acc);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'refresh_account_data', revision: st.revision });
            return res;
          }
          case 'refresh_all_accounts': {
            const boundAccounts = st.accounts.filter((a: { id: string; enabled: boolean }) => a.enabled && st.bindings[a.id]);
            const results = [];
            for (const acc of boundAccounts) {
              emit('gateway://refresh-progress', {
                accountId: acc.id,
                stage: 'profile',
                message: `正在拉取 ${acc.displayName} 粉丝…`,
                done: 1,
                total: 3,
              });
              await sleep(60);
              emit('gateway://refresh-progress', {
                accountId: acc.id,
                stage: 'works',
                message: `正在更新 ${acc.displayName} 作品…`,
                done: 2,
                total: 3,
              });
              await sleep(60);
              const res = performAccountRefresh(st, acc);
              emit('gateway://refresh-progress', {
                accountId: acc.id,
                stage: 'done',
                message: `${acc.displayName} 刷新完成`,
                done: 3,
                total: 3,
              });
              await sleep(60);
              results.push(res);
            }
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'refresh_all_accounts', revision: st.revision });
            return { updatedCount: results.length, results, errors: {} };
          }

          // ── M3 Review Workbench ──────────────────────────────────────────
          case 'save_work_review': {
            const input = (args.input || {}) as {
              workId: string;
              localVideoPath?: string | null;
              shortcomings?: string;
              improvements?: string;
            };
            const cleanPath = input.localVideoPath && input.localVideoPath.trim() ? input.localVideoPath.trim() : null;
            const shortcomings = input.shortcomings ?? '';
            const improvements = input.improvements ?? '';
            const isEmpty = !cleanPath && !shortcomings.trim() && !improvements.trim();
            const colonIdx = input.workId.indexOf(':');
            const legacyRawId = colonIdx >= 0 ? input.workId.slice(colonIdx + 1) : '';
            if (isEmpty) {
              let changed = false;
              if (st.workReviews[input.workId]) {
                delete st.workReviews[input.workId];
                changed = true;
              }
              if (legacyRawId && st.workReviews[legacyRawId]) {
                delete st.workReviews[legacyRawId];
                changed = true;
              }
              if (changed) {
                st.revision += 1;
                saveState(st);
                emit('workspace://state-updated', { reason: 'save_work_review', revision: st.revision });
              }
              return null;
            }
            const hasShort = Boolean(shortcomings.trim());
            const hasImp = Boolean(improvements.trim());
            const note: WorkReviewNoteDto = {
              localVideoPath: cleanPath,
              shortcomings,
              improvements,
              updatedAt: new Date().toISOString(),
              checklist: {
                step1Compare: 'done',
                step2Watch: cleanPath ? 'done' : 'todo',
                step3Notes: hasShort && hasImp ? 'done' : hasShort || hasImp ? 'partial' : 'todo',
              },
            };
            st.workReviews[input.workId] = note;
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'save_work_review', revision: st.revision });
            return note;
          }
          case 'load_work_comments': {
            const key = `${String(args.accountId)}::${String(args.workId)}`;
            const file = (st.workComments[key] as WorkCommentFile | undefined) ?? null;
            return { file, insights: file ? buildLocalInsights(file) : null };
          }
          case 'save_work_comments': {
            const file = args.file as WorkCommentFile;
            const key = `${file.accountId}::${file.workId}`;
            st.workComments[key] = file;
            saveState(st);
            return { file, insights: buildLocalInsights(file) };
          }
          case 'get_work_growth_history': {
            const accountId = String(args.accountId ?? '');
            const workId = args.workId ? String(args.workId) : null;
            const byWork = (st.workGrowthHistory[accountId] as Record<string, WorkGrowthSampleDto[]> | undefined) ?? {};
            if (workId) return byWork[workId] ? { [workId]: byWork[workId] } : {};
            return byWork;
          }
          case 'analyze_work_comments_local': {
            const key = `${String(args.accountId)}::${String(args.workId)}`;
            const file = st.workComments[key] as WorkCommentFile | undefined;
            return file ? buildLocalInsights(file) : null;
          }
          case 'get_brand_comment_insights': {
            const brandFilter = typeof args.brand === 'string' && args.brand.trim() ? args.brand.trim() : null;
            const allowedAccountIds = new Set(
              (st.accounts as Array<{ id: string; brand: string }>)
                .filter((a) => !brandFilter || a.brand.trim() === brandFilter)
                .map((a) => a.id),
            );
            const mergedComments: WorkCommentFile['comments'] = [];
            let matchingWorks = 0;
            for (const file of Object.values(st.workComments as Record<string, WorkCommentFile>)) {
              if (!allowedAccountIds.has(file.accountId)) continue;
              if (!file.comments?.length) continue;
              matchingWorks += 1;
              mergedComments.push(...file.comments);
            }
            if (matchingWorks === 0 || mergedComments.length === 0) return null;
            return {
              insights: buildLocalInsights({
                platform: '',
                accountId: '',
                workId: '',
                fetchedAt: new Date().toISOString(),
                comments: mergedComments,
              }),
              works: matchingWorks,
            };
          }
          case 'summarize_work_comments_ai': {
            if (!st.aiKey) throw new Error('请先在设置中配置 AI API 密钥。');
            const key = `${String(args.accountId ?? '')}::${String(args.workId ?? '')}`;
            const file = st.workComments[key] as WorkCommentFile | undefined;
            if (!file || !file.comments?.length) throw new Error('暂无已拉取的评论数据。');
            const res: AiCommentInsight = {
              praisePoints: ['结构清晰', '对比案例直观'],
              painPoints: ['开头略慢', 'BGM 略盖人声'],
              topicIdeas: ['口播语速控制实操', '字幕字体排版模板'],
              nextImprovement: '前 3 秒直接抛出对比结果，并放大字幕字号',
              analyzedCommentCount: file.comments.length,
              generatedAt: new Date().toISOString(),
            };
            return res;
          }

          // ── M3 Publish Schedules ─────────────────────────────────────────
          case 'create_publish_schedule': {
            const input = (args.input || {}) as Record<string, unknown>;
            const title = String(input.title ?? '').trim();
            const brand = String(input.brand ?? '').trim();
            const platforms = Array.from(
              new Set(((input.platforms as string[]) ?? []).map((p) => normalizePlatform(p)).filter(Boolean)),
            );
            if (!title) throw new Error('排期标题不能为空。');
            if (!brand) throw new Error('排期品牌不能为空。');
            if (platforms.length === 0) throw new Error('至少选择一个发布平台。');
            const now = new Date().toISOString();
            const rawVariants =
              input.platformVariants && typeof input.platformVariants === 'object'
                ? Object.fromEntries(
                    Object.entries(input.platformVariants as Record<string, string>)
                      .map(([k, v]) => [normalizePlatform(k), String(v ?? '').trim()])
                      .filter(([k, v]) => k && v),
                  )
                : null;
            const rawClip =
              Array.isArray(input.benchmarkClipRange) && input.benchmarkClipRange.length === 2
                ? ([Number(input.benchmarkClipRange[0]), Number(input.benchmarkClipRange[1])] as [number, number])
                : null;
            const item: PublishScheduleDto = {
              id: `sched-e2e-${st.idSeq++}`,
              title,
              brand,
              platforms,
              scheduledDay: normalizeDay(String(input.scheduledDay ?? '')),
              status: normalizeScheduleStatus(input.status as string | null),
              notes: String(input.notes ?? ''),
              benchmarkVideoId: input.benchmarkVideoId ? String(input.benchmarkVideoId).trim() : null,
              linkedWorkId: input.linkedWorkId ? String(input.linkedWorkId).trim() : null,
              originType: input.originType ? String(input.originType).trim() : null,
              benchmarkClipRange: rawClip,
              hookArchetype: input.hookArchetype ? String(input.hookArchetype).trim() : null,
              platformVariants:
                rawVariants && Object.keys(rawVariants).length > 0 ? rawVariants : null,
              triageState: input.triageState ? String(input.triageState).trim() : null,
              createdAt: now,
              updatedAt: now,
            };
            st.publishSchedules.push(item);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'create_publish_schedule', revision: st.revision });
            return item;
          }
          case 'update_publish_schedule': {
            const input = (args.input || {}) as Record<string, unknown>;
            const item = (st.publishSchedules as PublishScheduleDto[]).find((s) => s.id === String(input.id ?? ''));
            if (!item) throw new Error(`排期不存在: ${String(input.id ?? '')}`);
            if (input.title != null) {
              const clean = String(input.title).trim();
              if (!clean) throw new Error('排期标题不能为空。');
              item.title = clean;
            }
            if (input.brand != null) {
              const clean = String(input.brand).trim();
              if (!clean) throw new Error('排期品牌不能为空。');
              item.brand = clean;
            }
            if (input.platforms != null) {
              const plats = Array.from(
                new Set((input.platforms as string[]).map((p) => normalizePlatform(p)).filter(Boolean)),
              );
              if (plats.length === 0) throw new Error('至少选择一个发布平台。');
              item.platforms = plats;
            }
            if (input.scheduledDay != null) item.scheduledDay = normalizeDay(String(input.scheduledDay));
            if (input.status != null) item.status = normalizeScheduleStatus(String(input.status));
            if (input.notes != null) item.notes = String(input.notes);
            if (input.benchmarkVideoId !== undefined) {
              item.benchmarkVideoId = input.benchmarkVideoId ? String(input.benchmarkVideoId).trim() : null;
            }
            if (input.linkedWorkId !== undefined) {
              item.linkedWorkId = input.linkedWorkId ? String(input.linkedWorkId).trim() : null;
            }
            if (input.originType !== undefined) {
              item.originType = input.originType ? String(input.originType).trim() : null;
            }
            if (input.benchmarkClipRange !== undefined) {
              item.benchmarkClipRange =
                Array.isArray(input.benchmarkClipRange) && input.benchmarkClipRange.length === 2
                  ? [Number(input.benchmarkClipRange[0]), Number(input.benchmarkClipRange[1])]
                  : null;
            }
            if (input.hookArchetype !== undefined) {
              item.hookArchetype = input.hookArchetype ? String(input.hookArchetype).trim() : null;
            }
            if (input.platformVariants !== undefined) {
              const rawVariants =
                input.platformVariants && typeof input.platformVariants === 'object'
                  ? Object.fromEntries(
                      Object.entries(input.platformVariants as Record<string, string>)
                        .map(([k, v]) => [normalizePlatform(k), String(v ?? '').trim()])
                        .filter(([k, v]) => k && v),
                    )
                  : null;
              item.platformVariants =
                rawVariants && Object.keys(rawVariants).length > 0 ? rawVariants : null;
            }
            if (input.triageState !== undefined) {
              item.triageState = input.triageState ? String(input.triageState).trim() : null;
            }
            item.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'update_publish_schedule', revision: st.revision });
            return item;
          }
          case 'prioritize_publish_schedule': {
            const input = (args.input || {}) as Record<string, unknown>;
            const targetDay = normalizeDay(String(input.targetDay ?? ''));
            const now = new Date().toISOString();
            const rollback: Array<{ id: string; scheduledDay: string; status: string; triageState: string | null }> = [];
            let createdId: string | null = null;
            let targetItem: PublishScheduleDto | undefined;
            if (typeof input.scheduleId === 'string' && input.scheduleId.trim()) {
              targetItem = (st.publishSchedules as PublishScheduleDto[]).find((s) => s.id === input.scheduleId);
              if (!targetItem) throw new Error('找不到这条待插队的排期记录。');
              rollback.push({
                id: targetItem.id,
                scheduledDay: targetItem.scheduledDay,
                status: targetItem.status,
                triageState: targetItem.triageState ?? null,
              });
              targetItem.scheduledDay = targetDay;
              targetItem.status = '已排期';
              targetItem.triageState = 'scheduled';
              targetItem.updatedAt = now;
            } else if (input.create && typeof input.create === 'object') {
              const c = input.create as Record<string, unknown>;
              createdId = `sched-e2e-${st.idSeq++}`;
              targetItem = {
                id: createdId,
                title: String(c.title ?? '').trim(),
                brand: String(c.brand ?? '').trim(),
                platforms: Array.from(new Set(((c.platforms as string[]) ?? []).map((p) => normalizePlatform(p)).filter(Boolean))),
                scheduledDay: targetDay,
                status: '已排期',
                notes: String(c.notes ?? '').trim(),
                benchmarkVideoId: c.benchmarkVideoId ? String(c.benchmarkVideoId).trim() : null,
                linkedWorkId: null,
                originType: c.originType ? String(c.originType).trim() : null,
                benchmarkClipRange: Array.isArray(c.benchmarkClipRange) ? [Number(c.benchmarkClipRange[0]), Number(c.benchmarkClipRange[1])] : null,
                hookArchetype: c.hookArchetype ? String(c.hookArchetype).trim() : null,
                platformVariants: (c.platformVariants as Record<string, string> | null) ?? null,
                triageState: 'scheduled',
                createdAt: now,
                updatedAt: now,
              };
              (st.publishSchedules as PublishScheduleDto[]).push(targetItem);
            } else {
              throw new Error('请指定待插队排期或新建内容。');
            }
            const targetBrand = targetItem.brand.trim();
            const toShift = (st.publishSchedules as PublishScheduleDto[]).filter(
              (s) =>
                s.id !== targetItem!.id &&
                s.brand.trim() === targetBrand &&
                s.status === '已排期' &&
                s.triageState !== 'inbox' &&
                s.triageState !== 'evergreen' &&
                s.scheduledDay >= targetDay,
            );
            for (const s of toShift) {
              rollback.push({
                id: s.id,
                scheduledDay: s.scheduledDay,
                status: s.status,
                triageState: s.triageState ?? null,
              });
              const dt = new Date(`${s.scheduledDay}T00:00:00Z`);
              dt.setUTCDate(dt.getUTCDate() + 1);
              s.scheduledDay = dt.toISOString().slice(0, 10);
              s.updatedAt = now;
            }
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'prioritize_publish_schedule', revision: st.revision });
            return { prioritized: targetItem, createdId, shiftedCount: toShift.length, rollback };
          }
          case 'restore_publish_schedules_batch': {
            const input = (args.input || {}) as {
              deleteId?: string | null;
              restore?: Array<{ id: string; scheduledDay: string; status: string; triageState?: string | null }>;
            };
            const now = new Date().toISOString();
            if (input.deleteId?.trim()) {
              st.publishSchedules = (st.publishSchedules as PublishScheduleDto[]).filter((s) => s.id !== input.deleteId?.trim());
            }
            const restored: PublishScheduleDto[] = [];
            for (const rb of input.restore ?? []) {
              const item = (st.publishSchedules as PublishScheduleDto[]).find((s) => s.id === rb.id);
              if (!item) continue;
              item.scheduledDay = rb.scheduledDay;
              item.status = rb.status;
              item.triageState = rb.triageState ?? null;
              item.updatedAt = now;
              restored.push(item);
            }
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'restore_publish_schedules_batch', revision: st.revision });
            return restored;
          }
          case 'delete_publish_schedule': {
            const id = String(args.id ?? '');
            const before = st.publishSchedules.length;
            st.publishSchedules = (st.publishSchedules as PublishScheduleDto[]).filter((s) => s.id !== id);
            if (st.publishSchedules.length === before) return false;
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'delete_publish_schedule', revision: st.revision });
            return true;
          }
          case 'reconcile_publish_schedules':
            return buildReconciledSchedules(st);

          // ── M3 Benchmarks ────────────────────────────────────────────────
          case 'add_benchmark_account': {
            const input = (args.input || {}) as Record<string, unknown>;
            const platform = normalizePlatform(String(input.platform ?? ''));
            const binding = String(input.binding ?? '').trim();
            const name = String(input.name ?? '').trim();
            if (!platform || !binding || !name) throw new Error('平台、博主标识和名称不能为空。');
            if (
              (st.benchmarkAccounts as BenchmarkAccountDto[]).some(
                (b) => normalizePlatform(b.platform) === platform && b.binding === binding,
              )
            ) {
              throw new Error('该对标博主已在列表中。');
            }
            const item: BenchmarkAccountDto = {
              id: `bacc-e2e-${st.idSeq++}`,
              platform,
              binding,
              name,
              url: input.url ? String(input.url).trim() : null,
              addedAt: new Date().toISOString(),
            };
            st.benchmarkAccounts.push(item);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'add_benchmark_account', revision: st.revision });
            return item;
          }
          case 'remove_benchmark_account': {
            const id = String(args.id ?? '');
            const target = (st.benchmarkAccounts as BenchmarkAccountDto[]).find((b) => b.id === id);
            if (!target) return false;
            const prevQueue: DeletedBenchmarkAccountTombstone[] = Array.isArray(st.deletedBenchmarkAccounts)
              ? st.deletedBenchmarkAccounts
              : [];
            st.deletedBenchmarkAccounts = [
              ...prevQueue.filter((item) => item.account.id !== id),
              {
                stateId: 'e2e-mock-state-id',
                account: JSON.parse(JSON.stringify(target)),
                snapshots: st.benchmarkSnapshots[id] ? JSON.parse(JSON.stringify(st.benchmarkSnapshots[id])) : undefined,
                works: st.benchmarkWorks[id] ? JSON.parse(JSON.stringify(st.benchmarkWorks[id])) : undefined,
              },
            ].slice(-10);
            st.benchmarkAccounts = (st.benchmarkAccounts as BenchmarkAccountDto[]).filter((b) => b.id !== id);
            delete st.benchmarkSnapshots[id];
            delete st.benchmarkWorks[id];
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'remove_benchmark_account', revision: st.revision });
            return true;
          }
          case 'undo_remove_benchmark_account': {
            const queue: DeletedBenchmarkAccountTombstone[] = Array.isArray(st.deletedBenchmarkAccounts)
              ? st.deletedBenchmarkAccounts
              : [];
            if (queue.length === 0) {
              throw new Error('没有可撤销的对标博主移除操作。');
            }
            const requested = args.accountId ? String(args.accountId) : null;
            const tomb = requested
              ? [...queue].reverse().find((item) => item.account.id === requested)
              : queue[queue.length - 1];
            if (!tomb) {
              throw new Error('撤销目标已过期或不匹配。');
            }
            if (tomb.stateId !== 'e2e-mock-state-id') {
              throw new Error('工作区已切换或恢复备份，无法撤销先前的对标博主移除。');
            }
            if (!(st.benchmarkAccounts as BenchmarkAccountDto[]).some((b) => b.id === tomb.account.id)) {
              st.benchmarkAccounts.push(tomb.account);
            }
            if (tomb.snapshots) st.benchmarkSnapshots[tomb.account.id] = tomb.snapshots;
            if (tomb.works) st.benchmarkWorks[tomb.account.id] = tomb.works;
            st.deletedBenchmarkAccounts = queue.filter((item) => item.account.id !== tomb.account.id);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'undo_remove_benchmark_account', revision: st.revision });
            return true;
          }
          case 'parse_benchmark_video_link':
            return parseMockBenchmarkVideoLink(String(args.input ?? ''));
          case 'add_benchmark_video': {
            const input = (args.input || {}) as Record<string, unknown>;
            const platform = normalizePlatform(String(input.platform ?? ''));
            const sourceUrl = String(input.sourceUrl ?? '').trim();
            const canonicalId = input.canonicalId ? String(input.canonicalId).trim() : null;
            if (!platform || !sourceUrl) throw new Error('平台和视频链接不能为空。');
            const existing = (st.benchmarkVideos as BenchmarkVideoDto[]).find(
              (v) =>
                v.sourceUrl === sourceUrl ||
                (canonicalId !== null && normalizePlatform(v.platform) === platform && v.canonicalId === canonicalId),
            );
            if (existing) {
              if ((!existing.title || existing.title === '未命名对标视频') && input.title) {
                existing.title = String(input.title).trim();
              }
              existing.updatedAt = new Date().toISOString();
              st.revision += 1;
              saveState(st);
              emit('workspace://state-updated', { reason: 'add_benchmark_video', revision: st.revision });
              return existing;
            }
            const now = new Date().toISOString();
            const item: BenchmarkVideoDto = {
              id: `bvid-e2e-${st.idSeq++}`,
              platform,
              sourceUrl,
              canonicalId,
              author: input.author ? String(input.author).trim() : '',
              title: input.title ? String(input.title).trim() : '未命名对标视频',
              summaryText: input.summaryText ? String(input.summaryText).trim() : '',
              publishedAt: null,
              views: (input.views as number | null) ?? null,
              likes: (input.likes as number | null) ?? null,
              comments: (input.comments as number | null) ?? null,
              shares: (input.shares as number | null) ?? null,
              collects: (input.collects as number | null) ?? null,
              durationSeconds: null,
              localVideoFilename: null,
              coverFilename: null,
              playbackUrl: null,
              coverUrl: null,
              fileSizeBytes: null,
              downloadState: 'pending',
              downloadError: null,
              notes: '',
              transcript: '',
              aiBreakdown: '',
              sourceBenchmarkAccountId: input.sourceBenchmarkAccountId ? String(input.sourceBenchmarkAccountId) : null,
              addedAt: now,
              updatedAt: now,
            };
            st.benchmarkVideos.push(item);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'add_benchmark_video', revision: st.revision });
            return item;
          }
          case 'update_benchmark_video': {
            const input = (args.input || {}) as Record<string, unknown>;
            const item = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === String(input.id ?? ''));
            if (!item) throw new Error(`对标视频不存在: ${String(input.id ?? '')}`);
            if (input.title != null) item.title = String(input.title);
            if (input.author != null) item.author = String(input.author);
            if (input.summaryText != null) item.summaryText = String(input.summaryText);
            if (input.notes != null) item.notes = String(input.notes);
            if (input.transcript != null) item.transcript = String(input.transcript);
            if (input.aiBreakdown != null) item.aiBreakdown = String(input.aiBreakdown);
            item.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'update_benchmark_video', revision: st.revision });
            return item;
          }
          case 'attach_local_benchmark_video': {
            const videoId = String(args.videoId ?? '');
            const sourcePath = String(args.sourcePath ?? '').trim();
            const item = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (!item) throw new Error(`对标视频不存在: ${videoId}`);
            if (!sourcePath) throw new Error('请选择或输入本地视频路径。');
            const filename = `${videoId}.webm`;
            item.localVideoFilename = filename;
            item.downloadState = 'ready';
            item.downloadError = null;
            item.fileSizeBytes = item.fileSizeBytes ?? 1083;
            item.durationSeconds = item.durationSeconds ?? 15;
            item.playbackUrl = toE2eMediaUrl(`benchmarks/videos/${filename}`);
            item.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'attach_local_benchmark_video', revision: st.revision });
            return item;
          }
          case 'remove_benchmark_video_local_file': {
            const videoId = String(args.videoId ?? '');
            const item = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (!item) throw new Error(`对标视频不存在: ${videoId}`);
            item.localVideoFilename = null;
            item.playbackUrl = null;
            item.fileSizeBytes = null;
            item.downloadState = 'pending';
            item.downloadError = null;
            item.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'remove_benchmark_video_local_file', revision: st.revision });
            return item;
          }
          case 'delete_benchmark_video': {
            const videoId = String(args.videoId ?? '');
            const target = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (!target) return false;
            const prevQueue: DeletedBenchmarkVideoTombstone[] = Array.isArray(st.deletedBenchmarkVideos)
              ? st.deletedBenchmarkVideos
              : [];
            st.deletedBenchmarkVideos =
              args.deleteLocalFiles === false
                ? [
                    ...prevQueue.filter((item) => item.video.id !== videoId),
                    {
                      stateId: 'e2e-mock-state-id',
                      video: JSON.parse(JSON.stringify(target)),
                    },
                  ].slice(-10)
                : prevQueue.filter((item) => item.video.id !== videoId);
            st.benchmarkVideos = (st.benchmarkVideos as BenchmarkVideoDto[]).filter((v) => v.id !== videoId);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'delete_benchmark_video', revision: st.revision });
            return true;
          }
          case 'undo_delete_benchmark_video': {
            const queue: DeletedBenchmarkVideoTombstone[] = Array.isArray(st.deletedBenchmarkVideos)
              ? st.deletedBenchmarkVideos
              : [];
            if (queue.length === 0) {
              throw new Error('没有可撤销的对标视频删除操作。');
            }
            const requested = args.videoId ? String(args.videoId) : null;
            const tomb = requested
              ? [...queue].reverse().find((item) => item.video.id === requested)
              : queue[queue.length - 1];
            if (!tomb) {
              throw new Error('撤销目标已过期或不匹配。');
            }
            if (tomb.stateId !== 'e2e-mock-state-id') {
              throw new Error('工作区已切换或恢复备份，无法撤销先前的对标视频删除。');
            }
            if (!(st.benchmarkVideos as BenchmarkVideoDto[]).some((v) => v.id === tomb.video.id)) {
              st.benchmarkVideos.push(tomb.video);
            }
            st.deletedBenchmarkVideos = queue.filter((item) => item.video.id !== tomb.video.id);
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'undo_delete_benchmark_video', revision: st.revision });
            return tomb.video;
          }
          case 'finalize_benchmark_video_delete': {
            const queue: DeletedBenchmarkVideoTombstone[] = Array.isArray(st.deletedBenchmarkVideos)
              ? st.deletedBenchmarkVideos
              : [];
            const requested = args.videoId ? String(args.videoId) : null;
            const target = requested
              ? [...queue].reverse().find((item) => item.video.id === requested)
              : queue[queue.length - 1];
            if (target) {
              st.deletedBenchmarkVideos = queue.filter((item) => item.video.id !== target.video.id);
              saveState(st);
              return true;
            }
            return false;
          }
          case 'download_benchmark_video': {
            const videoId = String(args.videoId ?? '');
            const found = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (!found) throw new Error(`对标视频不存在: ${videoId}`);
            if (st.benchmarkDownloadMode === 'fail') {
              found.downloadState = 'failed';
              found.downloadError = '下载失败：模拟网络异常';
              emit('media://download-progress', { videoId, fraction: null, stageText: '下载失败', state: 'failed', error: found.downloadError });
              saveState(st);
              throw new Error(found.downloadError);
            }
            if (st.benchmarkDownloadMode === 'pending') {
              found.downloadState = 'downloading';
              found.downloadError = null;
              saveState(st);
              emit('media://download-progress', { videoId, fraction: 0.35, stageText: '正在下载视频流…', state: 'downloading', error: null });
              return await new Promise((resolve, reject) => {
                activeDownloads.set(videoId, { resolve, reject });
              });
            }
            emit('media://download-progress', { videoId, fraction: 0.45, stageText: '正在下载视频…', state: 'downloading', error: null });
            await sleep(80);
            found.localVideoFilename = `${found.id}.webm`;
            found.playbackUrl = toE2eMediaUrl(`benchmarks/videos/${found.id}.webm`);
            found.fileSizeBytes = 1083;
            found.durationSeconds = 15;
            found.downloadState = 'ready';
            found.downloadError = null;
            if (!found.title || found.title === '未命名对标视频') {
              found.title = `${found.platform} 对标拆解样例 ${found.canonicalId ?? found.id}`;
            }
            if (!found.author) found.author = '对标创作者';
            found.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('media://download-progress', { videoId, fraction: 1, stageText: '下载完成', state: 'ready', error: null });
            emit('workspace://state-updated', { reason: 'download_benchmark_video', revision: st.revision });
            return found;
          }
          case 'cancel_benchmark_download': {
            const videoId = String(args.videoId ?? '');
            const pending = activeDownloads.get(videoId);
            if (!pending) return false;
            activeDownloads.delete(videoId);
            const found = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (found) {
              found.downloadState = found.localVideoFilename ? 'ready' : 'pending';
              found.downloadError = null;
              saveState(st);
            }
            emit('media://download-progress', { videoId, fraction: null, stageText: '已取消', state: found?.downloadState ?? 'pending', error: null });
            pending.reject(new Error('已取消'));
            return true;
          }
          case 'transcribe_benchmark_video': {
            const videoId = String(args.videoId ?? '');
            const item = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (!item) throw new Error(`对标视频不存在: ${videoId}`);
            if (!st.aiKey) throw new Error('请先在设置中配置 AI API 密钥。');
            if (st.benchmarkTranscribeMode === 'pending') {
              emit('media://transcribe-progress', { videoId, done: 1, total: 2 });
              return await new Promise((resolve, reject) => {
                activeTranscribes.set(videoId, { resolve, reject });
              });
            }
            const transcript = '[00:00] 为什么大多数人拍短视频前 3 秒就划走了？\n[00:08] 今天用三个真实案例拆解高完播的秘密。';
            emit('media://transcribe-progress', { videoId, done: 1, total: 2 });
            emit('media://transcribe-progress', { videoId, done: 2, total: 2 });
            item.transcript = transcript;
            item.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'transcribe_benchmark_video', revision: st.revision });
            return transcript;
          }
          case 'cancel_benchmark_transcribe': {
            const videoId = String(args.videoId ?? '');
            const pending = activeTranscribes.get(videoId);
            if (!pending) return false;
            activeTranscribes.delete(videoId);
            pending.reject(new Error('已取消'));
            return true;
          }
          case 'analyze_benchmark_structure': {
            const videoId = String(args.videoId ?? '');
            const item = (st.benchmarkVideos as BenchmarkVideoDto[]).find((v) => v.id === videoId);
            if (!item) throw new Error(`对标视频不存在: ${videoId}`);
            if (!st.aiKey) throw new Error('请先在设置中配置 AI API 密钥。');
            const breakdown = [
              '1. 前 3 秒钩子与留人机制：用反常识提问切入痛点，在前 3 秒给出收益承诺。',
              '2. 内容结构与节奏脉络：问题引入（00:00-00:05）→ 案例拆解（00:05-00:12）→ 方法复盘。',
              '3. 情绪转折与表达亮点：对比句式制造落差，配合实拍特写放大直观感。',
              '4. 互动引导与转化设计：结尾抛出二选一问题引导评论区讨论。',
              '5. 可迁移借鉴清单：\n- 开头直切具体场景\n- 每 5 秒补一次视觉变化\n- 结尾留具体行动指令',
            ].join('\n\n');
            item.aiBreakdown = breakdown;
            item.updatedAt = new Date().toISOString();
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'analyze_benchmark_structure', revision: st.revision });
            return breakdown;
          }
          case 'refresh_benchmarks': {
            const idsArg = Array.isArray(args.benchmarkIds) ? (args.benchmarkIds as string[]) : null;
            const targets = idsArg
              ? (st.benchmarkAccounts as BenchmarkAccountDto[]).filter((b) => idsArg.includes(b.id))
              : [...(st.benchmarkAccounts as BenchmarkAccountDto[])];
            const today = todayStr();
            const weekAgo = addDaysToDay(today, -7);
            const nowIso = new Date().toISOString();
            targets.forEach((acc, idx) => {
              emit('gateway://refresh-progress', {
                accountId: acc.id,
                stage: 'benchmark',
                message: `正在同步对标博主 ${acc.name}…`,
                done: idx + 1,
                total: targets.length,
              });
              const snaps = (st.benchmarkSnapshots[acc.id] as BenchmarkSnapshotDto[] | undefined) ?? [];
              const latest = snaps.length > 0 ? snaps[snaps.length - 1].followers + 860 : 48200;
              const nextSnaps = [...snaps.filter((s) => s.day !== today)];
              if (!nextSnaps.some((s) => s.day <= weekAgo)) {
                nextSnaps.unshift({ day: weekAgo, followers: Math.max(0, latest - 3200), at: `${weekAgo}T09:00:00Z` });
              }
              nextSnaps.push({ day: today, followers: latest, at: nowIso });
              nextSnaps.sort((a, b) => a.day.localeCompare(b.day));
              st.benchmarkSnapshots[acc.id] = nextSnaps;
              if (!st.benchmarkWorks[acc.id] || st.benchmarkWorks[acc.id].works.length === 0) {
                st.benchmarkWorks[acc.id] = {
                  fetchedAt: nowIso,
                  works: [1, 2, 3].map((n) => ({
                    id: `${acc.id}-w-${n}`,
                    title: `${acc.name} 高互动代表作 #${n}`,
                    url: `https://www.bilibili.com/video/BV1${acc.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}${n}`,
                    publishedAt: `${addDaysToDay(today, -n * 2)}T10:00:00Z`,
                    fetchedAt: nowIso,
                    views: 42000 + n * 15000,
                    likes: 1800 + n * 420,
                    comments: 140 + n * 35,
                    shares: 88 + n * 20,
                    collects: 360 + n * 90,
                    previousValues: null,
                    pageIndex: 0,
                    coverUrl: null,
                  })),
                };
              }
            });
            st.revision += 1;
            saveState(st);
            emit('workspace://state-updated', { reason: 'refresh_benchmarks', revision: st.revision });
            return { updatedCount: targets.length, errors: {} };
          }
          case 'get_media_playback_url':
            return toE2eMediaUrl(String(args.relativePath ?? ''));
          case 'ensure_cached_image': {
            const folder = String(args.folder ?? 'covers/works');
            const key = String(args.key ?? 'item').trim();
            const relativePath = `${folder}/${key}.jpg`;
            return { relativePath, playbackUrl: toE2eMediaUrl(relativePath) };
          }
          case 'set_tray_visible':
            st.trayVisible = Boolean(args.visible);
            if (!st.trayVisible) st.trayCardVisible = false;
            saveState(st);
            return st.trayVisible;
          case 'show_main_window':
            st.trayCardVisible = false;
            saveState(st);
            return null;
          case 'open_account_from_tray':
            st.trayCardVisible = false;
            saveState(st);
            emit('tray://navigate-account', {
              brand: args.brand ?? null,
              platform: args.platform ?? null,
              accountId: args.accountId ?? null,
            });
            return null;
          case 'hide_tray_card':
            st.trayCardVisible = false;
            saveState(st);
            return null;
          case 'scan_agent_inbox':
            return { importedCount: 0, rejectedFiles: [], processedFiles: [] };
          case 'search_workspace_corpus':
            return [];
          case 'save_csv_mapping':
            return args.input;
          case 'preview_csv_import':
            return { headers: [], validRows: [], invalidRows: [], willInsertCount: 0, willOverwriteCount: 0 };
          case 'commit_csv_import':
            return { importedCount: 0 };
          default:
            return null;
        }
      },
      async listen(event: string, handler: (payload: unknown) => void) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(handler);
        return () => {
          set?.delete(handler);
        };
      },
    };

    const MOCK_RAW_TOKEN = 'mock_secret_widget_token_abcdef1234567890';
    const MOCK_MASKED_TOKEN = 'mock...7890';
    const sidecarStatusSnapshot = (st: ReturnType<typeof loadOrCreateState>) => ({
      running: Boolean(st.sidecar.running),
      port: Number(st.sidecar.port || 8787),
      baseUrl: `http://127.0.0.1:${Number(st.sidecar.port || 8787)}`,
      maskedToken: MOCK_MASKED_TOKEN,
      tokenConfigured: true,
      sidecarReady: true,
      nodeReady: Boolean(st.sidecar.nodeReady),
      nodeVersion: st.sidecar.nodeVersion ?? null,
      browserReady: Boolean(st.sidecar.browserReady),
      browserName: st.sidecar.browserName ?? null,
      configPath: 'sidecar/config.json',
      lastMessage: st.sidecar.lastMessage ?? null,
    });

    const sidecarDriver = {
      async doctor(input: { brand: string }) {
        appendLog('sidecar_doctor', input);
        const st = loadOrCreateState();
        const brand = (input.brand || '').trim() || '默认品牌';
        const lines = [`[${brand}:9335]`, ...(st.sidecar.doctorLines as string[])];
        const summary = lines.join('\n');
        st.sidecar.lastMessage = summary;
        saveState(st);
        return { ok: true, brand, summary, lines, exitCode: 0, rawOutput: summary };
      },
      async login(input: { brand: string; targetBrand?: string | null; only?: string[] | null }) {
        appendLog('sidecar_login', input);
        const st = loadOrCreateState();
        const brand = (input.brand || '').trim() || '默认品牌';
        const slugToCn: Record<string, string> = {
          bilibili: 'B站',
          xhs: '小红书',
          douyin: '抖音',
          channels: '视频号',
          youtube: 'YouTube',
          x: 'X',
          instagram: 'Instagram',
          tiktok: 'TikTok',
        };
        let message: string;
        if (Array.isArray(input.only)) {
          const valid = Array.from(
            new Set(
              input.only
                .map((s) => String(s || '').trim().toLowerCase())
                .filter((s) => Boolean(slugToCn[s])),
            ),
          );
          if (valid.length === 0) {
            message = `品牌「${brand}」没有可打开的平台，未打开登录页`;
          } else {
            const names = valid.map((s) => slugToCn[s]).join('、');
            message = `已在品牌「${brand}」专用 Chrome 打开 ${names} 的登录页`;
          }
        } else {
          message = `已在品牌「${brand}」专用 Chrome 打开已添加平台的登录页`;
        }
        st.sidecar.lastMessage = message;
        saveState(st);
        return { ok: true, brand, message, exitCode: 0 };
      },
      async collect(input: { brand?: string | null }) {
        appendLog('sidecar_collect', input);
        const st = loadOrCreateState();
        const brandName = input.brand?.trim() || '';
        const target =
          (st.accounts as Array<{ id: string; brand: string; enabled: boolean }>).find(
            (a) => a.enabled && (!brandName || a.brand === brandName),
          ) ?? null;
        if (target) {
          performAccountRefresh(st, target);
          st.revision += 1;
        }
        const label = brandName ? `「${brandName}」` : '';
        const summary = `${label}采集完成：1 天的粉丝数已更新，「今天」和曲线已同步。`;
        st.sidecar.lastMessage = summary;
        saveState(st);
        emit('workspace://state-updated', { reason: 'sidecar_collect', revision: st.revision });
        return {
          ok: true,
          summary,
          updatedDays: 1,
          pendingDays: 0,
          keptDays: 0,
          problems: [],
          inboxImported: 0,
          revision: st.revision,
          rawOutput: '{}',
        };
      },
      async fetchComments(input: { brand: string }) {
        appendLog('sidecar_fetch_comments', input);
        const st = loadOrCreateState();
        const brand = (input.brand || '').trim() || '默认品牌';
        const summary = `「${brand}」拉到 2 条作品的 18 条评论（含楼中楼）。到「复盘」里点开作品就能看。`;
        st.sidecar.lastMessage = summary;
        saveState(st);
        return { ok: true, summary, files: 2, comments: 18, truncated: 0, errors: [], rawOutput: '{}' };
      },
      async widgetStatus() {
        const st = loadOrCreateState();
        return sidecarStatusSnapshot(st);
      },
      async widgetControl(input: { action: 'start' | 'stop' | 'copyInstallUrl' }) {
        appendLog('sidecar_widget_control', input);
        const st = loadOrCreateState();
        if (input.action === 'start') {
          st.sidecar.running = true;
          st.sidecar.lastMessage = `iPhone 只读小组件网关运行中：http://127.0.0.1:${st.sidecar.port}（端口 ${st.sidecar.port}）`;
          saveState(st);
          return {
            running: true,
            message: st.sidecar.lastMessage,
            installUrl: null,
            status: sidecarStatusSnapshot(st),
          };
        }
        if (input.action === 'stop') {
          st.sidecar.running = false;
          st.sidecar.lastMessage = '已停止 iPhone 小组件只读网关';
          saveState(st);
          return {
            running: false,
            message: st.sidecar.lastMessage,
            installUrl: null,
            status: sidecarStatusSnapshot(st),
          };
        }
        const installUrl = `http://127.0.0.1:${st.sidecar.port}/widget?t=${MOCK_RAW_TOKEN}`;
        st.sidecar.lastMessage = `已生成 iPhone Scriptable 小组件安装地址（端口 ${st.sidecar.port}，只读口令 ${MOCK_MASKED_TOKEN}）`;
        saveState(st);
        return {
          running: Boolean(st.sidecar.running),
          message: st.sidecar.lastMessage,
          installUrl,
          status: sidecarStatusSnapshot(st),
        };
      },
    };

    (window as unknown as Record<string, unknown>).__INCHWISE_MOCK_BRIDGE__ = bridge;
    (window as unknown as Record<string, unknown>).__INCHWISE_MOCK_SIDECAR__ = sidecarDriver;
  }, seed);
}

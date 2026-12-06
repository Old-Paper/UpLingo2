import { InMemoryDesktopBridge } from '../api/mockBridge';
import type {
  BenchmarkAccountDto,
  BenchmarkVideoDto,
  FollowerWorkDto,
  WorkCommentFile,
  WorkGrowthSampleDto,
} from '../api/types';
import { addDaysToCivilDay, getLocalTodayDay } from './followerTrends';

/**
 * Build an isolated in-memory desktop bridge seeded with realistic creator studio data.
 * Designed for Demo Mode: all reads/writes remain strictly inside this ephemeral bridge
 * and never touch `state.json` or Tauri IPC.
 */
export async function createDemoShowcaseBridge(
  todayOverride?: string,
): Promise<InMemoryDesktopBridge> {
  const today = todayOverride ?? getLocalTodayDay();
  const bridge = new InMemoryDesktopBridge();

  // Configure demo-only credentials so interactive flows work smoothly in preview
  await bridge.invoke('save_credentials', {
    input: {
      monidApiKey: { action: 'set', value: 'demo_monid_preview_key_0000' },
      aiApiKey: { action: 'set', value: 'demo_ai_preview_key_0000' },
      dataSource: 'monid',
    },
  });

  // ── 1. Brands & Accounts (2 brands, 5 platforms) ─────────────────
  const modianBili = (await bridge.invoke('create_account', {
    input: {
      brand: '墨点实验室',
      platform: 'B站',
      displayName: '墨点实验室',
      notes: '长视频深度拆解主阵地',
    },
  })) as { id: string };
  await bridge.invoke('bind_account', {
    input: { id: modianBili.id, platform: 'B站', remoteId: 'demo-bili-101' },
  });

  const modianXhs = (await bridge.invoke('create_account', {
    input: {
      brand: '墨点实验室',
      platform: '小红书',
      displayName: '墨点实验室',
      notes: '干货图文 + 60 秒浓缩切片',
    },
  })) as { id: string };
  await bridge.invoke('bind_account', {
    input: { id: modianXhs.id, platform: '小红书', remoteId: 'demo-xhs-102' },
  });

  const modianWechat = (await bridge.invoke('create_account', {
    input: {
      brand: '墨点实验室',
      platform: '视频号',
      displayName: '墨点实验室',
      notes: '私域转发与直播沉淀',
    },
  })) as { id: string };

  const pixelDouyin = (await bridge.invoke('create_account', {
    input: {
      brand: '像素手记',
      platform: '抖音',
      displayName: '像素手记',
      notes: '效率工具快节奏实测',
    },
  })) as { id: string };
  await bridge.invoke('bind_account', {
    input: { id: pixelDouyin.id, platform: '抖音', remoteId: 'demo-dy-201' },
  });

  const pixelYt = (await bridge.invoke('create_account', {
    input: {
      brand: '像素手记',
      platform: 'YouTube',
      displayName: 'Pixel Notes Studio',
      notes: '中英双语长视频归档',
    },
  })) as { id: string };
  await bridge.invoke('bind_account', {
    input: { id: pixelYt.id, platform: 'YouTube', remoteId: 'demo-yt-202' },
  });

  // ── 2. 30-day Follower Curves ────────────────────────────────────
  const recordSeries = async (
    accountId: string,
    startFollowers: number,
    dailySteps: number[],
    skipToday = false,
  ) => {
    let val = startFollowers;
    const totalDays = dailySteps.length;
    for (let i = 0; i < totalDays; i += 1) {
      const offset = -(totalDays - 1 - i);
      if (skipToday && offset === 0) continue;
      val += dailySteps[i];
      const day = addDaysToCivilDay(today, offset);
      await bridge.invoke('record_account_snapshot', {
        input: {
          accountId,
          date: day,
          followers: val,
          source: 'demo:showcase',
        },
      });
    }
  };

  const makeSteps = (base: number, spikeDayA: number, spikeA: number, spikeDayB: number, spikeB: number) =>
    Array.from({ length: 30 }, (_, i) => {
      if (i === spikeDayA) return spikeA;
      if (i === spikeDayB) return spikeB;
      return base + ((i * 17) % Math.max(12, Math.round(base * 0.45)));
    });

  await recordSeries(modianBili.id, 38_400, makeSteps(110, 12, 860, 25, 1420));
  await recordSeries(modianXhs.id, 19_200, makeSteps(75, 13, 520, 26, 780));
  await recordSeries(modianWechat.id, 8_600, makeSteps(38, 15, 210, 24, 340));
  await recordSeries(pixelDouyin.id, 24_800, makeSteps(92, 10, 690, 27, 940));
  await recordSeries(pixelYt.id, 11_300, makeSteps(42, 18, 280, 28, 390));

  // ── 3. Reviewable Works (including >=6 on B站 + cross-platform siblings + <48h ramp-up) ──
  const isoDay = (offset: number, time = '18:30:00Z') =>
    `${addDaysToCivilDay(today, offset)}T${time}`;

  const biliWorks: FollowerWorkDto[] = [
    {
      id: 'demo-bili-w1',
      title: '桌面工作流重构：3 个动作让剪辑耗时减半',
      url: 'https://www.bilibili.com/video/BV1DemoFlow01',
      publishedAt: isoDay(-4),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: 128_600,
      likes: 7_840,
      comments: 612,
      shares: 1_920,
      collects: 5_430,
      previousValues: { views: 112_000, likes: 6_900 },
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-bili-w2',
      title: '别再盲目追热点！独立创作者的选题复盘框架',
      url: 'https://www.bilibili.com/video/BV1DemoFlow02',
      publishedAt: isoDay(-9),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: 64_200,
      likes: 3_410,
      comments: 295,
      shares: 740,
      collects: 2_380,
      previousValues: { views: 61_500, likes: 3_290 },
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-bili-w3',
      title: '预算 2000 元极简桌面布光实测：主灯与轮廓光怎么配',
      url: 'https://www.bilibili.com/video/BV1DemoFlow03',
      publishedAt: isoDay(-14),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: 52_800,
      likes: 2_690,
      comments: 184,
      shares: 510,
      collects: 1_940,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-bili-w4',
      title: '为什么你的前 5 秒留不住人？拆解 10 条高完播开场',
      url: 'https://www.bilibili.com/video/BV1DemoFlow04',
      publishedAt: isoDay(-19),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: 83_400,
      likes: 4_760,
      comments: 420,
      shares: 1_160,
      collects: 3_620,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-bili-w5',
      title: '一周双更不崩溃：我的脚本模板与素材归档法',
      url: 'https://www.bilibili.com/video/BV1DemoFlow05',
      publishedAt: isoDay(-24),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: 41_900,
      likes: 2_120,
      comments: 162,
      shares: 390,
      collects: 1_450,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-bili-w6',
      title: '声音质感比画质更重要：麦克风摆位与降噪实战',
      url: 'https://www.bilibili.com/video/BV1DemoFlow06',
      publishedAt: isoDay(-28),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: 48_500,
      likes: 2_480,
      comments: 205,
      shares: 460,
      collects: 1_780,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-bili-w7',
      title: '刚发布的新片：2026 创作者工具箱精简清单',
      url: 'https://www.bilibili.com/video/BV1DemoFlow07',
      publishedAt: isoDay(0, '08:00:00Z'),
      fetchedAt: isoDay(0, '09:30:00Z'),
      views: 9_800,
      likes: 690,
      comments: 74,
      shares: 112,
      collects: 430,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
  ];
  bridge.seedFollowerWorks(modianBili.id, biliWorks);

  const xhsWorks: FollowerWorkDto[] = [
    {
      id: 'demo-xhs-w1',
      // Cross-platform sibling matching demo-bili-w1 within ±3 days on same brand (墨点实验室)
      title: '桌面工作流重构：3 个动作让剪辑耗时减半',
      url: 'https://www.xiaohongshu.com/explore/demo-xhs-w1',
      publishedAt: isoDay(-3),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: null,
      likes: 4_320,
      comments: 318,
      shares: 840,
      collects: 3_190,
      previousValues: { likes: 3_890 },
      pageIndex: 1,
      coverUrl: null,
    },
    {
      id: 'demo-xhs-w2',
      title: '别再盲目追热点！独立创作者的选题复盘框架',
      url: 'https://www.xiaohongshu.com/explore/demo-xhs-w2',
      publishedAt: isoDay(-8),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: null,
      likes: 2_180,
      comments: 146,
      shares: 410,
      collects: 1_620,
      previousValues: null,
      pageIndex: 1,
      coverUrl: null,
    },
  ];
  bridge.seedFollowerWorks(modianXhs.id, xhsWorks);

  const douyinWorks: FollowerWorkDto[] = [
    {
      id: 'demo-dy-w1',
      title: '30 秒看懂本地自动化脚本：把重复剪辑交给电脑',
      url: 'https://www.douyin.com/video/740000000000001',
      publishedAt: isoDay(-5),
      fetchedAt: isoDay(0, '09:00:00Z'),
      views: null,
      likes: 5_180,
      comments: 388,
      shares: 1_240,
      collects: 2_890,
      previousValues: { likes: 4_810 },
      pageIndex: 1,
      coverUrl: null,
    },
  ];
  bridge.seedFollowerWorks(pixelDouyin.id, douyinWorks);

  // Seed growth history for the top work
  const growthSamples: WorkGrowthSampleDto[] = [
    { at: isoDay(-4, '20:00:00Z'), values: { views: 18_400, likes: 1_210, comments: 96 } },
    { at: isoDay(-3, '12:00:00Z'), values: { views: 54_200, likes: 3_420, comments: 280 } },
    { at: isoDay(-2, '12:00:00Z'), values: { views: 89_600, likes: 5_560, comments: 445 } },
    { at: isoDay(-1, '12:00:00Z'), values: { views: 112_000, likes: 6_900, comments: 542 } },
    { at: isoDay(0, '09:00:00Z'), values: { views: 128_600, likes: 7_840, comments: 612 } },
  ];
  bridge.seedWorkGrowthHistory(modianBili.id, {
    'demo-bili-w1': growthSamples,
  });

  // Seed a sample review note
  await bridge.invoke('save_work_review', {
    input: {
      platform: 'B站',
      workId: 'demo-bili-w1',
      shortcomings: '中段快捷键演示语速略快，新手观众需要暂停回看。',
      improvements: '片头直接放出对比前后的时间节省数据（45 分钟 → 18 分钟），前 15 秒留存提升明显，下期继续沿用实测对比开场。',
    },
  });

  // Seed sample comments for demo-bili-w1
  const commentFile: WorkCommentFile = {
    accountId: modianBili.id,
    workId: 'demo-bili-w1',
    platform: 'B站',
    fetchedAt: isoDay(0, '09:05:00Z'),
    total: 4,
    truncated: false,
    comments: [
      {
        id: 'demo-c1',
        author: '阿木剪辑中',
        text: '第 2 个素材自动命名规则太实用了！能不能出一期音频降噪的预设分享？',
        likes: 128,
        time: isoDay(-3, '14:20:00Z'),
        replies: [
          {
            id: 'demo-c1-r1',
            author: '墨点实验室',
            text: '已经排进下周选题清单啦，会附上完整参数表。',
            likes: 42,
            time: isoDay(-3, '15:10:00Z'),
            replies: [],
          },
        ],
      },
      {
        id: 'demo-c2',
        author: '夜航设计',
        text: '中段快捷键切得有点快，要是左下角能加个按键提示就完美了！',
        likes: 86,
        time: isoDay(-2, '21:15:00Z'),
        replies: [],
      },
      {
        id: 'demo-c3',
        author: '小周想学摄影',
        text: '跟着整理完工程目录，今天出片快了整整一小时，已三连收藏！',
        likes: 64,
        time: isoDay(-1, '10:30:00Z'),
        replies: [],
      },
    ],
  };
  await bridge.invoke('save_work_comments', { file: commentFile });

  // ── 4. Benchmarks (2 accounts + 2 videos with rich timestamped study data) ──
  const benchAccounts: BenchmarkAccountDto[] = [
    {
      id: 'demo-bench-acc-1',
      platform: 'B站',
      binding: 'bench-bili-01',
      name: '林深视觉研究所',
      url: 'https://space.bilibili.com/1000001',
      addedAt: isoDay(-20),
    },
    {
      id: 'demo-bench-acc-2',
      platform: '小红书',
      binding: 'bench-xhs-02',
      name: '慢镜头清单',
      url: 'https://www.xiaohongshu.com/user/profile/1000002',
      addedAt: isoDay(-15),
    },
  ];
  bridge.seedBenchmarkAccounts(benchAccounts);
  bridge.seedBenchmarkSnapshots('demo-bench-acc-1', [
    { day: addDaysToCivilDay(today, -14), followers: 312_000, at: null },
    { day: addDaysToCivilDay(today, -7), followers: 319_400, at: null },
    { day: today, followers: 328_600, at: null },
  ]);

  const benchVideos: BenchmarkVideoDto[] = [
    {
      id: 'demo-bench-v1',
      platform: 'B站',
      sourceUrl: 'https://www.bilibili.com/video/BV1BenchStudy01',
      canonicalId: 'BV1BenchStudy01',
      author: '林深视觉研究所',
      title: '爆款知识区开场公式：3 秒钩子与信息密度控制',
      summaryText: '拆解如何用「反常识结论 + 视觉对比」在 12 秒内锁定完播率。',
      publishedAt: isoDay(-10),
      views: 468_000,
      likes: 28_900,
      comments: 1_840,
      shares: 6_320,
      collects: 19_500,
      durationSeconds: 112,
      localVideoFilename: null,
      coverFilename: null,
      playbackUrl: null,
      coverUrl: null,
      fileSizeBytes: null,
      downloadState: 'pending',
      downloadError: null,
      notes: '[00:08] 开场直接用前后分屏展示成果，避免无效寒暄。\n[00:42] 用 3 个具体数字建立可信度。',
      transcript: [
        '[00:00] 为什么同样的选题，有人播放破百万，你的却停在 500？',
        '[00:12] 我们对比了 40 条知识区高完播视频，发现差距全在前 12 秒。',
        '[00:28] 第一步：别从背景故事讲起，把最反常识的结果直接放在第一句。',
        '[00:48] 第二步：每 15 秒给一次镜头或板书切换，防止观众听觉疲劳。',
        '[01:12] 第三步：案例要带真实数字和失败细节，观众才会产生信任感。',
        '[01:32] 最后别只说求点赞，抛出一个二选一问题让评论区自己聊起来。',
      ].join('\n'),
      aiBreakdown: [
        '1. 前 3 秒钩子与留人机制 [00:00-00:12]\n用结果悬殊的对比提问直接击中创作者焦虑，并给出 12 秒内揭晓答案的承诺。',
        '2. 内容结构与节奏脉络 [00:12-00:48]\n用 40 条样本做权威背书，紧接着提出「先给结论再拆动作」的清晰递进结构。',
        '3. 情绪转折与表达亮点 [00:48-01:28]\n穿插真实失败案例与视觉节奏切换提醒，把抽象方法落到可执行画面。',
        '4. 互动引导与转化设计 [01:28-01:52]\n用二选一议题替代口号式求三连，显著提高评论意愿。',
        '5. 可迁移借鉴清单（3 条具体可执行动作）\n- 开场第一句先给前后对比数字\n- 脚本中每 15 秒标注一次 B-roll 或板书切换点\n- 片尾固定设计一个低门槛二选一评论问题',
      ].join('\n\n'),
      sourceBenchmarkAccountId: 'demo-bench-acc-1',
      addedAt: isoDay(-6),
      updatedAt: isoDay(-2),
    },
    {
      id: 'demo-bench-v2',
      platform: '小红书',
      sourceUrl: 'https://www.xiaohongshu.com/explore/demo-bench-v2',
      canonicalId: 'demo-bench-v2',
      author: '慢镜头清单',
      title: '60 秒桌面收纳改造：低成本拍出杂志感特写',
      summaryText: '适合从排期灵感池直接拖入日历或一键排入当天。',
      publishedAt: isoDay(-4),
      views: null,
      likes: 16_400,
      comments: 920,
      shares: 3_150,
      collects: 12_800,
      durationSeconds: 64,
      localVideoFilename: null,
      coverFilename: null,
      playbackUrl: null,
      coverUrl: null,
      fileSizeBytes: null,
      downloadState: 'pending',
      downloadError: null,
      notes: '[00:05] 侧逆光拍材质纹理非常抓眼，可直接复用到桌面专栏。',
      transcript: '[00:00] 桌面总显得乱，其实不是东西多，而是缺少视觉分区。\n[00:18] 用一块哑光桌垫划出核心工作区，杂物全部退到背后。',
      aiBreakdown: '',
      sourceBenchmarkAccountId: 'demo-bench-acc-2',
      addedAt: isoDay(-3),
      updatedAt: isoDay(-1),
    },
  ];
  bridge.seedBenchmarkVideos(benchVideos);

  // ── 5. Publish Schedules (2-week publishing streak + Today schedule + Upcoming) ──
  await bridge.invoke('create_publish_schedule', {
    input: {
      title: '桌面工作流重构：3 个动作让剪辑耗时减半',
      brand: '墨点实验室',
      platforms: ['B站', '小红书'],
      scheduledDay: addDaysToCivilDay(today, -4),
      status: '已排期',
      notes: '已同步双平台并挂载复盘数据',
    },
  });
  await bridge.invoke('create_publish_schedule', {
    input: {
      title: '别再盲目追热点！独立创作者的选题复盘框架',
      brand: '墨点实验室',
      platforms: ['B站', '小红书'],
      scheduledDay: addDaysToCivilDay(today, -9),
      status: '已排期',
      notes: '上周主更',
    },
  });
  await bridge.invoke('create_publish_schedule', {
    input: {
      title: '音频降噪预设与麦克风摆位进阶实测',
      brand: '墨点实验室',
      platforms: ['B站', '视频号'],
      scheduledDay: today,
      status: '已排期',
      notes: '回应评论区高赞催更：左下角记得加快捷键提示。',
      benchmarkVideoId: 'demo-bench-v1',
    },
  });
  await bridge.invoke('create_publish_schedule', {
    input: {
      title: '独立创作者周更节奏表：如何用 AI 缩短脚本准备',
      brand: '像素手记',
      platforms: ['抖音', 'YouTube'],
      scheduledDay: addDaysToCivilDay(today, 2),
      status: '制作中',
      notes: '准备 3 组实测时间对比图。',
    },
  });

  return bridge;
}

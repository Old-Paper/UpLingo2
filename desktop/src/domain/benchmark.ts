import type {
  AccountDto,
  BenchmarkAccountDto,
  BenchmarkSnapshotDto,
  BenchmarkVideoDto,
  BenchmarkWorksCacheDto,
  FollowerWorkDto,
} from '../api';
import { NO_PUBLIC_VIEWS_PLATFORMS, normalizePlatformName } from '../components/sketchbook';
import { addDaysToCivilDay, getLocalTodayDay } from './followerTrends';
import { computeMedian } from './workReview';

export const BENCHMARK_VIDEO_LIMIT = 200;
export const BENCHMARK_ACCOUNT_LIMIT = 20;

export const BENCHMARK_VIDEO_PLATFORMS = [
  '抖音',
  'TikTok',
  'B站',
  '小红书',
  'YouTube',
  '视频号',
] as const;

export const BENCHMARK_ACCOUNT_PLATFORMS = [
  '抖音',
  'TikTok',
  'B站',
  '小红书',
  'YouTube',
] as const;

export const BENCHMARK_NOTE_STARTERS = [
  '前 3 秒钩子',
  '节奏转折',
  '视听亮点',
  '金句文案',
  '可复用结构',
] as const;

export interface BenchmarkTimestamp {
  token: string;
  clock: string;
  seconds: number;
  snippet: string;
  fullText?: string;
}

export function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimestampToken(seconds: number): string {
  return `[${formatClock(seconds)}]`;
}

export function extractBenchmarkTimestamps(text: string): BenchmarkTimestamp[] {
  if (!text) return [];
  const regex = /[\[【](\d{1,3}):(\d{2})(?::(\d{2}))?[\]】]/g;
  const seenSeconds = new Set<number>();
  const results: BenchmarkTimestamp[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const c = match[3] !== undefined ? Number(match[3]) : null;
    if (c !== null && (b >= 60 || c >= 60)) continue;
    if (c === null && b >= 60) continue;
    const seconds = c !== null ? a * 3600 + b * 60 + c : a * 60 + b;
    if (seenSeconds.has(seconds)) continue;
    seenSeconds.add(seconds);

    const afterRaw = text
      .slice(match.index + match[0].length)
      .split(/\r?\n/)[0]
      .replace(/^[\s:：-]+/, '')
      .trim();
    const chars = Array.from(afterRaw);
    const snippet =
      chars.length > 16 ? `${chars.slice(0, 16).join('')}…` : afterRaw;

    results.push({
      token: match[0],
      clock: formatClock(seconds),
      seconds,
      snippet,
      fullText: afterRaw || undefined,
    });
    if (results.length >= 8) break;
  }

  return results.sort((a, b) => a.seconds - b.seconds);
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return '';
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function fallbackBenchmarkTitle(video: BenchmarkVideoDto): string {
  const clean = video.title.trim();
  if (clean && clean !== '未命名对标视频') return clean;
  const plat = normalizePlatformName(video.platform);
  if (video.canonicalId) {
    return `${plat} 视频 · ${video.canonicalId}`;
  }
  return `${plat} 对标视频`;
}

export function inferBenchmarkPlatform(input: string): string | null {
  const lower = input.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('bilibili.com') || lower.includes('b23.tv')) return 'B站';
  if (lower.includes('douyin.com')) return '抖音';
  if (lower.includes('xiaohongshu.com') || lower.includes('xhslink.com')) return '小红书';
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'YouTube';
  if (lower.includes('tiktok.com')) return 'TikTok';
  if (lower.includes('channels.weixin.qq.com')) return '视频号';
  if (/^ms4[a-z0-9_-]+$/i.test(input.trim())) return '抖音';
  if (/^[0-9a-f]{24}$/i.test(input.trim())) return '小红书';
  if (/^uc[a-z0-9_-]{22}$/i.test(input.trim())) return 'YouTube';
  return null;
}

export interface DirectAccountParseResult {
  platform: string;
  binding: string;
  url: string | null;
}

export function parseDirectBenchmarkAccount(
  rawInput: string,
  selectedPlatform: string | null,
): DirectAccountParseResult | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const plat =
    selectedPlatform && selectedPlatform !== '自动识别平台'
      ? normalizePlatformName(selectedPlatform)
      : inferBenchmarkPlatform(trimmed);

  if (plat === 'B站') {
    const urlMatch = /space\.bilibili\.com\/(\d+)/i.exec(trimmed);
    const id = urlMatch?.[1] ?? (/^\d{4,}$/.test(trimmed) ? trimmed : null);
    if (id) {
      return { platform: 'B站', binding: id, url: `https://space.bilibili.com/${id}` };
    }
  }
  if (plat === '抖音') {
    const urlMatch = /douyin\.com\/user\/(MS4[A-Za-z0-9_-]+)/i.exec(trimmed);
    const id = urlMatch?.[1] ?? (/^MS4[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : null);
    if (id) {
      return { platform: '抖音', binding: id, url: `https://www.douyin.com/user/${id}` };
    }
  }
  if (plat === '小红书') {
    const urlMatch = /xiaohongshu\.com\/user\/profile\/([0-9a-f]{24})/i.exec(trimmed);
    const id = urlMatch?.[1] ?? (/^[0-9a-f]{24}$/i.test(trimmed) ? trimmed : null);
    if (id) {
      return {
        platform: '小红书',
        binding: id,
        url: `https://www.xiaohongshu.com/user/profile/${id}`,
      };
    }
  }
  if (plat === 'YouTube') {
    const urlMatch = /youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})/i.exec(trimmed);
    const id = urlMatch?.[1] ?? (/^UC[A-Za-z0-9_-]{22}$/.test(trimmed) ? trimmed : null);
    if (id) {
      return {
        platform: 'YouTube',
        binding: id,
        url: `https://www.youtube.com/channel/${id}`,
      };
    }
  }
  if (plat === 'TikTok') {
    if (/^MS4[A-Za-z0-9_-]+$/.test(trimmed)) {
      return { platform: 'TikTok', binding: trimmed, url: null };
    }
  }
  return null;
}

export function resolveBenchmarkWorkUrl(
  work: FollowerWorkDto,
  platform: string,
): string | null {
  if (work.url && /^https?:\/\//i.test(work.url)) {
    return work.url;
  }
  const norm = normalizePlatformName(platform);
  const id = work.id.trim();
  if (!id) return null;
  if (norm === 'B站' && /^BV[0-9A-Za-z]+$/i.test(id)) {
    return `https://www.bilibili.com/video/${id}`;
  }
  if (norm === '抖音' && /^\d+$/.test(id)) {
    return `https://www.douyin.com/video/${id}`;
  }
  if (norm === '小红书') {
    return `https://www.xiaohongshu.com/explore/${id}`;
  }
  if (norm === 'YouTube') {
    return `https://www.youtube.com/watch?v=${id}`;
  }
  if (norm === 'TikTok') {
    return `https://www.tiktok.com/video/${id}`;
  }
  return null;
}

export interface BenchmarkAccountSummary {
  latestFollowers: number | null;
  sevenDayDelta: number | null;
  fetchedAt: string | null;
  worksCount: number;
  metricLabel: '赞' | '播放';
  benchmarkMedian: number | null;
  ownMedian: number | null;
  comparisonCopy: string | null;
  sortedWorks: FollowerWorkDto[];
}

export function computeBenchmarkAccountSummary(
  account: BenchmarkAccountDto,
  snapshots: BenchmarkSnapshotDto[],
  worksCache: BenchmarkWorksCacheDto | undefined,
  ownAccounts: AccountDto[],
  ownWorksMap: Record<string, FollowerWorkDto[]>,
  todayDay: string = getLocalTodayDay(),
  nowMs: number = Date.now(),
): BenchmarkAccountSummary {
  const normPlat = normalizePlatformName(account.platform);
  const sortedSnaps = [...snapshots].sort((a, b) => a.day.localeCompare(b.day));
  const latestSnap = sortedSnaps[sortedSnaps.length - 1] ?? null;
  const latestFollowers = latestSnap ? latestSnap.followers : null;

  let sevenDayDelta: number | null = null;
  const weekAgo = addDaysToCivilDay(todayDay, -7);
  if (latestSnap && latestSnap.day > weekAgo) {
    const baselineCandidates = sortedSnaps.filter((s) => s.day <= weekAgo);
    const baseline = baselineCandidates[baselineCandidates.length - 1] ?? null;
    if (baseline) {
      sevenDayDelta = latestSnap.followers - baseline.followers;
    }
  }

  const useLikes = NO_PUBLIC_VIEWS_PLATFORMS.has(normPlat);
  const metricLabel: '赞' | '播放' = useLikes ? '赞' : '播放';
  const getMetric = (w: FollowerWorkDto) => (useLikes ? w.likes : w.views);

  const rawWorks = worksCache?.works ?? [];
  const sortedWorks = [...rawWorks].sort((a, b) => {
    const ma = getMetric(a) ?? -1;
    const mb = getMetric(b) ?? -1;
    if (ma !== mb) return mb - ma;
    return (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '');
  });

  const matureValues = (works: FollowerWorkDto[]): number[] => {
    const vals: number[] = [];
    for (const w of works) {
      const val = getMetric(w);
      if (val === null || val <= 0) continue;
      if (w.publishedAt) {
        const pubMs = Date.parse(w.publishedAt);
        if (Number.isFinite(pubMs) && nowMs - pubMs < 86_400_000) {
          continue;
        }
      }
      vals.push(val);
    }
    return vals;
  };

  const theirVals = matureValues(rawWorks);
  const benchmarkMedian = theirVals.length >= 3 ? computeMedian(theirVals) : null;

  const samePlatOwnWorks: FollowerWorkDto[] = [];
  for (const acc of ownAccounts) {
    if (normalizePlatformName(acc.platform) === normPlat) {
      samePlatOwnWorks.push(...(ownWorksMap[acc.id] ?? []));
    }
  }
  const ownVals = matureValues(samePlatOwnWorks);
  const ownMedian = ownVals.length >= 3 ? computeMedian(ownVals) : null;

  let comparisonCopy: string | null = null;
  if (benchmarkMedian !== null && ownMedian !== null && ownMedian > 0) {
    const ratio = benchmarkMedian / ownMedian;
    if (ratio >= 1.05) {
      comparisonCopy = `，是你的 ${ratio.toFixed(1)} 倍`;
    } else if (ratio <= 0.95) {
      comparisonCopy = `，你的是它的 ${(1 / ratio).toFixed(1)} 倍`;
    } else {
      comparisonCopy = '，和你差不多';
    }
  }

  return {
    latestFollowers,
    sevenDayDelta,
    fetchedAt: worksCache?.fetchedAt ?? null,
    worksCount: rawWorks.length,
    metricLabel,
    benchmarkMedian,
    ownMedian,
    comparisonCopy,
    sortedWorks,
  };
}

export function findMatchingBenchmarkVideo(
  videos: BenchmarkVideoDto[],
  work: FollowerWorkDto,
  platform: string,
): BenchmarkVideoDto | null {
  const normPlat = normalizePlatformName(platform);
  const resolvedUrl = resolveBenchmarkWorkUrl(work, normPlat);
  return (
    videos.find((v) => {
      if (resolvedUrl && v.sourceUrl === resolvedUrl) return true;
      if (
        v.canonicalId &&
        normalizePlatformName(v.platform) === normPlat &&
        v.canonicalId === work.id
      ) {
        return true;
      }
      return false;
    }) ?? null
  );
}

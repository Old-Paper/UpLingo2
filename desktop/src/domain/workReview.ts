import type {
  AccountDto,
  WorkGrowthSampleDto,
  WorkReviewChecklist,
  WorkReviewNoteDto,
  WorkspaceSnapshotDto,
} from '../api';
import {
  NO_PUBLIC_VIEWS_PLATFORMS,
  formatCompactNumber,
  normalizePlatformName,
} from '../components/sketchbook';
import {
  addDaysToCivilDay,
  comparePublishedWorksDesc,
  extractLocalDateKey,
  getLocalTodayDay,
  getSnapshotTrendIndex,
} from './followerTrends';

export type ReviewBasis = '播放' | '赞';
export type ReviewPerformanceFilter = 'all' | 'outperform' | 'underperform';

export const SHORTCOMINGS_STARTERS = [
  '开头慢',
  '节奏拖',
  '信息太满',
  '画面单调',
  '标题不准',
  '结尾仓促',
] as const;

export const IMPROVEMENTS_STARTERS = [
  '先给结论',
  '砍掉铺垫',
  '加对比画面',
  '只讲一件事',
  '标题带数字',
] as const;

export const COMMENT_SUPPORTED_PLATFORMS = new Set(['B站', '抖音', '小红书', 'YouTube']);

export interface SplitTitleResult {
  title: string;
  caption: string | null;
}

const CLOSING_PUNCTUATION = new Set(['！', '？', '!', '?', '。', '」', '』', '”', '）', ')']);
const OPENING_QUOTES = new Set(['「', '『', '“', '（', '(']);

function isHanChar(ch: string): boolean {
  return /[\u4e00-\u9fff]/.test(ch);
}

function isDigitChar(ch: string): boolean {
  return /[0-9]/.test(ch);
}

export function splitWorkTitle(rawTitle: string, platform: string): SplitTitleResult {
  const normPlatform = normalizePlatformName(platform);
  const clean = (rawTitle ?? '').trim();
  if (!clean) {
    return { title: '未命名作品', caption: null };
  }
  if (normPlatform !== '抖音') {
    return { title: clean, caption: null };
  }

  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let headlineSource = '';
  let headlineLineIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const withoutTags = lines[i].replace(/[#＃][^\s#＃]+/g, '').trim();
    if (withoutTags) {
      headlineSource = withoutTags;
      headlineLineIndex = i;
      break;
    }
  }
  if (!headlineSource || headlineLineIndex < 0) {
    return { title: clean, caption: null };
  }

  const chars = Array.from(headlineSource);
  let cutIndex: number | null = null;
  for (let i = 6; i < Math.min(chars.length - 1, 41); i++) {
    const ch = chars[i];
    if (ch === ' ' || ch === '\u3000' || ch === '\u00A0') {
      const prev = chars[i - 1] ?? '';
      let nextIdx = i + 1;
      while (
        nextIdx < chars.length &&
        (chars[nextIdx] === ' ' || chars[nextIdx] === '\u3000' || chars[nextIdx] === '\u00A0')
      ) {
        nextIdx += 1;
      }
      const next = chars[nextIdx] ?? '';
      if (
        CLOSING_PUNCTUATION.has(prev) ||
        (isHanChar(prev) && (isHanChar(next) || isDigitChar(next) || OPENING_QUOTES.has(next)))
      ) {
        cutIndex = i;
        break;
      }
    }
  }

  let title: string;
  let remainder: string | null = null;
  if (cutIndex !== null) {
    title = chars.slice(0, cutIndex).join('').trim();
    const restInline = chars.slice(cutIndex + 1).join('').trim();
    const otherLines = lines.slice(headlineLineIndex + 1).join(' ').trim();
    const combined = [restInline, otherLines].filter(Boolean).join(' ').trim();
    remainder = combined || null;
  } else if (chars.length > 40) {
    title = `${chars.slice(0, 30).join('')}…`;
    remainder = clean;
  } else {
    title = headlineSource;
    const otherLines = lines.slice(headlineLineIndex + 1).join(' ').trim();
    remainder = otherLines && otherLines !== title ? otherLines : null;
  }

  if (remainder && remainder.startsWith(title) && !title.endsWith('…')) {
    const stripped = remainder.slice(title.length).trim();
    remainder = stripped || null;
  }

  return { title: title || clean, caption: remainder };
}

export interface ReviewWorkItem {
  id: string;
  rawWorkId: string;
  reviewKey: string;
  accountId: string;
  brand: string;
  platform: string;
  accountName: string;
  accountNotes: string;
  accountUrl: string;
  rawTitle: string;
  title: string;
  caption: string | null;
  url: string | null;
  publishedAt: string | null;
  publishedDay: string | null;
  fetchedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  collects: number | null;
  previousValues: Record<string, number> | null;
  coverUrl: string | null;
  pageIndex: number | null;
  basis: ReviewBasis;
  basisValue: number | null;
  note: WorkReviewNoteDto | null;
  hasReview: boolean;
}

export function buildReviewKey(platform: string, workId: string): string {
  return `${normalizePlatformName(platform)}:${workId}`;
}

export function getWorkReviewNote(
  workReviews: Record<string, WorkReviewNoteDto> | undefined,
  platform: string,
  workId: string,
): WorkReviewNoteDto | null {
  if (!workReviews) return null;
  const key = buildReviewKey(platform, workId);
  return workReviews[key] ?? workReviews[workId] ?? null;
}

export function isReviewNotePopulated(note: WorkReviewNoteDto | null | undefined): boolean {
  if (!note) return false;
  return Boolean(
    (note.localVideoPath && note.localVideoPath.trim()) ||
      note.shortcomings.trim() ||
      note.improvements.trim(),
  );
}

export function buildReviewWorkItems(
  snapshot: WorkspaceSnapshotDto | null,
): ReviewWorkItem[] {
  if (!snapshot) return [];
  const accountById = new Map<string, AccountDto>();
  for (const acc of snapshot.accounts) {
    accountById.set(acc.id, acc);
  }

  const seen = new Set<string>();
  const items: ReviewWorkItem[] = [];

  for (const [accountId, works] of Object.entries(snapshot.followerWorks ?? {})) {
    const acc = accountById.get(accountId);
    if (!acc) continue;
    const platform = normalizePlatformName(acc.platform);

    for (const work of works ?? []) {
      const dedupKey = `${accountId}::${work.id}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const { title, caption } = splitWorkTitle(work.title, platform);
      const publishedDay = extractLocalDateKey(work.publishedAt);
      const isHiddenPlaysPlatform = NO_PUBLIC_VIEWS_PLATFORMS.has(platform);
      const basis: ReviewBasis =
        (isHiddenPlaysPlatform || work.views === null || work.views === 0) &&
        work.likes !== null
          ? '赞'
          : '播放';
      const basisValue = basis === '播放' ? work.views : work.likes;
      const reviewKey = buildReviewKey(platform, work.id);
      const note = getWorkReviewNote(snapshot.workReviews, platform, work.id);
      const hasReview = isReviewNotePopulated(note);

      items.push({
        id: `${accountId}::${work.id}`,
        rawWorkId: work.id,
        reviewKey,
        accountId,
        brand: acc.brand,
        platform,
        accountName: acc.displayName,
        accountNotes: acc.notes,
        accountUrl: acc.url,
        rawTitle: work.title,
        title,
        caption,
        url: work.url,
        publishedAt: work.publishedAt,
        publishedDay,
        fetchedAt: work.fetchedAt,
        views: work.views,
        likes: work.likes,
        comments: work.comments,
        shares: work.shares,
        collects: work.collects,
        previousValues: work.previousValues,
        coverUrl: work.coverUrl,
        pageIndex: work.pageIndex,
        basis,
        basisValue,
        note,
        hasReview,
      });
    }
  }

  items.sort(comparePublishedWorksDesc);
  return items;
}

export const MINIMUM_PEERS = 3;
export const FULL_DIAGNOSTIC_MIN_WORKS = 6;

export interface VersusResult {
  text: string;
  shortText: string;
  tone: -1 | 0 | 1;
  ratio: number;
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * R-7 linear interpolation quantile on an ascending sorted numeric array.
 * Guarantees min <= q(0.25) <= q(0.5) <= q(0.75) <= max for any sorted non-empty array.
 */
export function computeQuantileFromSorted(
  sorted: readonly number[],
  q: number,
): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  if (n === 1) return sorted[0];
  const clampedQ = Math.max(0, Math.min(1, q));
  const pos = (n - 1) * clampedQ;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function isWorkRampUp48h(
  work: Pick<ReviewWorkItem, 'publishedAt' | 'fetchedAt'>,
  nowMs: number = Date.now(),
): boolean {
  if (!work.publishedAt) return false;
  const pubMs = parseTimestampMs(work.publishedAt);
  if (pubMs === null) return false;
  const fetchedMs = parseTimestampMs(work.fetchedAt);
  const refMs = fetchedMs !== null ? fetchedMs : nowMs;
  const ageHours = (refMs - pubMs) / 3_600_000;
  // Tolerate minor clock/timezone skew (up to -12h, e.g. date-only UTC vs local +08:00 fetch)
  return ageHours >= -12 && ageHours < 48;
}

export function computeVersus(own: number, median: number): VersusResult {
  if (median <= 0) {
    return { text: '持平', shortText: '持平', tone: 0, ratio: 1 };
  }
  const ratio = own / median;
  const diffPct = (ratio - 1) * 100;
  if (Math.abs(diffPct) < 5) {
    return { text: '持平', shortText: '持平', tone: 0, ratio };
  }
  if (diffPct >= 99.5) {
    const mult = ratio >= 999 ? '999+' : ratio.toFixed(1);
    return {
      text: `是平常的 ${mult} 倍`,
      shortText: `↑${mult}倍`,
      tone: 1,
      ratio,
    };
  }
  const absPct = Math.round(Math.abs(diffPct));
  const tone: -1 | 0 | 1 = ratio >= 1.2 ? 1 : ratio <= 0.8 ? -1 : 0;
  if (diffPct > 0) {
    return {
      text: `比平常高 ${absPct}%`,
      shortText: `↑${absPct}%`,
      tone,
      ratio,
    };
  }
  return {
    text: `比平常低 ${absPct}%`,
    shortText: `↓${absPct}%`,
    tone,
    ratio,
  };
}

export interface PeerDotPoint {
  workId: string;
  rawWorkId: string;
  title: string;
  value: number;
  isCurrent: boolean;
}

export interface RateDiagnosticItem {
  key: 'likeRate' | 'commentRate' | 'shareRate' | 'collectRate';
  label: string;
  currentRate: number;
  medianRate: number;
  ratioToMedian: number;
  tone: -1 | 0 | 1;
}

export type ReviewSampleTier = 'none' | 'small' | 'medianOnly' | 'full';

export interface WorkMetricComparison {
  minimumPeers: number;
  peerCount: number;
  basisMedian: number | null;
  versus: VersusResult | null;
  rank: number | null;
  totalWithOwn: number;
  verdictBadge: string;
  verdictHeadline: string;
  verdictAdvice: string;
  peerDots: PeerDotPoint[];
  medianRates: {
    likeRate: number | null;
    commentRate: number | null;
    shareRate: number | null;
    collectRate: number | null;
  };
  sampleTier: ReviewSampleTier;
  p25Value: number | null;
  p75Value: number | null;
  isRampUp48h: boolean;
  is30DayHigh: boolean;
  rateDenominatorLabel: ReviewBasis;
  rateDiagnostics: RateDiagnosticItem[];
  rootCauseHint: string | null;
}

interface PeerBucket {
  items: ReviewWorkItem[];
  sortedValues: number[];
  /** Maps rawWorkId -> exact index in sortedValues, or -1 if rawWorkId occurs >1 time in bucket */
  rankByRawWorkId: Map<string, number>;
}

interface PeerIndexCacheEntry {
  length: number;
  first: ReviewWorkItem | undefined;
  last: ReviewWorkItem | undefined;
  mid: ReviewWorkItem | undefined;
  firstVal: number | null | undefined;
  midVal: number | null | undefined;
  lastVal: number | null | undefined;
  buckets: Map<string, PeerBucket>;
}

const peerIndexCache = new WeakMap<readonly ReviewWorkItem[], PeerIndexCacheEntry>();

function getPeerBucket(
  allWorks: readonly ReviewWorkItem[],
  accountId: string,
  basis: ReviewBasis,
): PeerBucket | undefined {
  const len = allWorks.length;
  const first = allWorks[0];
  const last = allWorks[len - 1];
  const mid = allWorks[len >>> 1];

  const cached = peerIndexCache.get(allWorks);
  let index: Map<string, PeerBucket>;
  if (
    cached &&
    cached.length === len &&
    cached.first === first &&
    cached.last === last &&
    cached.mid === mid &&
    cached.firstVal === first?.basisValue &&
    cached.midVal === mid?.basisValue &&
    cached.lastVal === last?.basisValue
  ) {
    index = cached.buckets;
  } else {
    index = new Map<string, PeerBucket>();
    const rawGroups = new Map<string, ReviewWorkItem[]>();
    for (let i = 0; i < len; i++) {
      const w = allWorks[i];
      if (w.basisValue === null || w.basisValue <= 0) continue;
      const key = `${w.accountId}\0${w.basis}`;
      let list = rawGroups.get(key);
      if (!list) {
        list = [];
        rawGroups.set(key, list);
      }
      list.push(w);
    }
    for (const [key, items] of rawGroups.entries()) {
      const pairs = items
        .map((w) => ({ rawWorkId: w.rawWorkId, value: w.basisValue as number }))
        .sort((a, b) => a.value - b.value);
      const sortedValues = new Array<number>(pairs.length);
      const rankByRawWorkId = new Map<string, number>();
      for (let i = 0; i < pairs.length; i++) {
        sortedValues[i] = pairs[i].value;
        const prev = rankByRawWorkId.get(pairs[i].rawWorkId);
        rankByRawWorkId.set(pairs[i].rawWorkId, prev === undefined ? i : -1);
      }
      index.set(key, { items, sortedValues, rankByRawWorkId });
    }
    peerIndexCache.set(allWorks, {
      length: len,
      first,
      last,
      mid,
      firstVal: first?.basisValue,
      midVal: mid?.basisValue,
      lastVal: last?.basisValue,
      buckets: index,
    });
  }
  return index.get(`${accountId}\0${basis}`);
}

/**
 * Exact O(1) leave-one-out median on an ascending sorted array, removing element at `excludeRank`.
 * Proof: The bijection f(j) = j < r ? j : j + 1 maps [0..K-2] order-isomorphically onto [0..K-1] \ {r}.
 */
function leaveOneOutMedianFromSorted(
  sorted: readonly number[],
  excludeRank: number | undefined,
): number | null {
  const k = sorted.length;
  if (excludeRank === undefined) {
    if (k < MINIMUM_PEERS) return null;
    const mid = Math.floor(k / 2);
    return k % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  const m = k - 1;
  if (m < MINIMUM_PEERS) return null;
  const at = (j: number) => sorted[j < excludeRank ? j : j + 1];
  const mid = Math.floor(m / 2);
  return m % 2 === 1 ? at(mid) : (at(mid - 1) + at(mid)) / 2;
}

export function computeReviewPace(
  work: ReviewWorkItem,
  allWorks: ReviewWorkItem[],
): { label: string; tone: -1 | 0 | 1 } | null {
  if (work.basisValue === null || work.basisValue <= 0) return null;
  const bucket = getPeerBucket(allWorks, work.accountId, work.basis);
  if (!bucket) return null;

  const rank = bucket.rankByRawWorkId.get(work.rawWorkId);
  let median: number | null;
  if (rank === -1) {
    // Rare synthetic duplicate rawWorkId fallback: preserve exact exclusion of all matching rawWorkIds
    const peerValues: number[] = [];
    for (const w of bucket.items) {
      if (w.rawWorkId !== work.rawWorkId) {
        peerValues.push(w.basisValue as number);
      }
    }
    if (peerValues.length < MINIMUM_PEERS) return null;
    median = computeMedian(peerValues);
  } else {
    median = leaveOneOutMedianFromSorted(bucket.sortedValues, rank);
  }

  if (median === null || median <= 0) return null;
  const v = computeVersus(work.basisValue, median);
  if (v.tone === 0) return null;
  return { label: v.shortText, tone: v.tone };
}

export function computeWorkComparison(
  work: ReviewWorkItem,
  allWorks: ReviewWorkItem[],
  todayDay: string = getLocalTodayDay(),
): WorkMetricComparison {
  const bucket = getPeerBucket(allWorks, work.accountId, work.basis);
  const peers = bucket
    ? bucket.items.filter((w) => w.rawWorkId !== work.rawWorkId)
    : [];
  const peerCount = peers.length;
  const ownVal = work.basisValue;
  const rampUp48h = isWorkRampUp48h(work);
  const rateDenominatorLabel: ReviewBasis =
    work.basis === '赞' || NO_PUBLIC_VIEWS_PLATFORMS.has(work.platform) ? '赞' : '播放';

  const rateMedians = (key: 'likes' | 'comments' | 'shares' | 'collects'): number | null => {
    const rates: number[] = [];
    for (const p of peers) {
      const denom = rateDenominatorLabel === '播放' ? p.views : p.likes;
      const num = p[key];
      if (denom && denom > 0 && num !== null && num >= 0) {
        rates.push(num / denom);
      }
    }
    return rates.length >= MINIMUM_PEERS ? computeMedian(rates) : null;
  };

  const medianRates = {
    likeRate: rateDenominatorLabel === '播放' ? rateMedians('likes') : null,
    commentRate: rateMedians('comments'),
    shareRate: rateMedians('shares'),
    collectRate: rateMedians('collects'),
  };

  if (ownVal === null || ownVal <= 0) {
    return {
      minimumPeers: MINIMUM_PEERS,
      peerCount,
      basisMedian: null,
      versus: null,
      rank: null,
      totalWithOwn: peerCount,
      verdictBadge: '还没有数据',
      verdictHeadline: `这条作品暂无${work.basis}数据`,
      verdictAdvice: '刷新一次账号作品数据后，这里会自动对比同类作品平常表现。',
      peerDots: [],
      medianRates,
      sampleTier: 'none',
      p25Value: null,
      p75Value: null,
      isRampUp48h: rampUp48h,
      is30DayHigh: false,
      rateDenominatorLabel,
      rateDiagnostics: [],
      rootCauseHint: null,
    };
  }

  const allSameBasis = [...peers, work].filter(
    (w) => w.basisValue !== null && w.basisValue > 0,
  );
  const sortedDesc = [...allSameBasis].sort(
    (a, b) => (b.basisValue ?? 0) - (a.basisValue ?? 0),
  );
  const rankIdx = sortedDesc.findIndex((w) => w.rawWorkId === work.rawWorkId);
  const rank = rankIdx >= 0 ? rankIdx + 1 : null;

  const sortedAsc = [...allSameBasis].sort(
    (a, b) => (a.basisValue ?? 0) - (b.basisValue ?? 0),
  );
  const peerDots: PeerDotPoint[] = sortedAsc.map((w) => ({
    workId: w.id,
    rawWorkId: w.rawWorkId,
    title: w.title,
    value: w.basisValue as number,
    isCurrent: w.rawWorkId === work.rawWorkId,
  }));

  const cutoff30 = addDaysToCivilDay(todayDay, -29);
  const recent30SameBasis = allSameBasis.filter(
    (w) => w.publishedDay !== null && w.publishedDay >= cutoff30 && w.publishedDay <= todayDay,
  );
  const is30DayHigh =
    recent30SameBasis.length >= 2 &&
    work.publishedDay !== null &&
    work.publishedDay >= cutoff30 &&
    work.publishedDay <= todayDay &&
    recent30SameBasis.every((w) => (w.basisValue ?? 0) <= ownVal);

  if (peerCount < MINIMUM_PEERS) {
    return {
      minimumPeers: MINIMUM_PEERS,
      peerCount,
      basisMedian: null,
      versus: null,
      rank,
      totalWithOwn: allSameBasis.length,
      verdictBadge: '样本还少',
      verdictHeadline: `${work.basis} ${formatCompactNumber(ownVal)}，同账号已有 ${allSameBasis.length} 条可比作品`,
      verdictAdvice: `至少需要 ${MINIMUM_PEERS} 条同平台历史作品才能算出可靠的中位数基准，继续发满后再看规律。`,
      peerDots,
      medianRates,
      sampleTier: 'small',
      p25Value: null,
      p75Value: null,
      isRampUp48h: rampUp48h,
      is30DayHigh,
      rateDenominatorLabel,
      rateDiagnostics: [],
      rootCauseHint: null,
    };
  }

  const ownRank = bucket?.rankByRawWorkId.get(work.rawWorkId);
  const basisMedian =
    bucket && ownRank !== -1
      ? leaveOneOutMedianFromSorted(bucket.sortedValues, ownRank)!
      : computeMedian(peers.map((w) => w.basisValue as number))!;
  const versus = computeVersus(ownVal, basisMedian);
  const ratio = ownVal / basisMedian;

  let verdictBadge = '正常发挥';
  let verdictAdvice = '与账号平常水平接近，可重点检查评论区提问和互动转化细节。';
  if (ratio >= 1.2) {
    verdictBadge = '跑赢平常';
    verdictAdvice = '明显高于平时中位数！回看前 3 秒钩子和选题切入点，沉淀成下次可复用的套路。';
  } else if (ratio >= 1.05) {
    verdictBadge = '略高于平常';
    verdictAdvice = '比平常略好一点，看看是标题还是开头留存拉动了这波表现。';
  } else if (ratio <= 0.8) {
    verdictBadge = '低于平常';
    verdictAdvice = rampUp48h
      ? '发布未满 48 小时仍在冷启动爬坡期，建议结合下方同龄增长曲线再下结论。'
      : '明显低于平时中位数。重点回看前 5 秒是否拖沓、封面标题是否让观众摸不着头脑。';
  } else if (ratio <= 0.95) {
    verdictBadge = '略低于平常';
    verdictAdvice = rampUp48h
      ? '发布未满 48 小时仍在爬坡期，持续观察次日自然推荐走势。'
      : '略低于平常中位数，记下一条具体可改的小动作，下条马上验证。';
  }

  const verdictHeadline =
    versus.text === '持平'
      ? `${work.basis}与平常持平，${allSameBasis.length} 条里第 ${rank ?? '-'}`
      : `${work.basis}${versus.text}，${allSameBasis.length} 条里第 ${rank ?? '-'}`;

  // Unified sample tier: < 4 small, 4..5 medianOnly, >= 6 full (P25-P75 + rate diagnostics)
  const isFullSample = allSameBasis.length >= FULL_DIAGNOSTIC_MIN_WORKS;
  const sampleTier: ReviewSampleTier = isFullSample ? 'full' : 'medianOnly';
  const sortedVals = sortedAsc.map((w) => w.basisValue as number);
  const p25Value = isFullSample ? computeQuantileFromSorted(sortedVals, 0.25) : null;
  const p75Value = isFullSample ? computeQuantileFromSorted(sortedVals, 0.75) : null;

  const rateDiagnostics: RateDiagnosticItem[] = [];
  if (isFullSample) {
    const denom = rateDenominatorLabel === '播放' ? work.views : work.likes;
    if (denom && denom > 0) {
      const specs: Array<{
        key: RateDiagnosticItem['key'];
        label: string;
        numerator: number | null;
        medianRate: number | null;
      }> =
        rateDenominatorLabel === '播放'
          ? [
              { key: 'likeRate', label: '赞播比', numerator: work.likes, medianRate: medianRates.likeRate },
              { key: 'commentRate', label: '评论率', numerator: work.comments, medianRate: medianRates.commentRate },
              { key: 'shareRate', label: '分享率', numerator: work.shares, medianRate: medianRates.shareRate },
              { key: 'collectRate', label: '收藏率', numerator: work.collects, medianRate: medianRates.collectRate },
            ]
          : [
              { key: 'commentRate', label: '评赞比', numerator: work.comments, medianRate: medianRates.commentRate },
              { key: 'shareRate', label: '转赞比', numerator: work.shares, medianRate: medianRates.shareRate },
              { key: 'collectRate', label: '藏赞比', numerator: work.collects, medianRate: medianRates.collectRate },
            ];

      for (const spec of specs) {
        if (spec.numerator === null || spec.medianRate === null || spec.medianRate <= 0) {
          continue;
        }
        const currentRate = spec.numerator / denom;
        const ratioToMedian = currentRate / spec.medianRate;
        const tone: -1 | 0 | 1 =
          ratioToMedian >= 1.25 ? 1 : ratioToMedian <= 0.75 ? -1 : 0;
        rateDiagnostics.push({
          key: spec.key,
          label: spec.label,
          currentRate,
          medianRate: spec.medianRate,
          ratioToMedian,
          tone,
        });
      }
    }
  }

  let rootCauseHint: string | null = null;
  if (isFullSample) {
    const strongDeepRates = rateDiagnostics.filter(
      (d) => (d.key === 'collectRate' || d.key === 'shareRate') && d.ratioToMedian >= 1.3,
    );
    const weakEngagement = rateDiagnostics.filter((d) => d.ratioToMedian <= 0.75);

    if (is30DayHigh && ratio >= 1.2) {
      rootCauseHint =
        '近 30 天同账号最佳代表作！建议立刻把这次的前 3 秒钩子和选题切入点沉淀进「下次怎么改」模板。';
    } else if (!rampUp48h && ratio <= 0.85 && strongDeepRates.length > 0) {
      const topStrong = [...strongDeepRates].sort((a, b) => b.ratioToMedian - a.ratioToMedian)[0];
      rootCauseHint =
        rateDenominatorLabel === '播放'
          ? `播放偏低但${topStrong.label}达平时 ${topStrong.ratioToMedian.toFixed(1)}×：内容干货扎实，吃亏在封面或前 3 秒钩子没留住泛流量，建议换标题重发或拆切片。`
          : `点赞偏低但${topStrong.label}达平时 ${topStrong.ratioToMedian.toFixed(1)}×：内容沉淀价值高，吃亏在曝光分发或开头抓力不足。`;
    } else if (
      !rampUp48h &&
      ratio >= 1.3 &&
      rateDiagnostics.length >= 2 &&
      weakEngagement.length >= 2
    ) {
      rootCauseHint =
        rateDenominatorLabel === '播放'
          ? '选题与标题成功破圈，但互动转化偏弱：中后段价值密度或结尾互动引导可再收紧。'
          : '破圈点赞表现很强，但深层互动（评论/收藏）偏弱：结尾可补一句更具体的讨论引导。';
    }
  }

  return {
    minimumPeers: MINIMUM_PEERS,
    peerCount,
    basisMedian,
    versus,
    rank,
    totalWithOwn: allSameBasis.length,
    verdictBadge,
    verdictHeadline,
    verdictAdvice,
    peerDots,
    medianRates,
    sampleTier,
    p25Value,
    p75Value,
    isRampUp48h: rampUp48h,
    is30DayHigh,
    rateDenominatorLabel,
    rateDiagnostics,
    rootCauseHint,
  };
}

export interface GrowthPoint {
  ageHours: number;
  value: number;
}

export interface WorkGrowthComparisonResult {
  basis: ReviewBasis;
  points: GrowthPoint[];
  medianCurve: GrowthPoint[];
  ownNow: number | null;
  medianNow: number | null;
  peersNow: number;
  ageText: string;
  summaryLine: string;
  hiddenOlderNoSamples: boolean;
  waitingHint: string | null;
}

function parseTimestampMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function buildWorkCurve(
  work: ReviewWorkItem,
  samples: WorkGrowthSampleDto[],
): GrowthPoint[] {
  const pubMs = parseTimestampMs(work.publishedAt);
  if (pubMs === null) return [];
  const metricKey = work.basis === '播放' ? 'views' : 'likes';

  const rawPoints: GrowthPoint[] = [];
  for (const sample of samples) {
    const atMs = parseTimestampMs(sample.at);
    const val = sample.values[metricKey];
    if (atMs === null || typeof val !== 'number' || !Number.isFinite(val)) continue;
    const ageHours = Math.max(0, (atMs - pubMs) / 3_600_000);
    rawPoints.push({ ageHours, value: val });
  }
  rawPoints.sort((a, b) => a.ageHours - b.ageHours);
  if (rawPoints.length === 0) return [];

  // Deduplicate identical ageHours keeping latest value
  const deduped: GrowthPoint[] = [];
  for (const pt of rawPoints) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.ageHours - pt.ageHours) < 1e-4) {
      prev.value = pt.value;
    } else {
      deduped.push({ ...pt });
    }
  }

  // Origin anchor (0, 0) if first point is within 48 hours (2 days)
  if (deduped[0].ageHours > 0 && deduped[0].ageHours <= 48) {
    deduped.unshift({ ageHours: 0, value: 0 });
  }
  return deduped;
}

function interpolateCurveAt(curve: GrowthPoint[], ageHours: number): number | null {
  const n = curve.length;
  if (n === 0) return null;
  if (ageHours < curve[0].ageHours || ageHours > curve[n - 1].ageHours) {
    return null;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (curve[mid].ageHours < ageHours) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (Math.abs(curve[lo].ageHours - ageHours) < 1e-6) {
    return curve[lo].value;
  }
  if (lo === 0) return curve[0].value;
  const a = curve[lo - 1];
  const b = curve[lo];
  const span = b.ageHours - a.ageHours;
  if (span <= 0) return b.value;
  return a.value + (b.value - a.value) * ((ageHours - a.ageHours) / span);
}

function formatAgeLabel(ageHours: number): string {
  if (ageHours < 1) return `发布 ${Math.max(1, Math.round(ageHours * 60))} 分钟`;
  if (ageHours < 48) return `发布 ${Math.round(ageHours)} 小时`;
  return `发布 ${Math.round(ageHours / 24)} 天`;
}

export function computeWorkGrowthComparison(
  work: ReviewWorkItem,
  samplesByWorkId: Record<string, WorkGrowthSampleDto[]>,
  allAccountWorks: ReviewWorkItem[],
  nowMs: number = Date.now(),
): WorkGrowthComparisonResult {
  // Strictly scope growth samples to works currently owned in followerWorks (M1-4 Caveat 2)
  const validWorks = allAccountWorks.filter(
    (w) => w.accountId === work.accountId && w.basis === work.basis,
  );
  const ownSamples = samplesByWorkId[work.rawWorkId] ?? [];
  const ownCurve = buildWorkCurve(work, ownSamples);
  const pubMs = parseTimestampMs(work.publishedAt);
  const ageDaysFromPub = pubMs !== null ? (nowMs - pubMs) / 86_400_000 : 999;

  if (ownCurve.length === 0) {
    const within30Days = ageDaysFromPub <= 30;
    return {
      basis: work.basis,
      points: [],
      medianCurve: [],
      ownNow: work.basisValue,
      medianNow: null,
      peersNow: 0,
      ageText: '',
      summaryLine: '',
      hiddenOlderNoSamples: !within30Days,
      waitingHint: within30Days
        ? `每次刷新作品都会记下这条的${work.basis}数，每天自动刷新一次，过两天这里就能看到它怎么涨。`
        : null,
    };
  }

  const maxAge = ownCurve[ownCurve.length - 1].ageHours;
  const ownNow = ownCurve[ownCurve.length - 1].value;
  const ageText = formatAgeLabel(maxAge);

  const peerCurves = validWorks
    .filter((w) => w.rawWorkId !== work.rawWorkId)
    .map((w) => buildWorkCurve(w, samplesByWorkId[w.rawWorkId] ?? []))
    .filter((c) => c.length >= 2);

  const steps = 25;
  const medianCurve: GrowthPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (maxAge * i) / steps;
    const vals: number[] = [];
    for (const pc of peerCurves) {
      const v = interpolateCurveAt(pc, t);
      if (v !== null) vals.push(v);
    }
    if (vals.length >= MINIMUM_PEERS) {
      const med = computeMedian(vals);
      if (med !== null) {
        medianCurve.push({ ageHours: t, value: med });
      }
    }
  }

  const nowPeerVals: number[] = [];
  for (const pc of peerCurves) {
    const v = interpolateCurveAt(pc, maxAge);
    if (v !== null) nowPeerVals.push(v);
  }
  const peersNow = nowPeerVals.length;
  const medianNow = peersNow >= MINIMUM_PEERS ? computeMedian(nowPeerVals) : null;

  let summaryLine: string;
  if (medianNow !== null) {
    const vs = computeVersus(ownNow, medianNow);
    summaryLine = `${ageText}：${work.basis} ${formatCompactNumber(ownNow)}，${peersNow} 条作品同龄时平常 ${formatCompactNumber(medianNow)}，${vs.text}`;
  } else {
    summaryLine = `${ageText}：${work.basis} ${formatCompactNumber(ownNow)}（同龄历史样本不足 ${MINIMUM_PEERS} 条，暂未生成对比中位线）`;
  }

  return {
    basis: work.basis,
    points: ownCurve,
    medianCurve,
    ownNow,
    medianNow,
    peersNow,
    ageText,
    summaryLine,
    hiddenOlderNoSamples: false,
    waitingHint: null,
  };
}

export function buildReviewChecklist(
  localVideoPath: string | null | undefined,
  shortcomings: string,
  improvements: string,
): WorkReviewChecklist {
  const hasVideo = Boolean(localVideoPath && localVideoPath.trim());
  const hasShort = Boolean(shortcomings.trim());
  const hasImp = Boolean(improvements.trim());
  return {
    step1Compare: 'done',
    step2Watch: hasVideo ? 'done' : 'todo',
    step3Notes: hasShort && hasImp ? 'done' : hasShort || hasImp ? 'partial' : 'todo',
  };
}

export interface PreviousReviewCallout {
  workId: string;
  rawWorkId: string;
  shortTitle: string;
  improvements: string;
}

export function findPreviousCallout(
  current: ReviewWorkItem,
  allWorks: ReviewWorkItem[],
): PreviousReviewCallout | null {
  // CE-12 fix: compare exact UTC epoch instants (not lexicographic ISO strings),
  // exclude undated works when `current` has a valid published timestamp, and pick the
  // strictly most recent earlier work regardless of `allWorks` array ordering.
  const curPubMs = parseTimestampMs(current.publishedAt);
  let target: ReviewWorkItem | null = null;
  let targetPubMs: number | null = null;

  for (let i = 0; i < allWorks.length; i++) {
    const w = allWorks[i];
    if (w.accountId !== current.accountId || w.rawWorkId === current.rawWorkId) {
      continue;
    }
    const imp = w.note?.improvements?.trim();
    if (!imp) continue;
    const wPubMs = parseTimestampMs(w.publishedAt);
    if (curPubMs !== null) {
      if (wPubMs === null || wPubMs >= curPubMs) continue;
      if (
        target === null ||
        targetPubMs === null ||
        wPubMs > targetPubMs ||
        (wPubMs === targetPubMs && w.rawWorkId > target.rawWorkId)
      ) {
        target = w;
        targetPubMs = wPubMs;
      }
    } else if (target === null) {
      target = w;
      targetPubMs = wPubMs;
    } else if (wPubMs !== null && (targetPubMs === null || wPubMs > targetPubMs)) {
      target = w;
      targetPubMs = wPubMs;
    }
  }

  if (!target || !target.note) return null;
  const shortTitle =
    target.title.length > 18 ? `${target.title.slice(0, 18)}…` : target.title;
  return {
    workId: target.id,
    rawWorkId: target.rawWorkId,
    shortTitle,
    improvements: target.note.improvements.trim(),
  };
}

export interface ReviewPatternGroup {
  label: string;
  count: number;
  medianValue: number;
}

export interface ReviewPatternDimension {
  title: string;
  summary: string;
  groups: ReviewPatternGroup[];
}

export interface ReviewPatternsResult {
  sampleCount: number;
  enoughSamples: boolean;
  dimensions: ReviewPatternDimension[];
  commonShortcomings: Array<{ label: string; count: number }>;
}

export function computeReviewPatterns(
  works: ReviewWorkItem[],
  brand?: string | null,
  nowMs: number = Date.now(),
): ReviewPatternsResult {
  const scoped = brand ? works.filter((w) => w.brand === brand) : works;
  const mature = scoped.filter((w) => {
    if (w.basisValue === null || w.basisValue <= 0) return false;
    const pubMs = parseTimestampMs(w.publishedAt);
    if (pubMs === null) return false;
    return nowMs - pubMs >= 7 * 86_400_000;
  });

  const commonShortcomingsMap = new Map<string, number>();
  for (const w of scoped) {
    const txt = w.note?.shortcomings ?? '';
    for (const starter of SHORTCOMINGS_STARTERS) {
      if (txt.includes(starter)) {
        commonShortcomingsMap.set(starter, (commonShortcomingsMap.get(starter) ?? 0) + 1);
      }
    }
  }
  const commonShortcomings = Array.from(commonShortcomingsMap.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  if (mature.length < 8) {
    return {
      sampleCount: mature.length,
      enoughSamples: false,
      dimensions: [],
      commonShortcomings,
    };
  }

  const buildDim = (
    title: string,
    classifier: (w: ReviewWorkItem) => string | null,
  ): ReviewPatternDimension | null => {
    const buckets = new Map<string, number[]>();
    for (const w of mature) {
      const label = classifier(w);
      if (!label) continue;
      const list = buckets.get(label) ?? [];
      list.push(w.basisValue as number);
      buckets.set(label, list);
    }
    const groups: ReviewPatternGroup[] = [];
    for (const [label, vals] of buckets.entries()) {
      if (vals.length >= 3) {
        const med = computeMedian(vals);
        if (med !== null) {
          groups.push({ label, count: vals.length, medianValue: med });
        }
      }
    }
    if (groups.length < 2) return null;
    groups.sort((a, b) => b.medianValue - a.medianValue);
    const best = groups[0];
    const rest = groups[groups.length - 1];
    const ratio = rest.medianValue > 0 ? best.medianValue / rest.medianValue : 1;
    return {
      title,
      summary:
        ratio >= 1.15
          ? `「${best.label}」中位数 ${formatCompactNumber(best.medianValue)}，高于「${rest.label}」（${formatCompactNumber(rest.medianValue)}）`
          : `各分组表现接近，${best.label}中位数 ${formatCompactNumber(best.medianValue)}`,
      groups,
    };
  };

  const dims: ReviewPatternDimension[] = [];
  const timeSlotDim = buildDim('发布时段', (w) => {
    const dt = w.publishedAt ? new Date(w.publishedAt) : null;
    if (!dt || Number.isNaN(dt.getTime())) return null;
    const h = dt.getHours();
    if (h < 12) return '上午 (0-12点)';
    if (h < 18) return '下午 (12-18点)';
    return '晚间 (18-24点)';
  });
  if (timeSlotDim) dims.push(timeSlotDim);

  const weekdayDim = buildDim('工作日 vs 周末', (w) => {
    const dt = w.publishedAt ? new Date(w.publishedAt) : null;
    if (!dt || Number.isNaN(dt.getTime())) return null;
    const day = dt.getDay();
    return day === 0 || day === 6 ? '周末' : '工作日';
  });
  if (weekdayDim) dims.push(weekdayDim);

  const titleLenDim = buildDim('标题长度', (w) => {
    const len = Array.from(w.title).length;
    if (len <= 15) return '短标题 (<=15字)';
    if (len <= 25) return '中标题 (16-25字)';
    return '长标题 (>25字)';
  });
  if (titleLenDim) dims.push(titleLenDim);

  const questionDim = buildDim('是否带问号', (w) =>
    /[？?]/.test(w.title) ? '疑问句标题' : '陈述句标题',
  );
  if (questionDim) dims.push(questionDim);

  return {
    sampleCount: mature.length,
    enoughSamples: true,
    dimensions: dims,
    commonShortcomings,
  };
}

export interface WeeklyReportSummary {
  weekStart: string;
  weekEnd: string;
  followerDelta: number | null;
  prevWeekFollowerDelta: number | null;
  publishedCount: number;
  reviewedCount: number;
  topWorks: Array<{
    title: string;
    platform: string;
    basis: ReviewBasis;
    value: number | null;
    paceLabel: string | null;
  }>;
  commonShortcomings: string[];
  nextSteps: string[];
}

export function getMondayOfWeek(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const offset = dow === 0 ? -6 : 1 - dow;
  return addDaysToCivilDay(day, offset);
}

export function getDefaultReportWeekStart(todayDay: string = getLocalTodayDay()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayDay);
  const thisMonday = getMondayOfWeek(todayDay);
  if (m) {
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (dt.getUTCDay() === 1) {
      return addDaysToCivilDay(thisMonday, -7);
    }
  }
  return thisMonday;
}

export function computeWeeklyReport(
  snapshot: WorkspaceSnapshotDto | null,
  works: ReviewWorkItem[],
  weekStart: string,
  brand?: string | null,
): WeeklyReportSummary {
  const weekEnd = addDaysToCivilDay(weekStart, 6);
  const prevStart = addDaysToCivilDay(weekStart, -7);
  const prevEnd = addDaysToCivilDay(weekStart, -1);

  const scopedAccounts = (snapshot?.accounts ?? []).filter(
    (a) => a.enabled && (!brand || a.brand === brand),
  );
  const scopedAccountIds = new Set(scopedAccounts.map((a) => a.id));

  const weekBaseline = addDaysToCivilDay(weekStart, -1);
  const prevBaseline = addDaysToCivilDay(prevStart, -1);

  // Reuse cached SnapshotTrendIndex (unbounded future date) + O(log H) binary search per account
  // turning O(S) full-history scans into O(A * log H) with identical (date, capturedAt, id) tie-breaking.
  const { sortedHistoryByAccount } = getSnapshotTrendIndex(
    snapshot?.accountSnapshots,
    '9999-12-31',
  );

  const findLatestOnOrBefore = (
    hist: ReadonlyArray<{ date: string; followers: number }>,
    upperDay: string,
  ): { date: string; followers: number } | null => {
    let lo = 0;
    let hi = hist.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (hist[mid].date <= upperDay) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans >= 0 ? hist[ans] : null;
  };

  let curDeltaTotal = 0;
  let curCounted = 0;
  let prevDeltaTotal = 0;
  let prevCounted = 0;

  for (const accId of scopedAccountIds) {
    const hist = sortedHistoryByAccount.get(accId);
    if (!hist || hist.length === 0) continue;

    const curEnd = findLatestOnOrBefore(hist, weekEnd);
    if (curEnd && curEnd.date >= weekStart) {
      const curBase = findLatestOnOrBefore(hist, weekBaseline);
      if (curBase) {
        curDeltaTotal += curEnd.followers - curBase.followers;
        curCounted += 1;
      }
    }

    const prevEndEntry = findLatestOnOrBefore(hist, prevEnd);
    if (prevEndEntry && prevEndEntry.date >= prevStart) {
      const prevBase = findLatestOnOrBefore(hist, prevBaseline);
      if (prevBase) {
        prevDeltaTotal += prevEndEntry.followers - prevBase.followers;
        prevCounted += 1;
      }
    }
  }

  const followerDelta = curCounted > 0 ? curDeltaTotal : null;
  const prevWeekFollowerDelta = prevCounted > 0 ? prevDeltaTotal : null;

  const weekWorks = works.filter(
    (w) =>
      (!brand || w.brand === brand) &&
      w.publishedDay !== null &&
      w.publishedDay >= weekStart &&
      w.publishedDay <= weekEnd,
  );

  const ranked = [...weekWorks].sort((a, b) => (b.basisValue ?? -1) - (a.basisValue ?? -1));
  const topWorks = ranked.slice(0, 6).map((w) => {
    const pace = computeReviewPace(w, works);
    return {
      title: w.title,
      platform: w.platform,
      basis: w.basis,
      value: w.basisValue,
      paceLabel: pace?.label ?? null,
    };
  });

  const shortcomingsCount = new Map<string, number>();
  const nextSteps: string[] = [];
  let reviewedCount = 0;
  for (const w of weekWorks) {
    if (w.hasReview) reviewedCount += 1;
    const sc = w.note?.shortcomings ?? '';
    for (const s of SHORTCOMINGS_STARTERS) {
      if (sc.includes(s)) {
        shortcomingsCount.set(s, (shortcomingsCount.get(s) ?? 0) + 1);
      }
    }
    const imp = w.note?.improvements?.trim();
    if (imp) {
      nextSteps.push(`${w.title}：${imp.split(/\r?\n/)[0]}`);
    }
  }

  return {
    weekStart,
    weekEnd,
    followerDelta,
    prevWeekFollowerDelta,
    publishedCount: weekWorks.length,
    reviewedCount,
    topWorks,
    commonShortcomings: Array.from(shortcomingsCount.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} (${v})`),
    nextSteps: nextSteps.slice(0, 6),
  };
}

export function formatWeeklyReportMarkdown(
  report: WeeklyReportSummary,
  brand?: string | null,
): string {
  const scope = brand ? `（${brand}）` : '（全账号）';
  const lines: string[] = [
    `# 创作周报 ${report.weekStart} ~ ${report.weekEnd} ${scope}`,
    '',
    `- 净增粉丝：${report.followerDelta !== null ? (report.followerDelta >= 0 ? `+${report.followerDelta}` : String(report.followerDelta)) : '暂无数据'}`,
    `- 发布作品：${report.publishedCount} 条（已复盘 ${report.reviewedCount} 条）`,
  ];
  if (report.topWorks.length > 0) {
    lines.push('', '## 本周作品表现');
    for (const w of report.topWorks) {
      const val = w.value !== null ? `${w.basis} ${formatCompactNumber(w.value)}` : '暂无数据';
      const pace = w.paceLabel ? `（${w.paceLabel}）` : '';
      lines.push(`- [${w.platform}] ${w.title} — ${val}${pace}`);
    }
  }
  if (report.commonShortcomings.length > 0) {
    lines.push('', `## 高频问题：${report.commonShortcomings.join('、')}`);
  }
  if (report.nextSteps.length > 0) {
    lines.push('', '## 下周改进动作');
    for (const step of report.nextSteps) {
      lines.push(`- ${step}`);
    }
  }
  return lines.join('\n');
}

export function formatDayGroupTitle(day: string | null, todayDay: string): string {
  if (!day) return '日期未知';
  if (day === todayDay) return '今天';
  if (day === addDaysToCivilDay(todayDay, -1)) return '昨天';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const dateNum = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, dateNum));
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[dt.getUTCDay()] ?? '';
  const todayYear = Number(todayDay.slice(0, 4));
  if (year === todayYear) {
    return `${month}月${dateNum}日 ${wd}`;
  }
  return `${year}年${month}月${dateNum}日 ${wd}`;
}

export interface CrossPlatformSibling {
  workId: string;
  rawWorkId: string;
  platform: string;
  accountName: string;
  title: string;
  basis: ReviewBasis;
  basisValue: number | null;
  paceLabel: string | null;
  paceTone: -1 | 0 | 1 | null;
  matchSource: 'schedule' | 'title';
}

function normalizeTitleForSiblingMatch(raw: string): string {
  return raw
    .replace(/[#＃][^\s#＃]+/g, '')
    .toLowerCase()
    .replace(/[\s\-_—–·.,!?，。！？：:；;「」『』【】()（）\[\]'"“”‘’|/\\]+/g, '')
    .trim();
}

function civilDayDiffAbs(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const ma = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a);
  const mb = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b);
  if (!ma || !mb) return null;
  const ta = Date.UTC(Number(ma[1]), Number(ma[2]) - 1, Number(ma[3]));
  const tb = Date.UTC(Number(mb[1]), Number(mb[2]) - 1, Number(mb[3]));
  return Math.abs(Math.round((ta - tb) / 86_400_000));
}

function bigramDiceSimilarity(a: string, b: string): number {
  const ca = Array.from(a);
  const cb = Array.from(b);
  if (ca.length < 2 || cb.length < 2) return a === b ? 1 : 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < ca.length - 1; i++) {
    const bg = ca[i] + ca[i + 1];
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < cb.length - 1; i++) {
    const bg = cb[i] + cb[i + 1];
    const c = counts.get(bg) ?? 0;
    if (c > 0) {
      shared += 1;
      counts.set(bg, c - 1);
    }
  }
  return (2 * shared) / (ca.length - 1 + (cb.length - 1));
}

/**
 * Finds same-brand cross-platform sibling uploads of the same master work:
 * 1) Directly linked through the same `reconciledSchedules.reconciled[scheduleId]` record;
 * 2) Same brand on another platform within ±3 days whose normalized title matches strongly.
 */
export function findCrossPlatformSiblings(
  work: ReviewWorkItem,
  allWorks: ReviewWorkItem[],
  snapshot: WorkspaceSnapshotDto | null,
): CrossPlatformSibling[] {
  const byRawIdAndPlat = new Map<string, ReviewWorkItem>();
  const byRawId = new Map<string, ReviewWorkItem[]>();
  for (const w of allWorks) {
    byRawIdAndPlat.set(`${w.platform}::${w.rawWorkId}`, w);
    const list = byRawId.get(w.rawWorkId) ?? [];
    list.push(w);
    byRawId.set(w.rawWorkId, list);
  }

  const matched = new Map<string, { item: ReviewWorkItem; source: 'schedule' | 'title' }>();

  // 1. Reconciled schedules match
  const curBrand = work.brand.trim();
  const reconciled = snapshot?.reconciledSchedules?.reconciled ?? {};
  for (const platMap of Object.values(reconciled)) {
    const entries = Object.entries(platMap ?? {});
    const containsCurrent = entries.some(
      ([platKey, v]) =>
        v.workId === work.rawWorkId &&
        normalizePlatformName(platKey) === work.platform &&
        (!v.accountId || v.accountId === work.accountId),
    );
    if (!containsCurrent) continue;
    for (const [platKey, view] of entries) {
      if (view.workId === work.rawWorkId && (!view.accountId || view.accountId === work.accountId)) {
        continue;
      }
      const normPlat = normalizePlatformName(platKey);
      const candidate =
        (view.accountId
          ? allWorks.find(
              (w) => w.accountId === view.accountId && w.rawWorkId === view.workId,
            )
          : undefined) ??
        byRawIdAndPlat.get(`${normPlat}::${view.workId}`) ??
        byRawId.get(view.workId)?.find((w) => w.id !== work.id && w.platform === normPlat);
      if (
        candidate &&
        candidate.id !== work.id &&
        (!curBrand || candidate.brand.trim() === curBrand) &&
        !matched.has(candidate.id)
      ) {
        matched.set(candidate.id, { item: candidate, source: 'schedule' });
      }
    }
  }

  // 2. Normalized title match on same brand across different platforms within ±3 days
  const curNorm = normalizeTitleForSiblingMatch(work.title);
  if (curNorm.length >= 4 && work.brand.trim()) {
    for (const candidate of allWorks) {
      if (
        candidate.id === work.id ||
        candidate.platform === work.platform ||
        candidate.brand.trim() !== work.brand.trim() ||
        matched.has(candidate.id)
      ) {
        continue;
      }
      const dayDiff = civilDayDiffAbs(work.publishedDay, candidate.publishedDay);
      if (dayDiff === null || dayDiff > 3) continue;
      const candNorm = normalizeTitleForSiblingMatch(candidate.title);
      if (candNorm.length < 4) continue;
      const minLen = Math.min(curNorm.length, candNorm.length);
      const exactOrContained =
        curNorm === candNorm ||
        (minLen >= 6 && (curNorm.includes(candNorm) || candNorm.includes(curNorm)));
      if (exactOrContained || bigramDiceSimilarity(curNorm, candNorm) >= 0.72) {
        matched.set(candidate.id, { item: candidate, source: 'title' });
      }
    }
  }

  return Array.from(matched.values())
    .map(({ item, source }) => {
      const pace = computeReviewPace(item, allWorks);
      return {
        workId: item.id,
        rawWorkId: item.rawWorkId,
        platform: item.platform,
        accountName: item.accountName,
        title: item.title,
        basis: item.basis,
        basisValue: item.basisValue,
        paceLabel: pace?.label ?? null,
        paceTone: pace?.tone ?? null,
        matchSource: source,
      };
    })
    .sort((a, b) => (b.basisValue ?? -1) - (a.basisValue ?? -1));
}

export function formatWorkTimeHHmm(iso: string | null): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

export interface GoldenRadarItem {
  accountId: string;
  workId: string;
  brand: string;
  platform: string;
  title: string;
  ageHours: number;
  ageLabel: string;
  peerCount: number;
  viewsPercentile: number;
  engagementPercentile: number | null;
  pillText: string;
  quadrantHint: string | null;
  isHotWinner: boolean;
}

export interface WinRateSummary {
  wins: number;
  total: number;
  winRate: number;
}

export interface HookBenchmarkWinRatesResult {
  hookWinRates: Record<string, WinRateSummary>;
  benchmarkWinRates: Record<string, WinRateSummary>;
}

function workEngagementRate(w: {
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  collects: number | null;
}): number | null {
  if (w.views === null || !Number.isFinite(w.views) || w.views <= 0) return null;
  const totalEng =
    (w.likes ?? 0) + (w.comments ?? 0) + (w.shares ?? 0) + (w.collects ?? 0);
  return totalEng / w.views;
}

function percentileBeat(own: number, peerValues: number[]): number {
  if (peerValues.length === 0) return 0;
  let beat = 0;
  for (const v of peerValues) {
    if (own >= v) beat += 1;
  }
  return Math.round((beat / peerValues.length) * 100);
}

function formatRadarAgeLabel(ageHours: number): string {
  if (ageHours < 1) {
    return `${Math.max(1, Math.round(ageHours * 60))}min`;
  }
  if (ageHours < 3) {
    return `${Math.round(ageHours * 60)}min`;
  }
  return `${Math.round(ageHours)}h`;
}

export function computeGoldenRadarItems(
  snapshot: WorkspaceSnapshotDto | null,
  brandFilter: string | null = null,
  nowMs: number = Date.now(),
): GoldenRadarItem[] {
  if (!snapshot) return [];
  const accountById = new Map(snapshot.accounts.map((a) => [a.id, a]));
  const out: GoldenRadarItem[] = [];

  for (const [accountId, rawWorks] of Object.entries(snapshot.followerWorks ?? {})) {
    const acc = accountById.get(accountId);
    if (!acc || !acc.enabled) continue;
    if (brandFilter && acc.brand.trim() !== brandFilter.trim()) continue;
    const works = (rawWorks ?? []).filter((w) => {
      if (!w.publishedAt) return false;
      const ms = Date.parse(w.publishedAt);
      return Number.isFinite(ms);
    });
    if (works.length < 5) continue;

    const sortedByTime = [...works].sort(
      (a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!),
    );
    for (const work of sortedByTime) {
      const pubMs = Date.parse(work.publishedAt!);
      const ageHours = (nowMs - pubMs) / 3_600_000;
      if (ageHours < 0 || ageHours >= 48) continue;

      const ownPrimary =
        work.views !== null && Number.isFinite(work.views)
          ? work.views
          : work.likes !== null && Number.isFinite(work.likes)
            ? work.likes
            : null;
      if (ownPrimary === null) continue;

      const peers = sortedByTime
        .filter((other) => other.id !== work.id)
        .slice(0, 10);
      if (peers.length < 4) continue;

      const peerPrimaries = peers
        .map((p) => (work.views !== null ? p.views : p.likes))
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (peerPrimaries.length < 4) continue;

      const viewsPercentile = percentileBeat(ownPrimary, peerPrimaries);
      const ownEng = workEngagementRate(work);
      const peerEngs = peers
        .map(workEngagementRate)
        .filter((v): v is number => v !== null);
      const engagementPercentile =
        ownEng !== null && peerEngs.length >= 4
          ? percentileBeat(ownEng, peerEngs)
          : null;

      let quadrantHint: string | null = null;
      if (
        viewsPercentile <= 25 &&
        engagementPercentile !== null &&
        engagementPercentile >= 75
      ) {
        quadrantHint = '内容留存佳但包装吃亏，建议黄金窗口切换备选封面/前12字标题';
      } else if (
        viewsPercentile >= 75 &&
        engagementPercentile !== null &&
        engagementPercentile >= 75
      ) {
        quadrantHint = '双高爆发期，建议置顶引导关注并承接评论区高赞追问';
      } else if (
        viewsPercentile >= 75 &&
        engagementPercentile !== null &&
        engagementPercentile <= 25
      ) {
        quadrantHint = '曝光冲高但互动偏弱，可在置顶评论补设互动问题';
      } else if (
        viewsPercentile <= 25 &&
        engagementPercentile !== null &&
        engagementPercentile <= 25
      ) {
        quadrantHint = '点击与互动双低，建议复盘前 3 秒钩子与题材切入角度';
      }

      const ageLabel = formatRadarAgeLabel(ageHours);
      const pillText = `新片 ${ageLabel} · 跑赢本号近 ${peerPrimaries.length} 期 P${viewsPercentile}`;
      out.push({
        accountId,
        workId: work.id,
        brand: acc.brand,
        platform: normalizePlatformName(acc.platform),
        title: work.title,
        ageHours,
        ageLabel,
        peerCount: peerPrimaries.length,
        viewsPercentile,
        engagementPercentile,
        pillText,
        quadrantHint,
        isHotWinner: viewsPercentile >= 75,
      });
    }
  }

  return out.sort(
    (a, b) =>
      b.viewsPercentile - a.viewsPercentile || a.ageHours - b.ageHours,
  );
}

export function computeHookAndBenchmarkWinRates(
  snapshot: WorkspaceSnapshotDto | null,
  nowMs: number = Date.now(),
): HookBenchmarkWinRatesResult {
  const hookWinRates: Record<string, WinRateSummary> = {};
  const benchmarkWinRates: Record<string, WinRateSummary> = {};
  if (!snapshot) return { hookWinRates, benchmarkWinRates };

  const reconciled = snapshot.reconciledSchedules?.reconciled ?? {};
  const accountSortedWorks = new Map<string, Array<{ id: string; metric: number; pubMs: number }>>();
  for (const [accountId, works] of Object.entries(snapshot.followerWorks ?? {})) {
    const valid = (works ?? [])
      .filter((w) => w.publishedAt && Number.isFinite(Date.parse(w.publishedAt)))
      .map((w) => ({
        id: w.id,
        metric: w.views ?? w.likes ?? -1,
        pubMs: Date.parse(w.publishedAt!),
      }))
      .filter((w) => w.metric >= 0)
      .sort((a, b) => b.pubMs - a.pubMs);
    accountSortedWorks.set(accountId, valid);
  }

  const recordOutcome = (
    target: Record<string, WinRateSummary>,
    key: string,
    isWin: boolean,
  ) => {
    const prev = target[key] ?? { wins: 0, total: 0, winRate: 0 };
    const wins = prev.wins + (isWin ? 1 : 0);
    const total = prev.total + 1;
    target[key] = { wins, total, winRate: wins / total };
  };

  for (const sched of snapshot.publishSchedules ?? []) {
    const arch = sched.hookArchetype?.trim() || '';
    const benchId = sched.benchmarkVideoId?.trim() || '';
    if (!arch && !benchId) continue;

    const platMap = reconciled[sched.id];
    if (!platMap) continue;

    for (const pw of Object.values(platMap)) {
      if (!pw.publishedAt) continue;
      const pubMs = Date.parse(pw.publishedAt);
      if (!Number.isFinite(pubMs) || nowMs - pubMs < 48 * 3_600_000) continue;

      const ownMetric = pw.views ?? pw.likes ?? null;
      if (ownMetric === null) continue;
      const peers = (accountSortedWorks.get(pw.accountId) ?? [])
        .filter((item) => item.id !== pw.workId && item.id !== pw.id)
        .slice(0, 10)
        .map((item) => item.metric);
      if (peers.length < 4) continue;

      const pct = percentileBeat(ownMetric, peers);
      const isWin = pct >= 75;
      if (arch) recordOutcome(hookWinRates, arch, isWin);
      if (benchId) recordOutcome(benchmarkWinRates, benchId, isWin);
    }
  }

  return { hookWinRates, benchmarkWinRates };
}

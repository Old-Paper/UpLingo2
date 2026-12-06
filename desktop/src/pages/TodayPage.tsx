import { useEffect, useMemo, useRef, useState } from 'react';
import {
  checkLocalEnvironment,
  refreshAllAccounts,
  subscribeRefreshProgress,
  type GatewayRefreshProgressEvent,
  type LocalEnvironmentReportDto,
  type RefreshMode,
} from '../api';
import { sidecarCollect } from '../api/sidecar';
import { createPreloadableLazy } from '../hooks/usePreloadableLazy';
import {
  addDaysToCivilDay,
  buildPublishedWorks,
  computeBrandTodayFollowersSummary,
  computeFollowerMilestone,
  computeFollowerTrend,
  computeSystemHealth,
  formatHeaderDate,
  formatHeroFollowers,
  formatMonthDay,
  formatUpdateTimeLabel,
  getLocalTodayDay,
} from '../domain/followerTrends';
import { computeGoldenRadarItems } from '../domain/workReview';
import { FollowerGrowthChart } from '../components/today/FollowerGrowthChart';
import { FollowerMilestoneBar } from '../components/today/FollowerMilestoneBar';
import { PlatformCardGrid } from '../components/today/PlatformCardGrid';
import { RecentWorksGrid } from '../components/today/RecentWorksGrid';
import { SystemHealthBar } from '../components/today/SystemHealthBar';

const todayShareCardLazy = createPreloadableLazy(() =>
  import('../components/today/TodayShareCardModal').then((m) => m.TodayShareCardModal),
);
const LazyTodayShareCardModal = todayShareCardLazy.Component;
import {
  API_SUPPORTED_PLATFORMS,
  NO_PUBLIC_VIEWS_PLATFORMS,
  ConfettiBurst,
  CreatorAvatar,
  DeltaBadge,
  KeySetupPrompt,
  LineArtEmptyState,
  PlatformLogo,
  SketchButton,
  SketchCard,
  TabularNumber,
  formatCompactNumber,
  normalizePlatformName,
  resolveBrandAvatarUrl,
} from '../components/sketchbook';
import { useNavigation } from '../state/navigation';
import { useUiPreferences } from '../state/preferences';
import { useWorkspace } from '../state/workspace';
import { REFRESH_REQUEST_EVENT } from '../hooks/useDesktopWindowPolish';

let cachedEnvReport: LocalEnvironmentReportDto | null = null;

export const OPEN_SHARE_CARD_EVENT = 'inchwise:open-share-card';
const DISMISSED_GOLDEN_RADAR_KEY = 'inchwise.ui.dismissedGoldenRadarKeys';
const MAX_DISMISSED_GOLDEN_RADAR_KEYS = 50;

function readDismissedGoldenRadarKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_GOLDEN_RADAR_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(-MAX_DISMISSED_GOLDEN_RADAR_KEYS)
      : [];
  } catch {
    return [];
  }
}

function writeDismissedGoldenRadarKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(
      DISMISSED_GOLDEN_RADAR_KEY,
      JSON.stringify(keys.slice(-MAX_DISMISSED_GOLDEN_RADAR_KEYS)),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function resetTodayEnvCacheForTest(): void {
  cachedEnvReport = null;
}

interface BrandRosterItem {
  brand: string;
  avatarUrl: string | null;
  platforms: string[];
  totalFollowers: number;
  hasFollowers: boolean;
  todayDelta: number | null;
}

export function TodayPage() {
  const { snapshot, isTauri, isDemoMode, refreshSnapshot, enterDemoMode } = useWorkspace();
  const {
    globalBrand,
    setGlobalBrand,
    navigateTo,
    pendingOpenShareCard,
    clearPendingOpenShareCard,
  } = useNavigation();
  const { preferences, updatePreferences, toggleHiddenPlatform } = useUiPreferences();

  const [todayDay, setTodayDay] = useState<string>(() => getLocalTodayDay());
  const [headerDateText, setHeaderDateText] = useState<string>(() => formatHeaderDate());
  const [envReport, setEnvReport] = useState<LocalEnvironmentReportDto | null>(cachedEnvReport);
  const [hoveredPlatform, setHoveredPlatform] = useState<string | null>(null);
  const [pinnedPlatform, setPinnedPlatform] = useState<string | null>(null);
  const [dismissedRadarKeys, setDismissedRadarKeys] = useState<string[]>(() =>
    readDismissedGoldenRadarKeys(),
  );

  const [refreshing, setRefreshing] = useState(false);
  const [browserCollecting, setBrowserCollecting] = useState(false);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<GatewayRefreshProgressEvent | null>(
    null,
  );
  const [refreshSummary, setRefreshSummary] = useState<string | null>(null);
  const [refreshErrors, setRefreshErrors] = useState<string[]>([]);
  const [refreshWarnings, setRefreshWarnings] = useState<string[]>([]);
  const [failedPlatforms, setFailedPlatforms] = useState<Set<string>>(() => new Set());
  const [showBrowserLoginShortcut, setShowBrowserLoginShortcut] = useState(false);
  const [confettiKey, setConfettiKey] = useState(0);
  const [shareCardOpen, setShareCardOpen] = useState(false);
  const mountedRef = useRef(true);
  const refreshMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const syncDate = () => {
      const nextDay = getLocalTodayDay();
      setTodayDay((prev) => (prev === nextDay ? prev : nextDay));
      setHeaderDateText(formatHeaderDate());
    };
    window.addEventListener('focus', syncDate);
    const timer = window.setInterval(syncDate, 60_000);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('focus', syncDate);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!refreshMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        refreshMenuRef.current &&
        e.target instanceof Node &&
        !refreshMenuRef.current.contains(e.target)
      ) {
        setRefreshMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRefreshMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [refreshMenuOpen]);

  useEffect(() => {
    if (cachedEnvReport) return;
    let cancelled = false;
    void checkLocalEnvironment()
      .then((report) => {
        cachedEnvReport = report;
        if (!cancelled && mountedRef.current) {
          setEnvReport(report);
        }
      })
      .catch(() => {
        // Non-blocking in Today view
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const creds = snapshot?.credentialsStatus;
  const gatewayConfigured = Boolean(creds?.monid.configured || creds?.tikhub.configured);
  const accounts = snapshot?.accounts ?? [];
  const bindings = snapshot?.platformBindings ?? {};
  const worksFetchedDays = snapshot?.worksFetchedDays ?? {};

  const accountById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );

  const eligibleBoundAccounts = useMemo(
    () =>
      accounts.filter((a) => {
        const plat = normalizePlatformName(a.platform);
        return a.enabled && Boolean(bindings[a.id]) && API_SUPPORTED_PLATFORMS.has(plat);
      }),
    [accounts, bindings],
  );

  const allWorksFetchedToday = useMemo(
    () =>
      eligibleBoundAccounts.length > 0 &&
      eligibleBoundAccounts.every((a) => worksFetchedDays[a.id] === todayDay),
    [eligibleBoundAccounts, worksFetchedDays, todayDay],
  );

  const works = useMemo(() => buildPublishedWorks(snapshot), [snapshot]);

  useEffect(() => {
    const onOpenShareCard = () => {
      setShareCardOpen(true);
    };
    window.addEventListener(OPEN_SHARE_CARD_EVENT, onOpenShareCard);
    return () => {
      window.removeEventListener(OPEN_SHARE_CARD_EVENT, onOpenShareCard);
    };
  }, []);

  useEffect(() => {
    if (!pendingOpenShareCard) return;
    setShareCardOpen(true);
    clearPendingOpenShareCard();
  }, [pendingOpenShareCard, clearPendingOpenShareCard]);

  const goldenRadarTop = useMemo(() => {
    const dismissedSet = new Set(dismissedRadarKeys);
    const items = computeGoldenRadarItems(snapshot, globalBrand).filter(
      (item) => !dismissedSet.has(`${item.accountId}:${item.workId}`),
    );
    return items[0] ?? null;
  }, [snapshot, globalBrand, dismissedRadarKeys]);

  const dismissGoldenRadarItem = (accountId: string, workId: string) => {
    const key = `${accountId}:${workId}`;
    setDismissedRadarKeys((prev) => {
      if (prev.includes(key)) return prev;
      const next = [...prev, key].slice(-MAX_DISMISSED_GOLDEN_RADAR_KEYS);
      writeDismissedGoldenRadarKeys(next);
      return next;
    });
  };

  const topWorkForShare = useMemo(() => {
    const brandFilter = globalBrand?.trim() || null;
    const platFilter = preferences.todayChartPlatform
      ? normalizePlatformName(preferences.todayChartPlatform)
      : null;
    const hiddenSet = new Set(
      (preferences.hiddenPlatforms ?? []).map((p) => normalizePlatformName(p)),
    );
    const scoped = works.filter((w) => {
      const normPlat = normalizePlatformName(w.platform);
      if (brandFilter && w.brand.trim() !== brandFilter) return false;
      if (platFilter && normPlat !== platFilter) return false;
      if (!platFilter && hiddenSet.has(normPlat)) return false;
      return true;
    });
    if (scoped.length === 0) return null;

    const cutoff30 = addDaysToCivilDay(todayDay, -29);
    const inLast30 = scoped.filter(
      (w) => w.publishedDay !== null && w.publishedDay >= cutoff30 && w.publishedDay <= todayDay,
    );
    const isWithin30Days = inLast30.length > 0;
    const pool = isWithin30Days ? inLast30 : scoped;
    const scoreWork = (w: (typeof pool)[number]): number => {
      const plat = normalizePlatformName(w.platform);
      if (!NO_PUBLIC_VIEWS_PLATFORMS.has(plat) && w.views !== null && w.views > 0) {
        return w.views;
      }
      if (w.likes !== null && w.likes > 0) {
        return w.likes;
      }
      return !NO_PUBLIC_VIEWS_PLATFORMS.has(plat) ? (w.views ?? -1) : -1;
    };

    let best = pool[0];
    let bestScore = scoreWork(best);
    for (let i = 1; i < pool.length; i++) {
      const candidate = pool[i];
      const s = scoreWork(candidate);
      if (s > bestScore) {
        best = candidate;
        bestScore = s;
      }
    }
    return { work: best, isWithin30Days };
  }, [
    works,
    globalBrand,
    preferences.todayChartPlatform,
    preferences.hiddenPlatforms,
    todayDay,
  ]);

  const trend90 = useMemo(
    () =>
      computeFollowerTrend(snapshot, {
        days: 90,
        brand: globalBrand,
        platform: preferences.todayChartPlatform,
        hiddenPlatforms: preferences.hiddenPlatforms,
        today: todayDay,
      }),
    [
      snapshot,
      globalBrand,
      preferences.todayChartPlatform,
      preferences.hiddenPlatforms,
      todayDay,
    ],
  );

  const trend = useMemo(
    () =>
      preferences.todayPeriodDays === 90
        ? trend90
        : computeFollowerTrend(snapshot, {
            days: preferences.todayPeriodDays,
            brand: globalBrand,
            platform: preferences.todayChartPlatform,
            hiddenPlatforms: preferences.hiddenPlatforms,
            today: todayDay,
          }),
    [
      snapshot,
      trend90,
      preferences.todayPeriodDays,
      globalBrand,
      preferences.todayChartPlatform,
      preferences.hiddenPlatforms,
      todayDay,
    ],
  );

  // Build A1 Brand Identity Cards across all enabled accounts using shared computeBrandTodayFollowersSummary
  const brandRoster = useMemo<BrandRosterItem[]>(() => {
    const brandOrder: string[] = [];
    const accountsByBrand = new Map<string, typeof accounts>();
    for (const acc of accounts) {
      if (!acc.enabled) continue;
      const b = acc.brand.trim();
      if (!b) continue;
      let list = accountsByBrand.get(b);
      if (!list) {
        list = [];
        accountsByBrand.set(b, list);
        brandOrder.push(b);
      }
      list.push(acc);
    }

    return brandOrder.map((brand) => {
      const brandAccs = accountsByBrand.get(brand) ?? [];
      const platforms: string[] = [];
      const platSeen = new Set<string>();
      for (const acc of brandAccs) {
        const plat = normalizePlatformName(acc.platform);
        if (!platSeen.has(plat)) {
          platSeen.add(plat);
          platforms.push(plat);
        }
      }
      const summary = computeBrandTodayFollowersSummary(
        accounts,
        snapshot?.accountSnapshots,
        brand,
        todayDay,
      );
      return {
        brand,
        avatarUrl: resolveBrandAvatarUrl(accounts, brand),
        platforms,
        totalFollowers: summary.totalFollowers,
        hasFollowers: summary.hasFollowers,
        todayDelta: summary.todayDelta,
      };
    });
  }, [accounts, snapshot?.accountSnapshots, todayDay]);

  // Auto-reset persisted platform filter if selected platform is no longer visible
  useEffect(() => {
    if (!snapshot) return;
    if (
      preferences.todayChartPlatform &&
      !trend.visiblePlatforms.includes(normalizePlatformName(preferences.todayChartPlatform))
    ) {
      updatePreferences({ todayChartPlatform: null });
    }
  }, [
    snapshot,
    preferences.todayChartPlatform,
    trend.visiblePlatforms,
    updatePreferences,
  ]);

  const milestone = useMemo(() => computeFollowerMilestone(trend90), [trend90]);
  const healthSignals = useMemo(
    () => computeSystemHealth(snapshot, envReport, todayDay),
    [snapshot, envReport, todayDay],
  );

  // Single-line trend insight
  const singleLineInsight = useMemo(() => {
    const parts: string[] = [];

    let bestAcc: { platform: string; name: string; gain: number } | null = null;
    for (const s of trend.platformSeries) {
      for (const acc of s.accounts) {
        if (acc.periodDelta !== null && acc.periodDelta > 0) {
          if (!bestAcc || acc.periodDelta > bestAcc.gain) {
            bestAcc = {
              platform: s.platform,
              name: acc.account.displayName,
              gain: acc.periodDelta,
            };
          }
        }
      }
    }
    if (bestAcc) {
      parts.push(
        `涨得最多：${bestAcc.platform} · ${bestAcc.name} +${formatCompactNumber(bestAcc.gain)}`,
      );
    }

    const scopedIds = new Set(trend.filteredAccounts.map((a) => a.id));
    const dateSet = new Set(trend.displayedDates);
    let bestWork: { title: string; views: number } | null = null;
    for (const w of works) {
      if (
        scopedIds.has(w.accountId) &&
        w.publishedDay &&
        dateSet.has(w.publishedDay) &&
        w.views !== null &&
        w.views > 0
      ) {
        if (!bestWork || w.views > bestWork.views) {
          bestWork = { title: w.title, views: w.views };
        }
      }
    }
    if (bestWork) {
      const shortTitle =
        bestWork.title.length > 16 ? `${bestWork.title.slice(0, 16)}…` : bestWork.title;
      parts.push(`播放最高：「${shortTitle}」${formatCompactNumber(bestWork.views)}`);
    }

    if (parts.length > 0) {
      return parts.join('　·　');
    }
    const hasAnySeries = trend.platformSeries.some(
      (s) => s.periodDelta !== null || s.rangeGain !== null,
    );
    return hasAnySeries
      ? '这段时间粉丝没有明显变化'
      : '再记录一天，就能看到每个平台涨了多少';
  }, [trend, works]);

  const formatAccountErrorLabel = (accId: string): string => {
    const acc = accountById.get(accId);
    if (!acc) return accId;
    const plat = normalizePlatformName(acc.platform);
    const brand = acc.brand.trim();
    const display = acc.displayName.trim();
    if (brand && display && display !== brand && display !== plat) {
      return `${brand} · ${plat} (${display})`;
    }
    return brand ? `${brand} · ${plat}` : `${plat} · ${display || accId}`;
  };

  const handleRefreshAll = async (mode: RefreshMode = 'smart') => {
    if (refreshing || browserCollecting || !gatewayConfigured || eligibleBoundAccounts.length === 0) {
      return;
    }
    setRefreshMenuOpen(false);
    setRefreshing(true);
    setRefreshSummary(null);
    setRefreshErrors([]);
    setRefreshWarnings([]);
    setFailedPlatforms(new Set());
    setShowBrowserLoginShortcut(false);
    setRefreshProgress(null);

    let unlisten: (() => void) | undefined;
    try {
      unlisten = await subscribeRefreshProgress((ev) => {
        if (mountedRef.current) {
          setRefreshProgress(ev);
        }
      });
      const res = await refreshAllAccounts(mode);
      if (!mountedRef.current) return;
      const errEntries = Object.entries(res.errors ?? {}).map(
        ([accId, msg]) => `${formatAccountErrorLabel(accId)}：${msg}`,
      );
      const nextFailedPlats = new Set<string>();
      for (const accId of Object.keys(res.errors ?? {})) {
        const acc = accountById.get(accId);
        if (acc) nextFailedPlats.add(normalizePlatformName(acc.platform));
      }
      setFailedPlatforms(nextFailedPlats);
      const warnEntries = (res.results ?? [])
        .filter((r) => Boolean(r.warning))
        .map((r) => `${formatAccountErrorLabel(r.accountId)}：${r.warning}`);
      setRefreshErrors(errEntries);
      setRefreshWarnings(warnEntries);

      const skippedWorksCount = (res.results ?? []).filter((r) => r.skippedWorksToday).length;
      const fetchedWorksCount = (res.results ?? []).filter((r) => r.worksFetched).length;

      if (errEntries.length > 0) {
        setRefreshSummary(`已更新 ${res.updatedCount} 个账号，${errEntries.length} 个账号刷新异常`);
      } else if (mode === 'followersOnly') {
        setRefreshSummary(`已更新 ${res.updatedCount} 个账号的最新粉丝数（已跳过作品拉取）`);
      } else if (skippedWorksCount > 0 && fetchedWorksCount === 0) {
        setRefreshSummary(
          `已更新 ${res.updatedCount} 个账号的最新粉丝数（今日作品已最新，已自动跳过作品拉取）`,
        );
      } else if (skippedWorksCount > 0 && fetchedWorksCount > 0) {
        setRefreshSummary(
          `已更新 ${res.updatedCount} 个账号（${fetchedWorksCount} 个同步作品与封面，${skippedWorksCount} 个仅刷粉丝）`,
        );
      } else {
        setRefreshSummary(`已同步 ${res.updatedCount} 个账号的最新粉丝与作品`);
      }

      if (res.updatedCount > 0 && errEntries.length === 0) {
        setConfettiKey((k) => k + 1);
      }
      await refreshSnapshot();
    } catch (err) {
      if (mountedRef.current) {
        setRefreshErrors([err instanceof Error ? err.message : String(err)]);
      }
    } finally {
      unlisten?.();
      if (mountedRef.current) {
        setRefreshing(false);
        setRefreshProgress(null);
      }
    }
  };

  const handleBrowserCollect = async () => {
    if (browserCollecting || refreshing || accounts.length === 0) return;
    setRefreshMenuOpen(false);
    setBrowserCollecting(true);
    setRefreshSummary(null);
    setRefreshErrors([]);
    setRefreshWarnings([]);
    setFailedPlatforms(new Set());
    setShowBrowserLoginShortcut(false);

    try {
      const targetBrand = globalBrand ?? null;
      const res = await sidecarCollect(targetBrand ? { brand: targetBrand } : {});
      if (!mountedRef.current) return;
      if (res.problems.length > 0) {
        setRefreshErrors(res.problems);
        setShowBrowserLoginShortcut(true);
      }
      setRefreshSummary(res.summary || '已通过登录账号同步完成');
      if (res.ok && res.problems.length === 0) {
        setConfettiKey((k) => k + 1);
      }
      await refreshSnapshot();
    } catch (err) {
      if (mountedRef.current) {
        setRefreshErrors([err instanceof Error ? err.message : String(err)]);
        setShowBrowserLoginShortcut(true);
      }
    } finally {
      if (mountedRef.current) {
        setBrowserCollecting(false);
      }
    }
  };

  const refreshRef = useRef<() => void>(() => {});
  refreshRef.current = () => {
    if (!refreshing && !browserCollecting && gatewayConfigured && eligibleBoundAccounts.length > 0) {
      void handleRefreshAll('smart');
    } else {
      void refreshSnapshot();
    }
  };

  useEffect(() => {
    const onRefreshReq = (ev: Event) => {
      ev.preventDefault();
      refreshRef.current();
    };
    window.addEventListener(REFRESH_REQUEST_EVENT, onRefreshReq);
    return () => window.removeEventListener(REFRESH_REQUEST_EVENT, onRefreshReq);
  }, []);

  const heroPeriodDelta =
    trend.periodDelta ??
    trend.continuousPeriodDelta ??
    trend.rangeGain?.value ??
    trend.continuousRangeGain?.value ??
    null;
  const heroPeriodPrefix =
    trend.periodDelta !== null || trend.continuousPeriodDelta !== null
      ? `近 ${preferences.todayPeriodDays} 天 `
      : trend.rangeGain
        ? `自 ${formatMonthDay(trend.rangeGain.fromDay)} `
        : trend.continuousRangeGain
          ? `自 ${formatMonthDay(trend.continuousRangeGain.fromDay)} `
          : `近 ${preferences.todayPeriodDays} 天 `;
  const heroTodayDelta = trend.todayDelta ?? trend.continuousTodayDelta;

  const highlightedPlatform =
    hoveredPlatform ?? pinnedPlatform ?? preferences.todayChartPlatform ?? null;
  const heroTotalText = formatHeroFollowers(trend.currentFollowers);

  const toggleBrandFilter = (brand: string) => {
    if (brandRoster.length < 2) {
      navigateTo({ tab: 'accounts', selectedBrand: brand });
      return;
    }
    const next = globalBrand === brand ? null : brand;
    setGlobalBrand(next);
  };

  return (
    <section
      aria-labelledby="today-page-title"
      className="sketch-today-section"
    >
      {/* Compact Header: Title + inline date + quiet health signals + browser sync + smart split refresh */}
      <header className="sketch-page-header sketch-today-header">
        <div className="sketch-today-header-left">
          <div className="sketch-today-title-row">
            <h1 id="today-page-title" className="sketch-page-title">
              今天
            </h1>
            <span
              className="sketch-today-date"
              data-testid="today-date-label"
            >
              {headerDateText}
              {trend.platformSeries.length > 0
                ? (() => {
                    const latestTs = trend.platformSeries.reduce<string | null>(
                      (best, s) =>
                        s.latestCapturedAt && (!best || s.latestCapturedAt > best)
                          ? s.latestCapturedAt
                          : best,
                      null,
                    );
                    const lbl = formatUpdateTimeLabel(latestTs, todayDay);
                    return lbl ? ` · ${lbl}` : '';
                  })()
                : ''}
            </span>
            <SystemHealthBar signals={healthSignals} onNavigate={navigateTo} />
            <span
              className={isTauri ? 'visually-hidden' : 'sketch-runtime-pill'}
              title={
                isTauri
                  ? undefined
                  : '当前处于独立 Web 预览环境（内存模拟工作区），未连接 Tauri 原生宿主。'
              }
              data-testid="runtime-status"
            >
              {isTauri ? (
                `Tauri 原生宿主已连接 · state.json v2 (rev ${snapshot?.revision ?? 0})`
              ) : (
                <>
                  <span aria-hidden="true">Web 预览环境</span>
                  <span className="visually-hidden">
                    当前处于独立 Web 预览环境（内存模拟工作区），未连接 Tauri 原生宿主。
                  </span>
                </>
              )}
            </span>
          </div>
        </div>

        <div className="sketch-today-header-actions" ref={refreshMenuRef}>
          {accounts.length > 0 ? (
            <>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => setShareCardOpen(true)}
                title="生成今日创作者增长战报卡片（支持复制文字与导出高清 PNG）"
                data-testid="today-share-card-btn"
              >
                生成战报
              </SketchButton>
              <div className="sketch-split-refresh-wrap">
            <div className="sketch-split-refresh">
              <button
                type="button"
                className="sketch-split-refresh-main"
                onClick={() => void handleRefreshAll('smart')}
                disabled={
                  refreshing ||
                  browserCollecting ||
                  !gatewayConfigured ||
                  eligibleBoundAccounts.length === 0
                }
                title={
                  !gatewayConfigured
                    ? '请先配置 Monid 或 TikHub 密钥（可点右侧下拉改用登录浏览器同步）'
                    : eligibleBoundAccounts.length === 0
                      ? '暂无已绑定且启用网关同步的账号'
                      : allWorksFetchedToday
                        ? `今日作品已拉取，本次仅刷 ${eligibleBoundAccounts.length} 个账号粉丝数（省额度）`
                        : `今日首刷：同步 ${eligibleBoundAccounts.length} 个账号粉丝与近期作品，同日再次刷新将自动仅刷粉丝`
                }
                data-testid="today-refresh-all-btn"
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                  className={refreshing || browserCollecting ? 'sketch-spin-icon' : undefined}
                >
                  <path
                    d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3M13.2 2.8v2.7h-2.7"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>
                  {browserCollecting ? '采集中…' : refreshing ? '同步中…' : '智能同步'}
                </span>
                {!refreshing && !browserCollecting && allWorksFetchedToday ? (
                  <span className="sketch-split-refresh-hint">仅刷粉丝</span>
                ) : null}
              </button>
              <button
                type="button"
                className="sketch-split-refresh-caret"
                aria-label="选择同步方式"
                aria-haspopup="menu"
                aria-expanded={refreshMenuOpen}
                disabled={refreshing || browserCollecting || accounts.length === 0}
                onClick={() => setRefreshMenuOpen((prev) => !prev)}
                data-testid="today-refresh-menu-btn"
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 12 12"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M2.75 4.5L6 7.75L9.25 4.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>

            <ConfettiBurst burstKey={confettiKey} onDone={() => setConfettiKey(0)} />

            {refreshMenuOpen ? (
              <div
                className="sketch-refresh-menu"
                role="menu"
                aria-label="刷新模式"
                data-testid="today-refresh-menu"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  disabled={!gatewayConfigured || eligibleBoundAccounts.length === 0}
                  onClick={() => void handleRefreshAll('smart')}
                  data-testid="refresh-mode-smart"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>智能同步（默认）</span>
                    <span className="sketch-refresh-menu-tag">
                      {allWorksFetchedToday ? '本次仅刷粉丝' : '首刷含作品'}
                    </span>
                  </span>
                  <span className="sketch-refresh-menu-desc">
                    每天首次连作品与封面一起拉；今天作品已拉完后自动只刷粉丝数
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  disabled={!gatewayConfigured || eligibleBoundAccounts.length === 0}
                  onClick={() => void handleRefreshAll('followersOnly')}
                  data-testid="refresh-mode-followers"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>仅刷粉丝数</span>
                    <span className="sketch-refresh-menu-tag tabular-nums">
                      约 {eligibleBoundAccounts.length} 次请求
                    </span>
                  </span>
                  <span className="sketch-refresh-menu-desc">
                    跳过作品列表，快速更新全部已绑定账号今日粉丝快照
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  disabled={!gatewayConfigured || eligibleBoundAccounts.length === 0}
                  onClick={() => void handleRefreshAll('forceWithWorks')}
                  data-testid="refresh-mode-works"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>强制重拉作品与封面</span>
                    <span className="sketch-refresh-menu-tag">刚发视频用</span>
                  </span>
                  <span className="sketch-refresh-menu-desc">
                    重新拉取最新作品列表、播放点赞数据并补齐封面缓存
                  </span>
                </button>
                <div className="sketch-refresh-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  onClick={() => void handleBrowserCollect()}
                  data-testid="today-browser-collect-btn"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>用登录浏览器同步</span>
                    <span className="sketch-refresh-menu-tag">免 API 额度</span>
                  </span>
                  <span className="sketch-refresh-menu-desc">
                    通过本机已登录平台窗口采集粉丝数，支持视频号等全平台
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  onClick={() => {
                    setRefreshMenuOpen(false);
                    navigateTo({ tab: 'accounts', accountsFocus: 'sidecar' });
                  }}
                  data-testid="refresh-mode-browser-login"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>管理已登录浏览器账号…</span>
                  </span>
                  <span className="sketch-refresh-menu-desc">
                    打开专用登录窗口或检查各平台登录状态
                  </span>
                </button>
              </div>
            ) : null}
          </div>
            </>
          ) : null}
        </div>
      </header>

      {/* Gateway key prompt if unconfigured */}
      {!gatewayConfigured ? <KeySetupPrompt kind="gateway" variant="banner" /> : null}

      {/* Refresh Progress & Browser Collecting Status */}
      {refreshProgress || browserCollecting ? (
        <div
          className="sketch-banner sketch-banner--info"
          role="status"
          data-testid="today-refresh-progress"
        >
          <div className="sketch-banner-body">
            <p className="sketch-banner-title">
              {browserCollecting
                ? '正在通过已登录账号采集最新粉丝数据…'
                : `正在同步：${refreshProgress?.message ?? ''}`}
            </p>
            {refreshProgress ? (
              <p className="sketch-banner-desc">
                进度 {refreshProgress.done} / {refreshProgress.total}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {refreshSummary ? (
        <div
          className={`sketch-feedback ${
            refreshErrors.length > 0 ? 'sketch-feedback--error' : 'sketch-feedback--ok'
          }`}
          role="status"
          data-testid="today-refresh-summary"
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <span>{refreshSummary}</span>
            {showBrowserLoginShortcut ? (
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => navigateTo({ tab: 'accounts', accountsFocus: 'sidecar' })}
                data-testid="today-browser-login-shortcut"
              >
                去检查/登录账号 →
              </SketchButton>
            ) : null}
          </div>
          {refreshErrors.map((errText, idx) => (
            <div key={`err-${idx}`} style={{ fontSize: '11.5px', marginTop: '4px' }}>
              · {errText}
            </div>
          ))}
          {refreshWarnings.map((warnText, idx) => (
            <div
              key={`warn-${idx}`}
              style={{
                fontSize: '11.5px',
                marginTop: '4px',
                color: 'var(--sketch-warning-amber)',
              }}
              data-testid="today-refresh-warning"
            >
              · {warnText}
            </div>
          ))}
        </div>
      ) : null}

      {accounts.length === 0 ? (
        <SketchCard variant="raised" data-testid="today-empty-slot">
          <LineArtEmptyState
            art="day"
            title="今天还没有监控账号"
            subtitle="在「账号」页添加品牌与平台账号，或配置 Monid / TikHub 密钥自动采集每日粉丝与作品表现。"
            action={{
              label: '前往账号页',
              onClick: () => navigateTo({ tab: 'accounts' }),
              prominent: true,
            }}
            secondaryAction={
              !isDemoMode
                ? {
                    label: '先看示例工作区',
                    onClick: () => void enterDemoMode(),
                    prominent: false,
                    testId: 'enter-demo-workspace-btn',
                  }
                : undefined
            }
          />
        </SketchCard>
      ) : (
        <>
          {goldenRadarTop ? (
            <div
              className="sketch-feedback"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'nowrap',
              }}
              data-testid="today-golden-radar"
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <span
                  className="sketch-chip tabular-nums"
                  style={{
                    flexShrink: 0,
                    color: goldenRadarTop.isHotWinner
                      ? 'var(--sketch-delta-up)'
                      : 'var(--sketch-ink)',
                    fontWeight: 600,
                  }}
                >
                  {goldenRadarTop.pillText}
                </span>
                <span
                  title={`《${goldenRadarTop.title}》${goldenRadarTop.quadrantHint ? ` · ${goldenRadarTop.quadrantHint}` : ''}`}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 'var(--text-secondary)',
                    color: 'var(--sketch-ink)',
                  }}
                >
                  《{goldenRadarTop.title}》
                  {goldenRadarTop.quadrantHint ? ` · ${goldenRadarTop.quadrantHint}` : ''}
                </span>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <SketchButton
                  variant="inline"
                  size="sm"
                  onClick={() =>
                    navigateTo({
                      tab: 'review',
                      selectedAccountId: goldenRadarTop.accountId,
                      selectedWorkId: goldenRadarTop.workId,
                    })
                  }
                  data-testid="today-golden-radar-review-btn"
                >
                  去复盘 →
                </SketchButton>
                <SketchButton
                  variant="inline"
                  size="sm"
                  aria-label="关闭这条新片提示"
                  title="关闭这条新片提示"
                  style={{ color: 'var(--sketch-ink-muted)', paddingInline: 6 }}
                  onClick={() =>
                    dismissGoldenRadarItem(goldenRadarTop.accountId, goldenRadarTop.workId)
                  }
                  data-testid="today-golden-radar-dismiss-btn"
                >
                  ×
                </SketchButton>
              </div>
            </div>
          ) : null}

          <div
            className="sketch-today-dashboard-stack"
            data-testid="today-follower-dashboard"
          >
            {/* Layer 1 (Top Anchor): Total KPI + Milestone on left, Scheme A1 Brand Identity Cards on right */}
            <SketchCard variant="raised" className="sketch-today-hero-card">
              <div className="sketch-today-hero-split">
                <div className="sketch-today-hero-metrics">
                  <div className="sketch-today-hero-caption">
                    <span>
                      {globalBrand
                        ? `${globalBrand} · 合计粉丝`
                        : '全平台总粉丝'}
                    </span>
                    {trend.laggingAccounts.length > 0 ? (
                      <span
                        className="sketch-today-lagging-note"
                        title={trend.laggingAccounts
                          .map(
                            (item) =>
                              `${item.account.brand}·${item.account.displayName}（${item.latestDate}）`,
                          )
                          .join('、')}
                        data-testid="lagging-accounts-hint"
                      >
                        · {trend.laggingAccounts.length} 个账号还是{' '}
                        {formatMonthDay(trend.laggingAccounts[0].latestDate)} 的数
                      </span>
                    ) : null}
                  </div>

                  <div className="sketch-today-hero-numbers">
                    <span
                      key={heroTotalText}
                      className="sketch-follower-total sketch-number-pop tabular-nums"
                      data-testid="today-hero-total"
                    >
                      {heroTotalText}
                    </span>
                    <DeltaBadge
                      delta={heroPeriodDelta}
                      prefix={heroPeriodPrefix}
                      variant="pill"
                      size="md"
                    />
                    {heroTodayDelta !== null ? (
                      <DeltaBadge
                        delta={heroTodayDelta}
                        prefix="今天 "
                        variant="pill"
                        size="md"
                      />
                    ) : null}
                  </div>

                  <div className="sketch-today-milestone-row">
                    <FollowerMilestoneBar milestone={milestone} />
                  </div>
                </div>

                {/* Scheme A1: Channel Brand Identity Cards (Avatar + Brand Name + Total + Today Delta + Platform Mini Icons) */}
                {brandRoster.length > 0 ? (
                  <div
                    className="sketch-brand-roster"
                    role="group"
                    aria-label="已添加频道"
                    data-testid="today-brand-roster"
                  >
                    {brandRoster.map((item) => {
                      const isSelected = globalBrand === item.brand;
                      return (
                        <button
                          key={item.brand}
                          type="button"
                          className="sketch-brand-id-card"
                          data-selected={isSelected ? 'true' : 'false'}
                          aria-pressed={brandRoster.length >= 2 ? isSelected : undefined}
                          title={
                            brandRoster.length >= 2
                              ? isSelected
                                ? `取消筛选「${item.brand}」，恢复全部频道`
                                : `点击仅查看「${item.brand}」`
                              : `前往账号页查看「${item.brand}」`
                          }
                          onClick={() => toggleBrandFilter(item.brand)}
                          data-testid={`today-brand-card-${item.brand}`}
                        >
                          <CreatorAvatar
                            avatarUrl={item.avatarUrl}
                            label={item.brand}
                            size={36}
                          />
                          <div className="sketch-brand-id-body">
                            <div className="sketch-brand-id-top tabular-nums">
                              <strong className="sketch-brand-id-name">{item.brand}</strong>
                              <span className="sketch-brand-id-fans">
                                <TabularNumber
                                  value={item.hasFollowers ? item.totalFollowers : null}
                                  format="compact"
                                />
                              </span>
                              {item.todayDelta !== null && item.todayDelta !== 0 ? (
                                <DeltaBadge delta={item.todayDelta} variant="inline" />
                              ) : null}
                            </div>
                            <div className="sketch-brand-id-platforms">
                              {item.platforms.slice(0, 6).map((plat) => (
                                <PlatformLogo key={plat} platform={plat} size={13} />
                              ))}
                              <span className="sketch-brand-id-plat-count tabular-nums">
                                {item.platforms.length} 平台
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className="sketch-brand-roster-add"
                      title="管理或添加新账号"
                      aria-label="管理或添加新账号"
                      onClick={() => navigateTo({ tab: 'accounts' })}
                      data-testid="today-add-account-btn"
                    >
                      +
                    </button>
                  </div>
                ) : null}
              </div>
            </SketchCard>

            {/* Layer 2 (Upper-Mid): Platform Card Grid before the Chart */}
            <PlatformCardGrid
              seriesList={trend.platformSeries}
              hiddenPlatforms={preferences.hiddenPlatforms}
              todayDay={todayDay}
              periodDays={preferences.todayPeriodDays}
              works={works}
              bindings={bindings}
              pinnedPlatform={pinnedPlatform}
              failedPlatforms={failedPlatforms}
              onPinPlatform={setPinnedPlatform}
              onHoverPlatform={setHoveredPlatform}
              onHidePlatform={(platform) => toggleHiddenPlatform(platform)}
              onShowAllHidden={() => updatePreferences({ hiddenPlatforms: [] })}
              onNavigate={navigateTo}
              onAfterRefresh={refreshSnapshot}
              onBrowserFallback={() => void handleBrowserCollect()}
            />

            {/* Layer 3 (Center Golden Position): Follower Growth Curve */}
            <SketchCard variant="raised" className="sketch-today-chart-card">
              <div className="sketch-today-chart-header">
                <div className="sketch-today-chart-title-group">
                  <h2 className="sketch-today-chart-title">粉丝增长趋势</h2>
                  <div
                    className="sketch-today-insight-line"
                    data-testid="today-single-line-insight"
                  >
                    {singleLineInsight}
                  </div>
                </div>

                {/* Filter & Chart Controls */}
                <div className="sketch-today-controls">
                  {trend.availableBrands.length >= 2 ? (
                    <select
                      className={brandRoster.length >= 2 ? 'visually-hidden' : 'sketch-select'}
                      aria-label="筛选品牌"
                      value={globalBrand ?? ''}
                      onChange={(e) => setGlobalBrand(e.target.value || null)}
                      data-testid="today-brand-filter"
                    >
                      <option value="">全部账号</option>
                      {trend.availableBrands.map((brand) => (
                        <option key={brand} value={brand}>
                          {brand}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {trend.visiblePlatforms.length >= 2 ? (
                    <select
                      className="sketch-select"
                      aria-label="筛选平台"
                      value={preferences.todayChartPlatform ?? ''}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        setPinnedPlatform(val);
                        updatePreferences({ todayChartPlatform: val });
                      }}
                      data-testid="today-platform-filter"
                    >
                      <option value="">全平台</option>
                      {trend.visiblePlatforms.map((plat) => (
                        <option key={plat} value={plat}>
                          {plat}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  <div
                    className="sketch-segmented-group"
                    role="group"
                    aria-label="图表模式"
                  >
                    <button
                      type="button"
                      className="sketch-segmented-btn"
                      aria-pressed={preferences.todayChartMode === 'gain'}
                      onClick={() => updatePreferences({ todayChartMode: 'gain' })}
                      data-testid="chart-mode-gain"
                    >
                      增量
                    </button>
                    <button
                      type="button"
                      className="sketch-segmented-btn"
                      aria-pressed={preferences.todayChartMode === 'percent'}
                      onClick={() => updatePreferences({ todayChartMode: 'percent' })}
                      data-testid="chart-mode-percent"
                    >
                      相对增速 %
                    </button>
                    <button
                      type="button"
                      className="sketch-segmented-btn"
                      aria-pressed={preferences.todayChartMode === 'total'}
                      onClick={() => updatePreferences({ todayChartMode: 'total' })}
                      data-testid="chart-mode-total"
                    >
                      总量
                    </button>
                  </div>

                  <div
                    className="sketch-segmented-group"
                    role="group"
                    aria-label="时间窗口"
                  >
                    {([7, 30, 90] as const).map((days) => (
                      <button
                        key={days}
                        type="button"
                        className="sketch-segmented-btn"
                        aria-pressed={preferences.todayPeriodDays === days}
                        onClick={() => updatePreferences({ todayPeriodDays: days })}
                        data-testid={`chart-period-${days}`}
                      >
                        {days} 天
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Fixed-height 188px Responsive SVG Growth Chart */}
              <FollowerGrowthChart
                trend={trend}
                mode={preferences.todayChartMode}
                works={works}
                highlightedPlatform={highlightedPlatform}
                onSelectWork={(work) =>
                  navigateTo({
                    tab: 'review',
                    selectedAccountId: work.accountId,
                    selectedWorkId: work.id,
                  })
                }
                onSwitchMode={(nextMode) => updatePreferences({ todayChartMode: nextMode })}
              />
            </SketchCard>
          </div>

          {/* Layer 4 (Bottom): Recent Works Section */}
          <RecentWorksGrid
            works={works}
            todayDay={todayDay}
            hasBoundAccounts={eligibleBoundAccounts.length > 0}
            refreshing={refreshing}
            onRefresh={() => void handleRefreshAll('forceWithWorks')}
            onNavigate={navigateTo}
          />

          <LazyTodayShareCardModal
            open={shareCardOpen}
            onClose={() => setShareCardOpen(false)}
            creatorLabel={
              globalBrand
                ? globalBrand
                : brandRoster.length === 1
                  ? brandRoster[0].brand
                  : brandRoster.length > 1
                    ? `${brandRoster[0].brand} 等 ${brandRoster.length} 个频道`
                    : '我的频道'
            }
            creatorAvatarUrl={
              globalBrand
                ? resolveBrandAvatarUrl(accounts, globalBrand)
                : brandRoster[0]?.avatarUrl ?? null
            }
            scopeTitle={
              globalBrand ? '合计粉丝' : '全平台总粉丝'
            }
            dateLabel={headerDateText}
            periodDays={preferences.todayPeriodDays}
            trend={trend}
            milestone={milestone}
            topWork={topWorkForShare?.work ?? null}
            topWorkIsWithin30Days={topWorkForShare?.isWithin30Days ?? true}
          />
        </>
      )}
    </section>
  );
}

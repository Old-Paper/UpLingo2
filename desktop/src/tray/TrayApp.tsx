import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  hideTrayCard,
  invokeIpc,
  isTauriRuntime,
  listenIpc,
  openAccountFromTray,
  openTabFromTray,
  refreshAllAccounts,
  showMainWindow,
  subscribeRefreshProgress,
  type GatewayRefreshProgressEvent,
} from '../api';
import { sidecarCollect } from '../api/sidecar';
import {
  API_SUPPORTED_PLATFORMS,
  CreatorAvatar,
  DeltaBadge,
  PlatformLogo,
  SketchButton,
  TabularNumber,
  getPlatformChartColor,
  normalizePlatformName,
} from '../components/sketchbook';
import {
  computeFollowerTrend,
  formatHeroFollowers,
  formatUpdateTimeLabel,
  getLocalTodayDay,
} from '../domain/followerTrends';
import { computeGoldenRadarItems } from '../domain/workReview';
import {
  readUiPreferences,
  useUiPreferences,
} from '../state/preferences';
import { useWorkspace } from '../state/workspace';
import { isWindowsDesktopRuntime, startDesktopSystemThemeSync } from '../styles/desktopSystemTheme';
import { setThemeOverride, subscribeSystemTheme } from '../styles/theme';
import { TraySparkline } from './TraySparkline';

export function TrayApp() {
  const { snapshot, loading, refreshSnapshot } = useWorkspace();
  const { preferences, reloadPreferences } = useUiPreferences();
  const windowsDesktop = isWindowsDesktopRuntime();

  const [selectedBrand, setSelectedBrand] = useState<string | null>(null);
  const [todayDay, setTodayDay] = useState<string>(() => getLocalTodayDay());
  const [refreshing, setRefreshing] = useState(false);
  const [refreshProgress, setRefreshProgress] =
    useState<GatewayRefreshProgressEvent | null>(null);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [isTrayPresented, setIsTrayPresented] = useState<boolean>(true);
  const [openSeq, setOpenSeq] = useState<number>(0);
  const mountedRef = useRef(true);
  const isPresentedRef = useRef(true);
  const lastOpenAtRef = useRef<number>(0);
  const syncTimerRef = useRef<number | null>(null);

  const syncPreferencesAndSnapshot = useCallback(() => {
    reloadPreferences();
    const nextDay = getLocalTodayDay();
    setTodayDay((prev) => (prev === nextDay ? prev : nextDay));
    void refreshSnapshot();
  }, [reloadPreferences, refreshSnapshot]);

  const scheduleSmoothSync = useCallback(
    (delayMs: number) => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
      if (delayMs <= 0) {
        syncTimerRef.current = null;
        syncPreferencesAndSnapshot();
        return;
      }
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        if (mountedRef.current) {
          syncPreferencesAndSnapshot();
        }
      }, delayMs);
    },
    [syncPreferencesAndSnapshot],
  );

  useEffect(() => {
    mountedRef.current = true;
    const triggerOpen = (deferSync: boolean) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      // Deduplicate paired `focus` + `tray://opened` events emitted during the same presentation
      if (isPresentedRef.current && now - lastOpenAtRef.current < 160) {
        return;
      }
      lastOpenAtRef.current = now;
      isPresentedRef.current = true;
      setIsTrayPresented(true);
      setOpenSeq((seq) => seq + 1);
      // Defer IPC refresh slightly in Tauri so the 210ms GPU drop-in spring runs at 60fps with zero jank
      scheduleSmoothSync(deferSync ? 180 : 0);
    };
    const triggerClose = () => {
      if (!isTauriRuntime()) return;
      isPresentedRef.current = false;
      setIsTrayPresented(false);
    };

    const onFocus = () => {
      if (windowsDesktop) return;
      if (isTauriRuntime()) {
        if (!isPresentedRef.current) {
          triggerOpen(true);
        } else {
          scheduleSmoothSync(160);
        }
      } else {
        scheduleSmoothSync(0);
      }
    };
    // [FORK-FIX]: Let the native Windows focus event own dismissal. A DOM blur
    // can occur without the WebView2 controller losing focus.
    const onBlur = () => {
      if (!windowsDesktop) triggerClose();
    };
    const onVisibilityChange = () => {
      if (windowsDesktop) return;
      if (document.visibilityState === 'visible') {
        scheduleSmoothSync(isTauriRuntime() ? 180 : 0);
      } else {
        triggerClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void hideTrayCard().catch(() => {});
      }
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('keydown', onKeyDown);
    const stopSystemTheme = subscribeSystemTheme(() => {
      const latest = readUiPreferences();
      setThemeOverride(latest.themeOverride);
    });
    const backendTheme = startDesktopSystemThemeSync();
    let cancelled = false;
    const stopTrayListeners: (() => void)[] = [];
    const rememberUnlisten = (unlisten: () => void) => {
      if (cancelled) unlisten();
      else stopTrayListeners.push(unlisten);
    };

    if (isTauriRuntime()) {
      const opened = listenIpc<void>('tray://opened', () => {
        if (!cancelled) triggerOpen(true);
      }).then(rememberUnlisten);
      const closed = listenIpc<void>('tray://closed', () => {
        if (!cancelled) triggerClose();
      }).then(rememberUnlisten);

      void Promise.all([opened, closed, backendTheme.ready]).then(async () => {
        if (windowsDesktop && !cancelled) await invokeIpc<void>('tray_card_ready');
      }).catch((error: unknown) => console.error('Could not initialize the tray card', error));
    }

    return () => {
      mountedRef.current = false;
      cancelled = true;
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('keydown', onKeyDown);
      stopSystemTheme();
      backendTheme.stop();
      stopTrayListeners.forEach((stop) => stop());
    };
  }, [scheduleSmoothSync, windowsDesktop]);

  const trend = useMemo(
    () =>
      computeFollowerTrend(snapshot, {
        days: 30,
        brand: selectedBrand,
        hiddenPlatforms: preferences.hiddenPlatforms,
        today: todayDay,
      }),
    [snapshot, selectedBrand, preferences.hiddenPlatforms, todayDay],
  );

  // Clear selected brand if it no longer exists in multi-brand list
  useEffect(() => {
    if (
      selectedBrand &&
      (trend.availableBrands.length < 2 ||
        !trend.availableBrands.includes(selectedBrand))
    ) {
      setSelectedBrand(null);
    }
  }, [selectedBrand, trend.availableBrands]);

  const activeBrand =
    trend.availableBrands.length > 1 &&
    selectedBrand &&
    trend.availableBrands.includes(selectedBrand)
      ? selectedBrand
      : null;

  const goldenRadarTop = useMemo(() => {
    const items = computeGoldenRadarItems(snapshot, activeBrand);
    return items[0] ?? null;
  }, [snapshot, activeBrand]);

  const partialTodayDelta = useMemo(() => {
    const partials: number[] = [];
    for (const series of trend.platformSeries) {
      for (const acc of series.accounts) {
        if (acc.todayDelta !== null) {
          partials.push(acc.todayDelta);
        }
      }
    }
    if (partials.length === 0) return null;
    return partials.reduce((sum, val) => sum + val, 0);
  }, [trend.platformSeries]);

  const heroTodayDelta =
    trend.todayDelta ?? trend.continuousTodayDelta ?? partialTodayDelta;

  const laggingSummary = useMemo(() => {
    if (trend.laggingAccounts.length === 0) {
      return null;
    }
    const tooltip = trend.laggingAccounts
      .map((item) => `${normalizePlatformName(item.account.platform)} · ${item.account.displayName}`)
      .join('\n');
    return {
      count: trend.laggingAccounts.length,
      tooltip,
    };
  }, [trend.laggingAccounts]);

  const latestCapturedAt = useMemo(() => {
    let best: string | null = null;
    for (const series of trend.platformSeries) {
      if (
        series.latestCapturedAt &&
        (!best || series.latestCapturedAt > best)
      ) {
        best = series.latestCapturedAt;
      }
    }
    return best ?? snapshot?.updatedAt ?? null;
  }, [trend.platformSeries, snapshot?.updatedAt]);

  const creds = snapshot?.credentialsStatus;
  const gatewayConfigured = Boolean(
    creds?.monid.configured || creds?.tikhub.configured,
  );
  const accounts = snapshot?.accounts ?? [];
  const bindings = snapshot?.platformBindings ?? {};
  const eligibleBoundAccounts = useMemo(
    () =>
      accounts.filter((a) => {
        const plat = normalizePlatformName(a.platform);
        return (
          a.enabled && Boolean(bindings[a.id]) && API_SUPPORTED_PLATFORMS.has(plat)
        );
      }),
    [accounts, bindings],
  );

  const enabledAccounts = useMemo(
    () => accounts.filter((a) => a.enabled),
    [accounts],
  );
  const hasGatewayRefreshable =
    gatewayConfigured && eligibleBoundAccounts.length > 0;
  const useSidecarFallback = !hasGatewayRefreshable && enabledAccounts.length > 0;
  const canRefresh = !refreshing && (hasGatewayRefreshable || useSidecarFallback);

  const refreshDisabledReason =
    enabledAccounts.length === 0
      ? '请先在主窗口添加并启用账号'
      : useSidecarFallback
        ? '未配置云端 API 网关，将通过已登录浏览器免密采集'
        : undefined;

  const todayScheduleSummary = useMemo(() => {
    const entries = snapshot?.reconciledSchedules?.calendarEntries ?? [];
    if (entries.length === 0) return null;
    const excludedIds = new Set(
      (snapshot?.publishSchedules ?? [])
        .filter(
          (s) =>
            s.status === 'skipped' ||
            s.triageState === 'inbox' ||
            s.triageState === 'evergreen',
        )
        .map((s) => s.id),
    );
    const seen = new Set<string>();
    const items: Array<{ scheduleId: string; title: string; platforms: string[] }> = [];
    const byId = new Map<string, { scheduleId: string; title: string; platforms: string[] }>();

    for (const ce of entries) {
      if (ce.day !== todayDay) continue;
      if (excludedIds.has(ce.scheduleId)) continue;
      if (activeBrand && ce.brand.trim() !== activeBrand) continue;
      const existing = byId.get(ce.scheduleId);
      if (existing) {
        if (ce.platform && !existing.platforms.includes(ce.platform)) {
          existing.platforms.push(ce.platform);
        }
        continue;
      }
      if (!seen.has(ce.scheduleId)) {
        seen.add(ce.scheduleId);
        const item = {
          scheduleId: ce.scheduleId,
          title: ce.title || '待发布排期',
          platforms: ce.platform ? [ce.platform] : [],
        };
        byId.set(ce.scheduleId, item);
        items.push(item);
      }
    }

    if (items.length === 0) return null;
    return {
      count: items.length,
      firstTitle: items[0].title,
      platforms: items[0].platforms,
    };
  }, [snapshot?.reconciledSchedules?.calendarEntries, snapshot?.publishSchedules, todayDay, activeBrand]);

  const handleRefresh = async () => {
    if (!canRefresh) return;
    setRefreshing(true);
    setRefreshError(null);
    setRefreshMessage(null);
    setRefreshProgress(null);

    if (useSidecarFallback) {
      try {
        const res = await sidecarCollect({
          brand: activeBrand ?? undefined,
          targetBrand: activeBrand ?? undefined,
        });
        await refreshSnapshot();
        if (mountedRef.current) {
          if (res.ok) {
            setRefreshMessage(res.summary || '浏览器免密同步完成');
          } else {
            setRefreshError(res.summary || '浏览器免密同步失败');
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setRefreshError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setRefreshing(false);
        }
      }
      return;
    }

    let unlisten: (() => void) | undefined;
    try {
      unlisten = await subscribeRefreshProgress((ev) => {
        if (mountedRef.current) {
          setRefreshProgress(ev);
        }
      });
      const result = await refreshAllAccounts('smart');
      await refreshSnapshot();
      if (mountedRef.current) {
        const failedCount = Object.keys(result.errors ?? {}).length;
        const updatedCount = result.updatedCount;
        const skippedOnly =
          updatedCount > 0 &&
          (result.results ?? []).every((r) => r.skippedWorksToday);
        if (failedCount > 0 && updatedCount === 0) {
          setRefreshError(`刷新失败 (${failedCount})`);
        } else if (failedCount > 0) {
          setRefreshMessage(`已更新 ${updatedCount} 个，失败 ${failedCount} 个`);
        } else if (skippedOnly) {
          setRefreshMessage(`已秒刷 ${updatedCount} 个账号粉丝`);
        } else {
          setRefreshMessage(`已刷新 ${updatedCount} 个账号`);
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setRefreshError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      unlisten?.();
      if (mountedRef.current) {
        setRefreshing(false);
        setRefreshProgress(null);
      }
    }
  };

  const footerStatusText = refreshError
    ? refreshError
    : refreshing && refreshProgress?.message
      ? refreshProgress.message
      : refreshMessage
        ? refreshMessage
        : loading && !snapshot
          ? '加载中…'
          : formatUpdateTimeLabel(latestCapturedAt, todayDay);

  // [FORK-FIX]: Keep the rendered Windows card ready while the native window is
  // hidden. Opening from opacity zero would expose the WebView's backing surface.
  const presentation = isTrayPresented ? 'open' : 'closed';

  const displayPlatformSeries = useMemo(() => {
    if (trend.platformSeries.length <= 5) return trend.platformSeries;
    return [...trend.platformSeries].sort(
      (a, b) => Math.abs(b.todayDelta ?? 0) - Math.abs(a.todayDelta ?? 0),
    );
  }, [trend.platformSeries]);


  return (
    <div className={windowsDesktop ? 'tray-viewport tray-viewport--windows' : 'tray-viewport'} data-testid="tray-card-root">
      <div
        key={windowsDesktop ? undefined : isTrayPresented ? `open-${openSeq}` : presentation}
        className={`tray-shell tray-shell--${windowsDesktop ? 'windows' : presentation}`}
      >
        <div className="tray-dot-band" aria-hidden="true" />
        <div className="tray-content">
          {trend.availableBrands.length > 1 ? (
            <div
              className="tray-brand-bar"
              role="group"
              aria-label="按品牌筛选"
              data-testid="tray-brand-bar"
            >
              <button
                type="button"
                className="tray-brand-pill"
                aria-pressed={activeBrand === null}
                onClick={() => setSelectedBrand(null)}
                data-testid="tray-brand-filter-all"
              >
                全部
              </button>
              {trend.availableBrands.map((brand) => (
                <button
                  key={brand}
                  type="button"
                  className="tray-brand-pill"
                  aria-pressed={activeBrand === brand}
                  onClick={() => setSelectedBrand(brand)}
                  data-testid={`tray-brand-filter-${brand}`}
                >
                  {brand}
                </button>
              ))}
            </div>
          ) : null}

          <section className="tray-hero" aria-label="粉丝概览">
            <div className="tray-hero-left">
              <div className="tray-hero-label" data-testid="tray-hero-title">
                {activeBrand ? `${activeBrand} · 粉丝` : '全平台粉丝'}
              </div>
              <div
                className="tray-hero-total tabular-nums"
                data-testid="tray-hero-total"
              >
                {formatHeroFollowers(trend.currentFollowers)}
              </div>
            </div>

            <div className="tray-hero-right">
              {heroTodayDelta !== null ? (
                <DeltaBadge
                  delta={heroTodayDelta}
                  prefix="今天 "
                  variant="pill"
                  size="sm"
                />
              ) : (
                <span
                  className="tray-hero-empty-badge"
                  data-testid="tray-hero-delta-empty"
                >
                  今日未取数
                </span>
              )}

              {laggingSummary ? (
                <span
                  className="tray-lagging-hint"
                  title={laggingSummary.tooltip}
                  data-testid="tray-lagging-hint"
                >
                  {laggingSummary.count} 个账号未更新
                </span>
              ) : null}
            </div>
          </section>

          {goldenRadarTop ? (
            <button
              type="button"
              className="tray-golden-radar-bar"
              onClick={() =>
                void openTabFromTray({
                  tab: 'review',
                  brand: activeBrand,
                })
              }
              title={goldenRadarTop.quadrantHint ?? goldenRadarTop.title}
              data-testid="tray-golden-radar"
            >
              <span
                className="tray-golden-radar-badge tabular-nums"
                data-winner={goldenRadarTop.isHotWinner ? 'true' : 'false'}
              >
                {goldenRadarTop.pillText}
              </span>
              <span className="tray-today-schedule-title">
                {goldenRadarTop.quadrantHint ?? goldenRadarTop.title}
              </span>
              <span className="tray-today-schedule-arrow" aria-hidden="true">
                →
              </span>
            </button>
          ) : null}

          {todayScheduleSummary ? (
            <button
              type="button"
              className="tray-today-schedule-bar"
              onClick={() =>
                void openTabFromTray({
                  tab: 'schedule',
                  brand: activeBrand,
                  day: todayDay,
                })
              }
              title={`点击前往「排期」查看今日待发：${todayScheduleSummary.firstTitle}`}
              data-testid="tray-today-schedule-bar"
            >
              <span className="tray-today-schedule-badge">
                今日排期 · {todayScheduleSummary.count}
              </span>
              <span className="tray-today-schedule-title">
                {todayScheduleSummary.firstTitle}
              </span>
              <span className="tray-today-schedule-arrow" aria-hidden="true">
                →
              </span>
            </button>
          ) : null}

          {trend.platformSeries.length === 0 ? (
            <div className="tray-empty-state" data-testid="tray-empty-state">
              还没有账号数据。在「账号」里添加账号后，这里每天显示涨粉。
            </div>
          ) : (
            <div
              className="tray-rows sketch-scrollable"
              data-testid="tray-platform-list"
            >
              {displayPlatformSeries.map((series, index) => {
                const singleAccount =
                  series.accounts.length === 1
                    ? series.accounts[0].account
                    : null;
                const primaryAccount = series.accounts[0]?.account ?? null;
                const rowSubLabel =
                  singleAccount &&
                  singleAccount.displayName !== series.platform
                    ? singleAccount.displayName
                    : series.accounts.length > 1
                      ? `${series.accounts.length} 个账号`
                      : null;
                const hasLaggingOnPlatform = series.accounts.some(
                  (a) => a.isLagging,
                );
                const rowTooltip = series.accounts
                  .map((a) => a.account.displayName)
                  .join('、');

                return (
                  <div
                    key={series.platform}
                    className="tray-row-wrap"
                    style={{ '--row-i': index } as CSSProperties}
                  >
                    <button
                      type="button"
                      className="tray-row"
                      title={rowTooltip || series.platform}
                      onClick={() =>
                        void openAccountFromTray({
                          brand:
                            activeBrand ?? primaryAccount?.brand ?? null,
                          platform: series.platform,
                          accountId: primaryAccount?.id ?? null,
                        })
                      }
                      data-testid={`tray-platform-row-${series.platform}`}
                    >
                      <span className="tray-row-platform">
                        {primaryAccount?.avatarUrl ? (
                          <CreatorAvatar
                            avatarUrl={primaryAccount.avatarUrl}
                            label={primaryAccount.displayName || series.platform}
                            size={20}
                            platformBadge={series.platform}
                          />
                        ) : (
                          <PlatformLogo platform={series.platform} size={16} />
                        )}
                        <span className="tray-row-names">
                          <span className="tray-row-title">
                            {series.platform}
                          </span>
                          {rowSubLabel ? (
                            <span className="tray-row-subtitle" title={rowSubLabel}>
                              {rowSubLabel}
                            </span>
                          ) : null}
                        </span>
                      </span>

                      <span className="tray-spark-wrap">
                        <TraySparkline
                          points={series.points}
                          color={getPlatformChartColor(series.platform)}
                          width={60}
                        />
                      </span>

                      <span className="tray-row-followers">
                        <TabularNumber
                          value={series.currentFollowers}
                          format="integer"
                        />
                      </span>

                      <span className="tray-row-delta">
                        {series.todayDelta !== null ? (
                          <DeltaBadge delta={series.todayDelta} variant="inline" />
                        ) : hasLaggingOnPlatform ? (
                          <span
                            className="tray-row-stale"
                            data-testid={`tray-platform-stale-${series.platform}`}
                          >
                            未更新
                          </span>
                        ) : (
                          <span className="tray-row-none">—</span>
                        )}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <footer className="tray-footer">
            <span
              className={`tray-footer-status${refreshError ? ' tray-footer-status--error' : ''}`}
              title={footerStatusText}
              data-testid="tray-update-time"
            >
              {footerStatusText}
            </span>

            <div className="tray-footer-actions">
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => void handleRefresh()}
                disabled={!canRefresh}
                title={refreshDisabledReason}
                data-testid="tray-refresh-btn"
              >
                {refreshing
                  ? '刷新中…'
                  : useSidecarFallback
                    ? '免密刷新'
                    : '刷新'}
              </SketchButton>
              <SketchButton
                variant="primaryInk"
                size="sm"
                onClick={() => void showMainWindow()}
                data-testid="tray-open-main-btn"
              >
                打开积微 ↗
              </SketchButton>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}

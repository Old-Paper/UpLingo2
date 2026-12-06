import { useEffect, useRef, useState } from 'react';
import type { PlatformBindingDto } from '../../api';
import {
  formatMonthDay,
  type PlatformTrendSeries,
  type PublishedWorkItem,
} from '../../domain/followerTrends';
import type { NavigationTarget } from '../../state/navigation';
import {
  CreatorAvatar,
  DeltaBadge,
  PlatformLogo,
  SketchButton,
  SketchCard,
  TabularNumber,
} from '../sketchbook';
import { PlatformPeekPopover } from './PlatformPeekPopover';

export interface PlatformCardGridProps {
  seriesList: PlatformTrendSeries[];
  hiddenPlatforms: string[];
  todayDay: string;
  periodDays: 7 | 30 | 90;
  works: PublishedWorkItem[];
  bindings: Record<string, PlatformBindingDto>;
  pinnedPlatform: string | null;
  failedPlatforms?: Set<string>;
  onPinPlatform: (platform: string | null) => void;
  onHoverPlatform: (platform: string | null) => void;
  onHidePlatform: (platform: string) => void;
  onShowAllHidden: () => void;
  onNavigate: (target: NavigationTarget) => void;
  onAfterRefresh?: () => Promise<void>;
  onBrowserFallback?: () => void;
}

export function PlatformCardGrid({
  seriesList,
  hiddenPlatforms,
  todayDay: _todayDay,
  periodDays,
  works,
  bindings,
  pinnedPlatform,
  failedPlatforms,
  onPinPlatform,
  onHoverPlatform,
  onHidePlatform,
  onShowAllHidden,
  onNavigate,
  onAfterRefresh,
  onBrowserFallback,
}: PlatformCardGridProps) {
  const [peekPlatform, setPeekPlatform] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const hoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const scheduleHoverPlatform = (platform: string | null) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (platform === null) {
      onHoverPlatform(null);
      return;
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      onHoverPlatform(platform);
    }, 180);
  };

  const peekSeries = peekPlatform
    ? seriesList.find((s) => s.platform === peekPlatform) ?? null
    : null;

  const wideGridCols =
    seriesList.length <= 2
      ? 2
      : seriesList.length === 3 || seriesList.length === 5 || seriesList.length === 6
        ? 3
        : 4;

  return (
    <div
      className="sketch-platform-grid-host"
      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
    >
      <div
        className="sketch-platform-grid"
        data-cols={wideGridCols}
        data-testid="today-platform-grid"
      >
        {seriesList.map((series) => {
          const isSelected =
            peekPlatform === series.platform || pinnedPlatform === series.platform;
          const periodDeltaVal =
            series.periodDelta ?? series.rangeGain?.value ?? null;
          const periodPrefix =
            series.periodDelta !== null
              ? `${periodDays} 天 `
              : series.rangeGain
                ? `自 ${formatMonthDay(series.rangeGain.fromDay)} `
                : `${periodDays} 天 `;

          const isSingleAccount = series.accounts.length === 1;
          const singleAcc = isSingleAccount ? series.accounts[0] : null;
          const topAccounts = series.accounts.slice(0, 3);
          const extraCount = Math.max(0, series.accounts.length - 3);

          const togglePeek = () => {
            if (peekPlatform === series.platform) {
              setPeekPlatform(null);
              onPinPlatform(null);
              return;
            }
            setPeekPlatform(series.platform);
            onPinPlatform(series.platform);
          };

          return (
            <div
              key={series.platform}
              data-platform-card={series.platform}
              onClick={togglePeek}
              ref={(node) => {
                cardRefs.current[series.platform] = node;
              }}
            >
              <SketchCard
                variant="raised"
                selected={isSelected}
                interactive
                className="sketch-platform-card"
                onMouseEnter={() => scheduleHoverPlatform(series.platform)}
                onMouseLeave={() => scheduleHoverPlatform(null)}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                  }}
                >
                  <button
                    type="button"
                    aria-expanded={peekPlatform === series.platform}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePeek();
                    }}
                    style={{
                      border: 0,
                      background: 'transparent',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      flex: '1 1 auto',
                      minWidth: 0,
                      minHeight: '26px',
                      overflow: 'hidden',
                    }}
                    data-testid={`platform-card-${series.platform}`}
                  >
                    <PlatformLogo platform={series.platform} size={16} />
                    <strong style={{ fontSize: '13px', flexShrink: 0 }}>
                      {series.platform}
                    </strong>
                    {singleAcc &&
                    singleAcc.account.displayName &&
                    singleAcc.account.displayName !== series.platform ? (
                      <span
                        title={singleAcc.account.displayName}
                        style={{
                          fontSize: '11.5px',
                          color: 'var(--sketch-ink-muted)',
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        · {singleAcc.account.displayName}
                      </span>
                    ) : null}
                  </button>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      flexShrink: 0,
                    }}
                  >
                    {singleAcc?.isLagging && singleAcc.latestDate ? (
                      <span
                        style={{
                          fontSize: '11px',
                          color: 'var(--status-warn, var(--sketch-warning-amber))',
                          whiteSpace: 'nowrap',
                        }}
                        data-testid={`platform-lagging-${series.platform}`}
                      >
                        {formatMonthDay(singleAcc.latestDate)} 滞后
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="sketch-btn sketch-btn--inline sketch-btn--sm sketch-card-hover-action"
                      style={{
                        padding: '0 4px',
                        minHeight: '22px',
                        minWidth: '24px',
                        fontSize: '11px',
                      }}
                      aria-label={`隐藏 ${series.platform}`}
                      data-testid={`hide-platform-${series.platform}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (peekPlatform === series.platform) setPeekPlatform(null);
                        if (pinnedPlatform === series.platform) onPinPlatform(null);
                        onHidePlatform(series.platform);
                      }}
                    >
                      隐藏
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    width: '100%',
                  }}
                >
                  <div style={{ fontSize: '21px', fontWeight: 600, lineHeight: 1.18 }}>
                    <TabularNumber value={series.currentFollowers} format="integer" />
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '6px',
                      alignItems: 'center',
                    }}
                  >
                    <DeltaBadge
                      delta={periodDeltaVal}
                      prefix={periodPrefix}
                      variant="pill"
                    />
                    {series.todayDelta !== null &&
                    !(series.todayDelta === 0 && periodDeltaVal === 0) ? (
                      <DeltaBadge
                        delta={series.todayDelta}
                        prefix="今天 "
                        variant="inline"
                      />
                    ) : null}
                  </div>

                  {/* Only render sub-account breakdown when >= 2 accounts exist on this platform (eliminating single-account duplicate numbers) */}
                  {!isSingleAccount && topAccounts.length > 0 ? (
                    <div className="sketch-platform-card-accounts" style={{ width: '100%' }}>
                      {topAccounts.map((accSum) => (
                        <div
                          key={accSum.account.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '6px',
                            fontSize: '11.5px',
                          }}
                        >
                          <span
                            title={accSum.account.displayName}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                              minWidth: 0,
                              overflow: 'hidden',
                              color: 'var(--sketch-ink-muted)',
                            }}
                          >
                            <CreatorAvatar
                              avatarUrl={accSum.account.avatarUrl}
                              label={accSum.account.displayName || accSum.account.brand}
                              size={15}
                            />
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {accSum.account.displayName}
                            </span>
                          </span>
                          <span className="tabular-nums" style={{ flexShrink: 0, fontWeight: 500 }}>
                            <TabularNumber
                              value={accSum.latestFollowers}
                              format={
                                accSum.latestFollowers !== null &&
                                accSum.latestFollowers >= 1_000_000
                                  ? 'compact'
                                  : 'integer'
                              }
                            />
                            {accSum.isLagging && accSum.latestDate ? (
                              <span
                                style={{
                                  marginLeft: '4px',
                                  color: 'var(--sketch-warning-amber)',
                                }}
                              >
                                {formatMonthDay(accSum.latestDate)}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      ))}
                      {extraCount > 0 ? (
                        <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                          还有 {extraCount} 个账号
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {failedPlatforms?.has(series.platform) && onBrowserFallback ? (
                    <div
                      style={{
                        marginTop: 4,
                        paddingTop: 6,
                        borderTop: '1px dashed var(--sketch-ink-faint)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        fontSize: '11px',
                        color: 'var(--status-warn, var(--sketch-warning-amber))',
                      }}
                      data-testid={`platform-gateway-fallback-${series.platform}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span>网关拥堵（绑定正常）</span>
                      <button
                        type="button"
                        className="sketch-btn sketch-btn--inline sketch-btn--sm"
                        style={{ padding: 0, minHeight: 20, fontSize: 11 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onBrowserFallback();
                        }}
                      >
                        改用登录浏览器同步 →
                      </button>
                    </div>
                  ) : null}
                </div>
              </SketchCard>
            </div>
          );
        })}
      </div>

      {peekSeries ? (
        <PlatformPeekPopover
          series={peekSeries}
          works={works}
          bindings={bindings}
          anchorElement={peekPlatform ? cardRefs.current[peekPlatform] ?? null : null}
          onClose={() => {
            setPeekPlatform(null);
            onPinPlatform(null);
          }}
          onHidePlatform={onHidePlatform}
          onNavigate={onNavigate}
          onAfterRefresh={onAfterRefresh}
        />
      ) : null}

      {hiddenPlatforms.length > 0 ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            fontSize: '12px',
            color: 'var(--sketch-ink-muted)',
          }}
          data-testid="hidden-platforms-bar"
        >
          <span>已在今天隐藏：{hiddenPlatforms.join('、')}</span>
          <SketchButton
            variant="inline"
            size="sm"
            onClick={onShowAllHidden}
            data-testid="show-all-platforms-btn"
          >
            全部显示
          </SketchButton>
        </div>
      ) : null}
    </div>
  );
}

import { useState } from 'react';
import {
  addDaysToCivilDay,
  formatMonthDay,
  type PublishedWorkItem,
} from '../../domain/followerTrends';
import type { NavigationTarget } from '../../state/navigation';
import {
  CachedMediaImage,
  LineArtEmptyState,
  PlatformLogo,
  SketchButton,
  formatCompactNumber,
} from '../sketchbook';

function formatTodayBadgeTime(publishedAt: string | null): string {
  if (!publishedAt || !/[T ]\d{2}:\d{2}/.test(publishedAt)) {
    return '今天';
  }
  const parsed = new Date(publishedAt);
  if (Number.isNaN(parsed.getTime())) {
    return '今天';
  }
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  return `今天 · ${hh}:${mm}`;
}

export interface RecentWorksGridProps {
  works: PublishedWorkItem[];
  todayDay: string;
  hasBoundAccounts: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onNavigate: (target: NavigationTarget) => void;
}

export function RecentWorksGrid({
  works,
  todayDay,
  hasBoundAccounts,
  refreshing,
  onRefresh,
  onNavigate,
}: RecentWorksGridProps) {
  const [failedCovers, setFailedCovers] = useState<Set<string>>(() => new Set());

  const sevenDaysAgo = addDaysToCivilDay(todayDay, -6);
  const recent7 = works.filter(
    (w) => w.publishedDay !== null && w.publishedDay >= sevenDaysAgo && w.publishedDay <= todayDay,
  );
  const recent7Views = recent7.reduce((acc, w) => acc + (w.views ?? 0), 0);
  const unknownDateCount = works.filter((w) => w.publishedDay === null).length;
  const topWorks = works.slice(0, 6);

  return (
    <section className="sketch-recent-works-section" data-testid="recent-works-section">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>最近发布</h2>
            {works.length > 0 ? (
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
                近 7 天发了 {recent7.length} 条
                {recent7Views > 0 ? ` · ${formatCompactNumber(recent7Views)} 播放` : ''}
                {unknownDateCount > 0 ? ` · ${unknownDateCount} 条日期未知` : ''}
              </p>
            ) : null}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <SketchButton
              variant="inline"
              size="sm"
              onClick={() => onNavigate({ tab: 'schedule' })}
              data-testid="goto-schedule-link"
            >
              在排期里看 →
            </SketchButton>
          </div>
        </div>

        {topWorks.length === 0 ? (
          hasBoundAccounts ? (
            <LineArtEmptyState
              art={refreshing ? 'fetching' : 'works'}
              title={refreshing ? '正在拉取近期作品…' : '还没有拉取到近期作品'}
              subtitle="点击「取一次作品」从已绑定平台拉取最新内容与封面。"
              action={{
                label: refreshing ? '拉取中…' : '取一次作品',
                onClick: onRefresh,
              }}
            />
          ) : (
            <LineArtEmptyState
              art="works"
              title="绑定账号后这里会展示近期发布作品"
              subtitle="前往账号页连接 B站、小红书、抖音、视频号、YouTube 或 TikTok 主页。"
              action={{
                label: '去账号页连接',
                onClick: () => onNavigate({ tab: 'accounts' }),
              }}
            />
          )
        ) : (
          <div className="sketch-works-grid">
            {topWorks.map((work) => {
              const coverKey = `${work.accountId}::${work.id}`;
              const showCover = Boolean(work.coverUrl) && !failedCovers.has(coverKey);
              const isSvgPoster =
                showCover && Boolean(work.coverUrl?.startsWith('data:image/svg+xml'));
              const useQuoteCard = !showCover || isSvgPoster;
              const isToday = work.publishedDay === todayDay;

              const renderQuotePoster = (withPlaceholderTestId: boolean) => (
                <div
                  className="sketch-work-editorial-poster"
                  data-testid={
                    withPlaceholderTestId ? `work-cover-placeholder-${work.id}` : undefined
                  }
                >
                  <div className="sketch-work-editorial-eyebrow" aria-hidden="true">
                    <PlatformLogo platform={work.platform} size={14} />
                    <span>{work.accountName || work.platform}</span>
                  </div>
                  <div className="sketch-work-editorial-headline">{work.title}</div>
                </div>
              );

              return (
                <button
                  key={coverKey}
                  type="button"
                  className="sketch-work-tile"
                  data-testid={`recent-work-${work.id}`}
                  onClick={() =>
                    onNavigate({
                      tab: 'review',
                      selectedAccountId: work.accountId,
                      selectedWorkId: work.id,
                    })
                  }
                >
                  <div
                    className={
                      useQuoteCard
                        ? 'sketch-work-cover sketch-work-cover--editorial'
                        : 'sketch-work-cover'
                    }
                  >
                    {showCover && !isSvgPoster ? (
                      <CachedMediaImage
                        src={work.coverUrl}
                        folder="workCovers"
                        cacheKey={`${work.accountId}_${work.id}`}
                        alt={work.title}
                        fallback={renderQuotePoster(false)}
                        onError={() =>
                          setFailedCovers((prev) => new Set(prev).add(coverKey))
                        }
                      />
                    ) : (
                      renderQuotePoster(!showCover)
                    )}
                  </div>

                  {!useQuoteCard ? (
                    <div
                      style={{
                        fontSize: '12px',
                        fontWeight: 600,
                        lineHeight: 1.35,
                        textWrap: 'pretty',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {work.title}
                    </div>
                  ) : null}

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '6px',
                      marginTop: 'auto',
                      fontSize: '11px',
                      color: 'var(--sketch-ink-muted)',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <PlatformLogo platform={work.platform} size={13} />
                      <span className="tabular-nums">
                        {work.views !== null
                          ? `${formatCompactNumber(work.views)} 播`
                          : work.likes !== null
                            ? `${formatCompactNumber(work.likes)} 赞`
                            : work.accountName}
                      </span>
                    </span>
                    <span className="tabular-nums">
                      {isToday
                        ? formatTodayBadgeTime(work.publishedAt)
                        : work.publishedDay
                          ? formatMonthDay(work.publishedDay)
                          : '日期未知'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

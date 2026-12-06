import { useEffect, useMemo, useState } from 'react';
import type { AccountDto, FollowerWorkDto, PlatformBindingDto } from '../../api';
import { extractLocalDateKey, formatMonthDay } from '../../domain/followerTrends';
import {
  API_SUPPORTED_PLATFORMS,
  CachedMediaImage,
  NO_PUBLIC_VIEWS_PLATFORMS,
  PlatformLogo,
  SketchButton,
  SketchCard,
  TabularNumber,
  normalizePlatformName,
} from '../sketchbook';

export interface AccountWorksCardProps {
  account: AccountDto;
  works: FollowerWorkDto[];
  binding?: PlatformBindingDto;
  onSelectWork: (workId: string) => void;
  onConnect: () => void;
  onShowSidecarGuide: () => void;
}

export function AccountWorksCard({
  account,
  works,
  binding,
  onSelectWork,
  onConnect,
  onShowSidecarGuide,
}: AccountWorksCardProps) {
  const [sortBy, setSortBy] = useState<'latest' | 'metric'>('latest');
  const [showAll, setShowAll] = useState(false);
  const [failedCovers, setFailedCovers] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setShowAll(false);
    setFailedCovers(new Set());
  }, [account.id]);

  const normalizedPlatform = normalizePlatformName(account.platform);
  const useLikesLabel = NO_PUBLIC_VIEWS_PLATFORMS.has(normalizedPlatform);
  const isApiPlatform = API_SUPPORTED_PLATFORMS.has(normalizedPlatform);

  const sortedWorks = useMemo(() => {
    const copy = [...works];
    copy.sort((a, b) => {
      if (sortBy === 'metric') {
        const valA = useLikesLabel ? (a.likes ?? -1) : (a.views ?? -1);
        const valB = useLikesLabel ? (b.likes ?? -1) : (b.views ?? -1);
        if (valA !== valB) return valB - valA;
      }
      const pubA = a.publishedAt ?? '';
      const pubB = b.publishedAt ?? '';
      if (pubA !== pubB) return pubB.localeCompare(pubA);
      return (a.pageIndex ?? 0) - (b.pageIndex ?? 0);
    });
    return copy;
  }, [works, sortBy, useLikesLabel]);

  const visibleWorks = showAll ? sortedWorks : sortedWorks.slice(0, 8);

  return (
    <SketchCard
      variant="raised"
      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
      data-testid="account-works-section"
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>
          作品明细 ({works.length})
        </h3>
        {works.length > 0 ? (
          <div className="sketch-segmented-group" role="group" aria-label="作品排序">
            <button
              type="button"
              className="sketch-segmented-btn"
              aria-pressed={sortBy === 'latest'}
              onClick={() => setSortBy('latest')}
              data-testid="works-sort-latest"
            >
              最新
            </button>
            <button
              type="button"
              className="sketch-segmented-btn"
              aria-pressed={sortBy === 'metric'}
              onClick={() => setSortBy('metric')}
              data-testid="works-sort-metric"
            >
              {useLikesLabel ? '赞最多' : '播放最多'}
            </button>
          </div>
        ) : null}
      </div>

      {works.length === 0 ? (
        <div
          className="sketch-card sketch-card--subtle"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}
          data-testid="account-works-empty"
        >
          <span style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
            {binding
              ? '已绑定平台，点击上方「刷新数据」拉取最新作品列表。'
              : normalizedPlatform === '视频号'
                ? '视频号可粘贴分享链接识别作品，或使用浏览器助手扫码采粉丝。'
                : isApiPlatform
                  ? '尚未绑定远端主页 ID，连接后可自动同步作品明细。'
                  : '该平台暂不支持 API 自动拉取作品，可通过浏览器助手采集或手工录入粉丝快照。'}
          </span>
          <div style={{ display: 'flex', gap: '6px' }}>
            {!binding && isApiPlatform ? (
              <SketchButton variant="quiet" size="sm" onClick={onConnect}>
                {normalizedPlatform === '视频号' ? '绑定 / 扫码…' : '连接…'}
              </SketchButton>
            ) : null}
            {normalizedPlatform === '视频号' || !isApiPlatform ? (
              <SketchButton variant="quiet" size="sm" onClick={onShowSidecarGuide}>
                浏览器助手指引
              </SketchButton>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="sketch-table-wrapper">
            <table className="sketch-table">
              <thead>
                <tr>
                  <th scope="col">作品</th>
                  <th scope="col">发布日期</th>
                  <th scope="col">播放</th>
                  <th scope="col">点赞</th>
                  <th scope="col">评论</th>
                </tr>
              </thead>
              <tbody>
                {visibleWorks.map((work) => {
                  const showCover =
                    Boolean(work.coverUrl) &&
                    !work.coverUrl?.startsWith('data:image/svg+xml') &&
                    !failedCovers.has(work.id);
                  const pubDay = extractLocalDateKey(work.publishedAt);
                  return (
                    <tr
                      key={work.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => onSelectWork(work.id)}
                      data-testid={`account-work-row-${work.id}`}
                    >
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div
                            style={{
                              width: '48px',
                              height: '28px',
                              borderRadius: '4px',
                              overflow: 'hidden',
                              flexShrink: 0,
                              border: '1px solid var(--sketch-ink-faint)',
                              backgroundColor: 'var(--sketch-subtle-paper)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {showCover ? (
                              <CachedMediaImage
                                src={work.coverUrl}
                                folder="workCovers"
                                cacheKey={`${account.id}_${work.id}`}
                                alt={work.title}
                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                onError={() =>
                                  setFailedCovers((prev) => new Set(prev).add(work.id))
                                }
                              />
                            ) : (
                              <span data-testid={`account-work-fallback-${work.id}`}>
                                <PlatformLogo platform={account.platform} size={16} />
                              </span>
                            )}
                          </div>
                          <span style={{ fontWeight: 500 }}>{work.title}</span>
                        </div>
                      </td>
                      <td className="tabular-nums" style={{ color: 'var(--sketch-ink-muted)' }}>
                        {pubDay ? formatMonthDay(pubDay) : '未知'}
                      </td>
                      <td className="tabular-nums">
                        {useLikesLabel && work.views === null ? (
                          '—'
                        ) : (
                          <TabularNumber value={work.views} format="compact" />
                        )}
                      </td>
                      <td className="tabular-nums">
                        <TabularNumber value={work.likes} format="compact" />
                      </td>
                      <td className="tabular-nums">
                        <TabularNumber value={work.comments} format="compact" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {sortedWorks.length > 8 ? (
            <div>
              <SketchButton
                variant="inline"
                size="sm"
                onClick={() => setShowAll((prev) => !prev)}
                data-testid="works-toggle-all-btn"
              >
                {showAll ? '收起' : `显示全部 ${sortedWorks.length} 条`}
              </SketchButton>
            </div>
          ) : null}
        </>
      )}
    </SketchCard>
  );
}

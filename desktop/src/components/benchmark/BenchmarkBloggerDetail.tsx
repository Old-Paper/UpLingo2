import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addBenchmarkVideo,
  downloadBenchmarkVideo,
  openExternalUrl,
  refreshBenchmarks,
  removeBenchmarkAccount,
  undoRemoveBenchmarkAccount,
  type AccountDto,
  type BenchmarkAccountDto,
  type BenchmarkSnapshotDto,
  type BenchmarkVideoDto,
  type BenchmarkWorksCacheDto,
  type FollowerWorkDto,
} from '../../api';
import { useAccountUndo } from '../../state/accountUndo';
import {
  CachedMediaImage,
  formatCompactNumber,
  PlatformLogo,
  SketchButton,
  SketchCard,
} from '../sketchbook';
import {
  computeBenchmarkAccountSummary,
  findMatchingBenchmarkVideo,
  resolveBenchmarkWorkUrl,
} from '../../domain/benchmark';
import {
  extractLocalDateKey,
  formatUpdateTimeLabel,
  getLocalTodayDay,
} from '../../domain/followerTrends';

export interface BenchmarkBloggerDetailProps {
  account: BenchmarkAccountDto;
  snapshots: BenchmarkSnapshotDto[];
  worksCache: BenchmarkWorksCacheDto | undefined;
  ownAccounts: AccountDto[];
  ownWorksMap: Record<string, FollowerWorkDto[]>;
  benchmarkVideos: BenchmarkVideoDto[];
  gatewayConfigured: boolean;
  onOpenVideo: (videoId: string) => void;
}

export function BenchmarkBloggerDetail({
  account,
  snapshots,
  worksCache,
  ownAccounts,
  ownWorksMap,
  benchmarkVideos,
  gatewayConfigured,
  onOpenVideo,
}: BenchmarkBloggerDetailProps) {
  const todayDay = getLocalTodayDay();
  const [refreshing, setRefreshing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { registerUndoAction } = useAccountUndo();
  const [busyWorkId, setBusyWorkId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [failedCoverIds, setFailedCoverIds] = useState<Set<string>>(() => new Set());
  const mountedRef = useRef(true);
  const actionGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    actionGenRef.current += 1;
    setRefreshing(false);
    setConfirmRemove(false);
    setErrorMsg(null);
    setBusyWorkId(null);
    setFailedCoverIds(new Set());
  }, [account.id]);

  const summary = useMemo(
    () =>
      computeBenchmarkAccountSummary(
        account,
        snapshots,
        worksCache,
        ownAccounts,
        ownWorksMap,
        todayDay,
      ),
    [account, snapshots, worksCache, ownAccounts, ownWorksMap, todayDay],
  );

  const handleRefresh = async () => {
    const gen = ++actionGenRef.current;
    const targetId = account.id;
    setRefreshing(true);
    setErrorMsg(null);
    try {
      await refreshBenchmarks([targetId]);
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && actionGenRef.current === gen) {
        setRefreshing(false);
      }
    }
  };

  const handleRemove = async () => {
    const gen = ++actionGenRef.current;
    const target = { ...account };
    setRefreshing(true);
    try {
      const removed = await removeBenchmarkAccount(target.id);
      if (mountedRef.current && actionGenRef.current === gen) {
        setConfirmRemove(false);
      }
      if (removed) {
        registerUndoAction({
          id: `benchmarkAccount:${target.id}:${Date.now()}`,
          kind: 'benchmarkAccount',
          toastText: `已移除对标博主「${target.name}」`,
          successMessage: `已恢复对标博主「${target.name}」。`,
          onUndo: async () => {
            await undoRemoveBenchmarkAccount(target.id);
            return { tab: 'benchmarks' };
          },
        });
      }
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && actionGenRef.current === gen) {
        setRefreshing(false);
      }
    }
  };

  const handleDownloadForStudy = async (work: FollowerWorkDto) => {
    const existing = findMatchingBenchmarkVideo(benchmarkVideos, work, account.platform);
    if (existing) {
      onOpenVideo(existing.id);
      return;
    }
    const resolvedUrl = resolveBenchmarkWorkUrl(work, account.platform);
    if (!resolvedUrl) {
      // Inventing a placeholder URL here used to create a benchmark video that could never be
      // downloaded: the backend link parser rejects any host it does not recognise, so the entry
      // just sat in 拉片库 in a failed state. Tell the user instead of writing garbage.
      setErrorMsg(
        '这条作品没有可用的原链接，无法下载拉片。请在原平台复制作品链接后手动添加。',
      );
      return;
    }
    const gen = ++actionGenRef.current;
    setBusyWorkId(work.id);
    setErrorMsg(null);
    try {
      const created = await addBenchmarkVideo({
        platform: account.platform,
        sourceUrl: resolvedUrl,
        canonicalId: work.id,
        author: account.name,
        title: work.title,
        views: work.views,
        likes: work.likes,
        comments: work.comments,
        shares: work.shares,
        collects: work.collects,
        sourceBenchmarkAccountId: account.id,
      });
      if (mountedRef.current && actionGenRef.current === gen) {
        onOpenVideo(created.id);
      }
      void downloadBenchmarkVideo(created.id).catch(() => {});
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && actionGenRef.current === gen) {
        setBusyWorkId(null);
      }
    }
  };

  return (
    <section className="wb-detail-panel" aria-label="对标博主详情" data-testid="benchmark-blogger-detail">
      <SketchCard variant="raised">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="wb-toolbar-row">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <PlatformLogo platform={account.platform} size={22} />
              <div>
                <h2 style={{ margin: 0, fontSize: 'var(--text-page-title)', fontWeight: 600 }}>
                  {account.name}
                </h2>
                <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                  {account.platform} · ID: {account.binding}
                </span>
              </div>
            </div>

            <div className="wb-inline-actions">
              <SketchButton
                variant="quiet"
                size="sm"
                disabled={refreshing || !gatewayConfigured}
                onClick={() => void handleRefresh()}
                data-testid="blogger-refresh-btn"
              >
                {refreshing ? '刷新中…' : '刷新数据'}
              </SketchButton>
              {account.url && /^https?:\/\//i.test(account.url) ? (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void openExternalUrl(account.url!).catch(() => {})}
                >
                  主页 ↗
                </SketchButton>
              ) : null}
              <SketchButton
                variant="inline"
                size="sm"
                onClick={() => setConfirmRemove(true)}
                data-testid="blogger-remove-btn"
              >
                移除…
              </SketchButton>
            </div>
          </div>

          {confirmRemove ? (
            <div className="sketch-feedback sketch-feedback--error" data-testid="blogger-remove-confirm">
              <div className="wb-toolbar-row">
                <span>移除对标博主「{account.name}」？拉片库已收进的视频和笔记会保留。</span>
                <div className="wb-inline-actions">
                  <SketchButton
                    variant="primaryInk"
                    size="sm"
                    disabled={refreshing}
                    onClick={() => void handleRemove()}
                    data-testid="blogger-confirm-remove-btn"
                  >
                    确认移除
                  </SketchButton>
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    disabled={refreshing}
                    onClick={() => setConfirmRemove(false)}
                  >
                    取消
                  </SketchButton>
                </div>
              </div>
            </div>
          ) : null}

          <div className="wb-meta-line tabular-nums" data-testid="blogger-stats-line">
            <span>
              粉丝{' '}
              {summary.latestFollowers !== null
                ? formatCompactNumber(summary.latestFollowers)
                : '—'}
            </span>
            {summary.sevenDayDelta !== null ? (
              <span>
                · 7 天 {summary.sevenDayDelta >= 0 ? '+' : ''}
                {formatCompactNumber(summary.sevenDayDelta)}
              </span>
            ) : null}
            <span>· {formatUpdateTimeLabel(summary.fetchedAt, todayDay)}</span>
          </div>

          {summary.benchmarkMedian !== null ? (
            <div
              className="sketch-feedback"
              style={{ fontSize: 'var(--text-secondary)' }}
              data-testid="blogger-median-comparison"
            >
              该博主近期作品中位数：{summary.metricLabel}{' '}
              <strong className="tabular-nums">
                {formatCompactNumber(summary.benchmarkMedian)}
              </strong>
              {summary.comparisonCopy ?? ''}
            </div>
          ) : null}

          {errorMsg ? (
            <div
              className="sketch-feedback sketch-feedback--error"
              role="alert"
              data-testid="blogger-error"
            >
              {errorMsg}
            </div>
          ) : null}
        </div>
      </SketchCard>

      <SketchCard variant="raised">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong style={{ fontSize: 'var(--text-section-title)' }}>
            近期代表作（{summary.sortedWorks.length} 条）
          </strong>
          {summary.sortedWorks.length === 0 ? (
            <p style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
              暂无缓存作品，点击右上角「刷新数据」拉取该博主近期内容。
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {summary.sortedWorks.map((w) => {
                const matched = findMatchingBenchmarkVideo(
                  benchmarkVideos,
                  w,
                  account.platform,
                );
                const workUrl = resolveBenchmarkWorkUrl(w, account.platform);
                return (
                  <div
                    key={w.id}
                    className="wb-schedule-entry-card"
                    data-testid={`blogger-work-${w.id}`}
                  >
                    <div className="wb-toolbar-row" style={{ alignItems: 'center' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 200px' }}>
                        {w.coverUrl && !failedCoverIds.has(w.id) ? (
                          <span className="wb-entry-thumb wb-entry-thumb--lg" aria-hidden="true">
                            <CachedMediaImage
                              src={w.coverUrl}
                              folder="workCovers"
                              cacheKey={`${account.id}_${w.id}`}
                              alt=""
                              onError={() =>
                                setFailedCoverIds((prev) => new Set(prev).add(w.id))
                              }
                            />
                          </span>
                        ) : null}
                        <strong className="wb-line-clamp-2" style={{ fontSize: 'var(--text-body)' }}>
                          {w.title}
                        </strong>
                      </div>
                      <div className="wb-inline-actions">
                        {workUrl ? (
                          <SketchButton
                            variant="inline"
                            size="sm"
                            onClick={() => void openExternalUrl(workUrl).catch(() => {})}
                          >
                            原链 ↗
                          </SketchButton>
                        ) : null}
                        {matched ? (
                          <SketchButton
                            variant="quiet"
                            size="sm"
                            style={{ color: 'var(--sketch-positive-green)', borderColor: 'var(--sketch-positive-green)' }}
                            onClick={() => onOpenVideo(matched.id)}
                            data-testid={`blogger-goto-study-${w.id}`}
                          >
                            去拉片
                          </SketchButton>
                        ) : (
                          <SketchButton
                            variant="quiet"
                            size="sm"
                            disabled={busyWorkId === w.id}
                            onClick={() => void handleDownloadForStudy(w)}
                            data-testid={`blogger-download-study-${w.id}`}
                          >
                            {busyWorkId === w.id ? '添加中…' : '下载拉片'}
                          </SketchButton>
                        )}
                      </div>
                    </div>
                    <div className="wb-meta-line tabular-nums">
                      {w.views !== null ? <span>播放 {formatCompactNumber(w.views)}</span> : null}
                      {w.likes !== null ? <span>· 赞 {formatCompactNumber(w.likes)}</span> : null}
                      {w.comments !== null ? <span>· 评论 {formatCompactNumber(w.comments)}</span> : null}
                      {w.publishedAt ? <span>· {extractLocalDateKey(w.publishedAt) ?? w.publishedAt.slice(0, 10)}</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SketchCard>
    </section>
  );
}

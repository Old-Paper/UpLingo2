import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  formatHeroFollowers,
  type FollowerMilestone,
  type FollowerTrendResult,
  type PublishedWorkItem,
} from '../../domain/followerTrends';
import { useModalDialog } from '../../hooks/useDesktopWindowPolish';
import { useToast } from '../../state/toast';
import { useOptionalWorkspace } from '../../state/workspace';
import {
  copyCanvasPngToClipboard,
  drawRoundedRect,
  exportCanvasPng,
  renderMediaKitCanvas,
  resolvePlatformHexColor,
  sampleThemeTokens,
  wrapCjkText,
  type MediaKitCardData,
} from '../../utils/canvasCardRenderer';
import {
  CreatorAvatar,
  DeltaBadge,
  NO_PUBLIC_VIEWS_PLATFORMS,
  PlatformLogo,
  SketchButton,
  formatCompactNumber,
  getPlatformChartColor,
  normalizePlatformName,
} from '../sketchbook';

export interface TodayShareCardModalProps {
  open: boolean;
  onClose: () => void;
  creatorLabel?: string;
  creatorAvatarUrl?: string | null;
  scopeTitle: string;
  dateLabel: string;
  periodDays: number;
  trend: FollowerTrendResult;
  milestone: FollowerMilestone | null;
  topWork: PublishedWorkItem | null;
  topWorkIsWithin30Days?: boolean;
}

function formatWorkHighlightMetric(work: PublishedWorkItem, compactUnit = false): string {
  const plat = normalizePlatformName(work.platform);
  if (!NO_PUBLIC_VIEWS_PLATFORMS.has(plat) && work.views !== null && work.views > 0) {
    return `${formatCompactNumber(work.views)} ${compactUnit ? '播' : '播放'}`;
  }
  if (work.likes !== null) {
    return `${formatCompactNumber(work.likes)} 赞`;
  }
  if (!NO_PUBLIC_VIEWS_PLATFORMS.has(plat) && work.views !== null) {
    return `${formatCompactNumber(work.views)} ${compactUnit ? '播' : '播放'}`;
  }
  return '';
}

function formatSignedDelta(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (val === 0) return '±0';
  return `${val > 0 ? '+' : ''}${val.toLocaleString('zh-CN')}`;
}

export function TodayShareCardModal({
  open,
  onClose,
  creatorLabel,
  creatorAvatarUrl = null,
  scopeTitle,
  dateLabel,
  periodDays,
  trend,
  milestone,
  topWork,
  topWorkIsWithin30Days = true,
}: TodayShareCardModalProps) {
  const resolvedCreatorLabel = creatorLabel?.trim() || '我的频道';
  const headerLabel = scopeTitle.startsWith(resolvedCreatorLabel)
    ? scopeTitle
    : `${resolvedCreatorLabel} · ${scopeTitle}`;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const workspace = useOptionalWorkspace();
  const snapshot = workspace?.snapshot ?? null;
  const { showExportNotice } = useToast();
  const [template, setTemplate] = useState<'daily' | 'mediakit'>('daily');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const timerRef = useRef<number | null>(null);

  useModalDialog(dialogRef, open);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setStatusMessage(null);
      setExporting(false);
      setTemplate('daily');
    }
  }, [open]);

  const flashStatus = (msg: string) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    setStatusMessage(msg);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setStatusMessage(null);
    }, 2600);
  };

  const periodDelta = useMemo(
    () =>
      open
        ? (trend.periodDelta ??
          trend.continuousPeriodDelta ??
          trend.rangeGain?.value ??
          trend.continuousRangeGain?.value ??
          null)
        : null,
    [open, trend],
  );
  const todayDelta = open ? (trend.todayDelta ?? trend.continuousTodayDelta) : null;
  const heroTotalText = open ? formatHeroFollowers(trend.currentFollowers) : '';
  const topPlatforms = useMemo(
    () =>
      open
        ? [...trend.platformSeries]
            .sort((a, b) => (b.currentFollowers ?? 0) - (a.currentFollowers ?? 0))
            .slice(0, 4)
        : [],
    [open, trend.platformSeries],
  );

  const mediaKitData = useMemo<MediaKitCardData>(() => {
    const computeMedian = (nums: number[]): number | null => {
      if (nums.length === 0) return null;
      const sorted = [...nums].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? sorted[mid]!
        : (sorted[mid - 1]! + sorted[mid]!) / 2;
    };

    const allowedPlatforms = new Set(
      trend.platformSeries.map((series) => normalizePlatformName(series.platform)),
    );
    const collected: Array<{
      platform: string;
      title: string;
      publishedAt: string | null;
      views: number | null;
      likes: number | null;
      comments: number | null;
      shares: number | null;
      collects: number | null;
    }> = [];

    if (snapshot) {
      for (const account of snapshot.accounts) {
        if (
          allowedPlatforms.size > 0 &&
          !allowedPlatforms.has(normalizePlatformName(account.platform))
        ) {
          continue;
        }
        const brandLabel = account.brand?.trim() || '';
        if (
          creatorLabel &&
          creatorLabel.trim() &&
          creatorLabel !== '全部品牌' &&
          creatorLabel !== '我的频道' &&
          brandLabel &&
          brandLabel !== creatorLabel.trim()
        ) {
          continue;
        }
        const works = snapshot.followerWorks[account.id] ?? [];
        for (const w of works) {
          collected.push({
            platform: account.platform,
            title: w.title,
            publishedAt: w.publishedAt ?? w.fetchedAt ?? null,
            views: w.views,
            likes: w.likes,
            comments: w.comments,
            shares: w.shares,
            collects: w.collects,
          });
        }
      }
    }

    if (collected.length === 0 && topWork) {
      collected.push({
        platform: topWork.platform,
        title: topWork.title,
        publishedAt: topWork.publishedAt ?? null,
        views: topWork.views,
        likes: topWork.likes,
        comments: topWork.comments,
        shares: topWork.shares,
        collects: topWork.collects,
      });
    }

    collected.sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
    const recentSample = collected.slice(0, 10);

    const viewsSamples = recentSample
      .map((w) => w.views)
      .filter((v): v is number => v !== null && v > 0);
    const engagementSamples = recentSample
      .filter((w) => w.views !== null && w.views > 0)
      .map((w) => {
        const interactions =
          (w.likes ?? 0) + (w.comments ?? 0) + (w.shares ?? 0) + (w.collects ?? 0);
        return (interactions / Math.max(1, w.views!)) * 100;
      });

    const topWorks = [...recentSample]
      .sort(
        (a, b) =>
          (b.views ?? 0) + (b.likes ?? 0) * 15 - ((a.views ?? 0) + (a.likes ?? 0) * 15),
      )
      .slice(0, 3)
      .map((w) => {
        const metricLabel =
          !NO_PUBLIC_VIEWS_PLATFORMS.has(normalizePlatformName(w.platform)) &&
          w.views !== null &&
          w.views > 0
            ? `${formatCompactNumber(w.views)} 播放`
            : w.likes !== null && w.likes > 0
              ? `${formatCompactNumber(w.likes)} 赞`
              : '表现稳定';
        return {
          platform: w.platform,
          title: w.title,
          metricLabel,
        };
      });

    return {
      creatorLabel: resolvedCreatorLabel,
      scopeTitle,
      dateLabel,
      totalFollowers: trend.currentFollowers,
      thirtyDayDelta: periodDelta,
      medianViews: computeMedian(viewsSamples),
      medianEngagementPct: computeMedian(engagementSamples),
      sampleWorkCount: recentSample.length,
      platforms: topPlatforms.map((s) => ({
        platform: s.platform,
        followers: s.currentFollowers,
        periodDelta: s.periodDelta,
      })),
      topWorks,
    };
  }, [
    creatorLabel,
    dateLabel,
    periodDelta,
    resolvedCreatorLabel,
    scopeTitle,
    snapshot,
    topPlatforms,
    topWork,
    trend.currentFollowers,
    trend.platformSeries,
  ]);

  const buildPlainTextSummary = (): string => {
    if (template === 'mediakit') {
      const lines: string[] = [
        `【Live Media Kit · ${resolvedCreatorLabel}】${dateLabel}`,
        `全网矩阵粉丝：${heroTotalText}${
          periodDelta !== null ? `（近 ${periodDays} 天 ${formatSignedDelta(periodDelta)}）` : ''
        }`,
      ];
      if (mediaKitData.medianViews !== null) {
        lines.push(
          `近 ${Math.max(1, mediaKitData.sampleWorkCount)} 期中位播放：${formatCompactNumber(
            mediaKitData.medianViews,
          )}`,
        );
      }
      if (mediaKitData.medianEngagementPct !== null) {
        lines.push(`近 ${Math.max(1, mediaKitData.sampleWorkCount)} 期中位互动率：${mediaKitData.medianEngagementPct.toFixed(1)}%`);
      }
      if (mediaKitData.topWorks.length > 0) {
        lines.push(
          `近期高光：\n${mediaKitData.topWorks
            .map((w, idx) => `${idx + 1}. [${w.platform}] ${w.title} · ${w.metricLabel}`)
            .join('\n')}`,
        );
      }
      return lines.join('\n');
    }
    const lines: string[] = [
      `【${resolvedCreatorLabel} · 增长战报】${dateLabel}`,
      `${headerLabel}：${heroTotalText}`,
    ];
    const deltaParts: string[] = [];
    if (todayDelta !== null) deltaParts.push(`今日 ${formatSignedDelta(todayDelta)}`);
    if (periodDelta !== null) deltaParts.push(`近 ${periodDays} 天 ${formatSignedDelta(periodDelta)}`);
    if (deltaParts.length > 0) lines.push(deltaParts.join(' · '));
    if (milestone) {
      lines.push(
        `下一关口 ${formatCompactNumber(milestone.target)}（进度 ${Math.round(milestone.progress * 100)}%，还差 ${milestone.remaining.toLocaleString('zh-CN')}）`,
      );
    }
    if (topPlatforms.length > 0) {
      lines.push(
        `平台分布：${topPlatforms
          .map(
            (s) =>
              `${s.platform} ${s.currentFollowers !== null ? formatCompactNumber(s.currentFollowers) : '—'}${
                s.periodDelta !== null ? ` (${formatSignedDelta(s.periodDelta)})` : ''
              }`,
          )
          .join(' / ')}`,
      );
    }
    if (topWork) {
      const metric = formatWorkHighlightMetric(topWork, false);
      const label = topWorkIsWithin30Days ? '近 30 天代表作' : '近期代表作';
      lines.push(`${label}：「${topWork.title}」${metric ? ` · ${metric}` : ''}`);
    }
    return lines.join('\n');
  };

  const renderCardCanvas = (): HTMLCanvasElement | null => {
    if (template === 'mediakit') {
      return renderMediaKitCanvas(mediaKitData);
    }
    const tokens = sampleThemeTokens();
    const w = 640;
    const h = 440;
    const dpr = 2;
    const canvas = document.createElement('canvas');
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = tokens.paper;
    ctx.fillRect(0, 0, w, h);

    // Inner Bento frame
    ctx.fillStyle = tokens.cardPaper;
    drawRoundedRect(ctx, 24, 24, w - 48, h - 48, 18);
    ctx.fill();
    ctx.strokeStyle = tokens.inkBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Header
    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `600 13px ${tokens.fontSans}`;
    ctx.fillText(headerLabel, 52, 62);
    ctx.textAlign = 'right';
    ctx.font = `500 12px ${tokens.fontSans}`;
    ctx.fillText(dateLabel, w - 52, 62);
    ctx.textAlign = 'left';

    // Hero Number
    ctx.fillStyle = tokens.ink;
    ctx.font = `600 44px ${tokens.fontSans}`;
    ctx.fillText(heroTotalText, 52, 122);

    // Deltas respecting trendColorScheme (--sketch-delta-up / --sketch-delta-down)
    const deltaSegments: Array<{ label: string; value: number }> = [];
    if (todayDelta !== null) {
      deltaSegments.push({ label: `今日 ${formatSignedDelta(todayDelta)}`, value: todayDelta });
    }
    if (periodDelta !== null) {
      deltaSegments.push({
        label: `近 ${periodDays} 天 ${formatSignedDelta(periodDelta)}`,
        value: periodDelta,
      });
    }
    if (deltaSegments.length > 0) {
      ctx.font = `600 14px ${tokens.fontSans}`;
      let dx = 52;
      deltaSegments.forEach((seg, idx) => {
        if (idx > 0) {
          ctx.fillStyle = tokens.inkMuted;
          ctx.fillText(' · ', dx, 152);
          dx += ctx.measureText(' · ').width;
        }
        ctx.fillStyle =
          seg.value > 0
            ? tokens.deltaUp
            : seg.value < 0
              ? tokens.deltaDown
              : tokens.inkMuted;
        ctx.fillText(seg.label, dx, 152);
        dx += ctx.measureText(seg.label).width;
      });
    }

    // Milestone bar
    let cursorY = 176;
    if (milestone) {
      const barW = w - 104;
      ctx.fillStyle = tokens.subtlePaper;
      drawRoundedRect(ctx, 52, cursorY, barW, 7, 4);
      ctx.fill();

      ctx.fillStyle = tokens.brandBlue;
      drawRoundedRect(ctx, 52, cursorY, Math.max(12, barW * milestone.progress), 7, 4);
      ctx.fill();

      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `500 12px ${tokens.fontSans}`;
      ctx.fillText(
        `距 ${formatCompactNumber(milestone.target)} 还差 ${milestone.remaining.toLocaleString('zh-CN')}`,
        52,
        cursorY + 24,
      );
      cursorY += 46;
    } else {
      cursorY += 10;
    }

    // Platform 2x2 grid
    const colW = (w - 118) / 2;
    topPlatforms.forEach((plat, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const px = 52 + col * (colW + 14);
      const py = cursorY + row * 56;
      ctx.fillStyle = tokens.subtlePaper;
      drawRoundedRect(ctx, px, py, colW, 46, 10);
      ctx.fill();

      // Subtle platform accent bar on top edge
      ctx.fillStyle = resolvePlatformHexColor(plat.platform, tokens.isDark);
      drawRoundedRect(ctx, px + 12, py, 28, 2.5, 1.5);
      ctx.fill();

      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `500 12px ${tokens.fontSans}`;
      ctx.fillText(plat.platform, px + 14, py + 28);

      ctx.textAlign = 'right';
      const valText =
        plat.currentFollowers !== null
          ? plat.currentFollowers.toLocaleString('zh-CN')
          : '—';
      const deltaStr =
        plat.periodDelta !== null && plat.periodDelta !== 0
          ? formatSignedDelta(plat.periodDelta)
          : '';
      if (deltaStr) {
        ctx.font = `500 12px ${tokens.fontSans}`;
        ctx.fillStyle =
          (plat.periodDelta ?? 0) > 0 ? tokens.deltaUp : tokens.deltaDown;
        ctx.fillText(deltaStr, px + colW - 14, py + 28);
        const deltaW = ctx.measureText(deltaStr).width;
        ctx.fillStyle = tokens.ink;
        ctx.font = `600 14px ${tokens.fontSans}`;
        ctx.fillText(valText, px + colW - 14 - deltaW - 8, py + 28);
      } else {
        ctx.fillStyle = tokens.ink;
        ctx.font = `600 14px ${tokens.fontSans}`;
        ctx.fillText(valText, px + colW - 14, py + 28);
      }
      ctx.textAlign = 'left';
    });

    // Footer signature & 30-day highlight work
    ctx.strokeStyle = tokens.inkFaint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(52, h - 68);
    ctx.lineTo(w - 52, h - 68);
    ctx.stroke();

    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `500 12px ${tokens.fontSans}`;
    const workMetric = topWork ? formatWorkHighlightMetric(topWork, true) : '';
    const workPrefix = topWorkIsWithin30Days ? '近 30 天高光' : '代表作';
    const footerRaw = topWork
      ? `${workPrefix}：「${topWork.title}」${workMetric ? ` · ${workMetric}` : ''}`
      : `${resolvedCreatorLabel} · 创作者增长记录`;
    const attrText = '积微 Inchwise';
    const attrWidth = ctx.measureText(attrText).width;
    const footerLines = wrapCjkText(ctx, footerRaw, w - 120 - attrWidth, 1);
    ctx.fillText(footerLines[0] ?? footerRaw, 52, h - 44);
    ctx.textAlign = 'right';
    ctx.font = `500 10.5px ${tokens.fontSans}`;
    ctx.fillText(attrText, w - 52, h - 44);
    ctx.textAlign = 'left';

    return canvas;
  };

  const handleCopyText = async () => {
    try {
      await navigator.clipboard?.writeText(buildPlainTextSummary());
      flashStatus('已复制文字战报到剪贴板 ✓');
    } catch {
      flashStatus('复制失败，请检查剪贴板权限');
    }
  };

  const handleCopyImage = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const canvas = renderCardCanvas();
      if (!canvas) {
        flashStatus('当前环境不支持生成图片');
        return;
      }
      const ok = await copyCanvasPngToClipboard(canvas);
      flashStatus(
        ok
          ? '已复制高清战报图片到剪贴板 ✓'
          : '当前浏览器不支持复制图片，请点击导出 PNG',
      );
    } catch {
      flashStatus('复制图片失败，请尝试导出 PNG');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadPng = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const canvas = renderCardCanvas();
      if (!canvas) {
        flashStatus('当前环境不支持生成图片');
        return;
      }
      const fileName =
        template === 'mediakit'
          ? `inchwise-mediakit-${dateLabel.replace(/\s+/g, '-')}.png`
          : `inchwise-card-${dateLabel.replace(/\s+/g, '-')}.png`;
      const outcome = await exportCanvasPng(canvas, fileName);
      let thumbnailDataUrl: string | null = null;
      try {
        thumbnailDataUrl = canvas.toDataURL('image/png');
      } catch {
        thumbnailDataUrl = null;
      }
      showExportNotice({
        fileName,
        savedPath: outcome.savedPath,
        thumbnailDataUrl,
        onRecopy: handleCopyImage,
      });
      flashStatus(
        outcome.savedPath
          ? '已保存 2x 高清 PNG 至「下载」文件夹 ✓'
          : '已导出 2x 高清 PNG 战报 ✓',
      );
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : '导出 PNG 失败');
    } finally {
      setExporting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sketch-dialog sketch-share-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="today-share-card-modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      {open ? (
        <>
          <div className="sketch-dialog-header">
            <div>
              <h2 id={titleId} className="sketch-dialog-title">
                今日创作者增长战报
              </h2>
              <p className="sketch-dialog-subtitle">
                克制的纸感排版，适合直接复制图片发群或导出高清 PNG 留档
              </p>
            </div>
            <button
              type="button"
              className="sketch-dialog-close-btn"
              aria-label="关闭战报预览"
              onClick={onClose}
              data-testid="today-share-close-btn"
            >
              ×
            </button>
          </div>

          <div className="sketch-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div className="sketch-share-template-tabs" role="group" aria-label="战报模板">
                <button
                  type="button"
                  className="sketch-share-template-btn"
                  aria-pressed={template === 'daily'}
                  data-testid="share-template-daily"
                  onClick={() => setTemplate('daily')}
                >
                  每日战报
                </button>
                <button
                  type="button"
                  className="sketch-share-template-btn"
                  aria-pressed={template === 'mediakit'}
                  data-testid="share-template-mediakit"
                  onClick={() => setTemplate('mediakit')}
                >
                  商单报价卡 Media Kit
                </button>
              </div>
              <span style={{ fontSize: '11.5px', color: 'var(--sketch-ink-muted)' }}>
                {template === 'mediakit' ? '基于近 10 期历史快照核验' : '适合发群同步今日涨粉进展'}
              </span>
            </div>

            {template === 'mediakit' ? (
              <div
                className="sketch-bento-share-card sketch-media-kit-card"
                data-testid="today-share-mediakit-preview"
              >
                <div className="sketch-bento-share-top">
                  <span className="sketch-bento-share-brand">
                    <CreatorAvatar
                      label={resolvedCreatorLabel}
                      avatarUrl={creatorAvatarUrl}
                      size={20}
                    />
                    <span>LIVE MEDIA KIT · {headerLabel}</span>
                  </span>
                  <span className="sketch-bento-share-date tabular-nums">{dateLabel}</span>
                </div>

                <div className="sketch-media-kit-kpis">
                  <div className="sketch-media-kit-kpi">
                    <span className="sketch-media-kit-kpi-label">全网矩阵粉丝</span>
                    <span className="sketch-media-kit-kpi-val tabular-nums">{heroTotalText}</span>
                    <span className="sketch-media-kit-kpi-sub tabular-nums">
                      {periodDelta !== null
                        ? `近 ${periodDays} 天 ${formatSignedDelta(periodDelta)}`
                        : '跨平台核验口径'}
                    </span>
                  </div>
                  <div className="sketch-media-kit-kpi">
                    <span className="sketch-media-kit-kpi-label">
                      近 {Math.max(1, mediaKitData.sampleWorkCount)} 期中位播放
                    </span>
                    <span className="sketch-media-kit-kpi-val tabular-nums">
                      {mediaKitData.medianViews !== null
                        ? formatCompactNumber(mediaKitData.medianViews)
                        : '—'}
                    </span>
                    <span className="sketch-media-kit-kpi-sub">自然流量稳定水位</span>
                  </div>
                  <div className="sketch-media-kit-kpi">
                    <span className="sketch-media-kit-kpi-label">
                      近 {Math.max(1, mediaKitData.sampleWorkCount)} 期中位互动率
                    </span>
                    <span className="sketch-media-kit-kpi-val tabular-nums">
                      {mediaKitData.medianEngagementPct !== null
                        ? `${mediaKitData.medianEngagementPct.toFixed(1)}%`
                        : '—'}
                    </span>
                    <span className="sketch-media-kit-kpi-sub">赞评转藏 / 播放均值</span>
                  </div>
                </div>

                {topPlatforms.length > 0 ? (
                  <div className="sketch-bento-share-grid">
                    {topPlatforms.map((plat) => (
                      <div
                        key={plat.platform}
                        className="sketch-bento-share-cell"
                        style={{
                          borderTop: `2px solid ${getPlatformChartColor(plat.platform)}`,
                        }}
                      >
                        <div className="sketch-bento-share-cell-head">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <PlatformLogo platform={plat.platform} size={14} />
                            <strong>{plat.platform}</strong>
                          </span>
                          {plat.periodDelta !== null && plat.periodDelta !== 0 ? (
                            <DeltaBadge delta={plat.periodDelta} variant="inline" />
                          ) : null}
                        </div>
                        <div className="sketch-bento-share-cell-val tabular-nums">
                          {plat.currentFollowers !== null
                            ? plat.currentFollowers.toLocaleString('zh-CN')
                            : '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {mediaKitData.topWorks.length > 0 ? (
                  <div className="sketch-bento-share-work" data-testid="today-share-mediakit-works">
                    <span className="sketch-bento-share-work-label">近期 Top {mediaKitData.topWorks.length} 代表作品</span>
                    {mediaKitData.topWorks.map((work, idx) => (
                      <div key={`${work.platform}-${work.title}-${idx}`} className="sketch-bento-share-work-row">
                        <span className="sketch-bento-share-work-title">
                          [{work.platform}] {work.title}
                        </span>
                        <span className="tabular-nums" style={{ flexShrink: 0 }}>
                          {work.metricLabel}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '11px',
                    color: 'var(--sketch-ink-muted)',
                    opacity: 0.8,
                  }}
                >
                  <span>本机历史快照核验 · 非人工改图</span>
                  <span>积微 Inchwise</span>
                </div>
              </div>
            ) : (
            <div className="sketch-bento-share-card" data-testid="today-share-bento-preview">
              <div className="sketch-bento-share-top">
                <span className="sketch-bento-share-brand">
                  <CreatorAvatar
                    label={resolvedCreatorLabel}
                    avatarUrl={creatorAvatarUrl}
                    size={20}
                  />
                  <span>{headerLabel}</span>
                </span>
                <span className="sketch-bento-share-date tabular-nums">{dateLabel}</span>
              </div>

              <div className="sketch-bento-share-hero">
                <span className="sketch-bento-share-total tabular-nums">{heroTotalText}</span>
                <div className="sketch-bento-share-deltas">
                  {todayDelta !== null ? (
                    <DeltaBadge delta={todayDelta} prefix="今天 " variant="pill" size="md" />
                  ) : null}
                  {periodDelta !== null ? (
                    <DeltaBadge
                      delta={periodDelta}
                      prefix={`近 ${periodDays} 天 `}
                      variant="pill"
                      size="md"
                    />
                  ) : null}
                </div>
              </div>

              {milestone ? (
                <div className="sketch-bento-share-milestone">
                  <div className="sketch-progress-track" style={{ height: 6, border: 0 }}>
                    <div
                      className="sketch-progress-fill"
                      style={{ width: `${Math.max(4, Math.round(milestone.progress * 100))}%` }}
                    />
                  </div>
                  <div className="sketch-bento-share-milestone-meta tabular-nums">
                    <span>
                      下一里程碑 <strong>{formatCompactNumber(milestone.target)}</strong>
                    </span>
                    <span>
                      已完成 {Math.round(milestone.progress * 100)}% · 还差{' '}
                      {milestone.remaining.toLocaleString('zh-CN')}
                    </span>
                  </div>
                </div>
              ) : null}

              {topPlatforms.length > 0 ? (
                <div className="sketch-bento-share-grid">
                  {topPlatforms.map((plat) => (
                    <div
                      key={plat.platform}
                      className="sketch-bento-share-cell"
                      style={{
                        borderTop: `2px solid ${getPlatformChartColor(plat.platform)}`,
                      }}
                    >
                      <div className="sketch-bento-share-cell-head">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <PlatformLogo platform={plat.platform} size={14} />
                          <strong>{plat.platform}</strong>
                        </span>
                        {plat.periodDelta !== null && plat.periodDelta !== 0 ? (
                          <DeltaBadge delta={plat.periodDelta} variant="inline" />
                        ) : null}
                      </div>
                      <div className="sketch-bento-share-cell-val tabular-nums">
                        {plat.currentFollowers !== null
                          ? plat.currentFollowers.toLocaleString('zh-CN')
                          : '—'}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {topWork ? (
                <div className="sketch-bento-share-work" data-testid="today-share-top-work">
                  <span className="sketch-bento-share-work-label">
                    {topWorkIsWithin30Days ? '近 30 天高光作品' : '近期代表作'}
                  </span>
                  <div className="sketch-bento-share-work-row">
                    <span className="sketch-bento-share-work-title">「{topWork.title}」</span>
                    <span className="tabular-nums" style={{ flexShrink: 0 }}>
                      {formatWorkHighlightMetric(topWork, false)}
                    </span>
                  </div>
                </div>
              ) : null}

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  fontSize: '11px',
                  color: 'var(--sketch-ink-muted)',
                  opacity: 0.78,
                }}
              >
                <span>积微 Inchwise</span>
              </div>
            </div>
            )}
          </div>

          <div className="sketch-dialog-footer">
            <span
              style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }}
              role="status"
              data-testid="today-share-status"
            >
              {statusMessage ?? '全部数据均由本机计算生成，零外网上传'}
            </span>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => void handleCopyText()}
                data-testid="today-share-copy-text-btn"
              >
                复制文字
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                disabled={exporting}
                onClick={() => void handleCopyImage()}
                data-testid="today-share-copy-image-btn"
              >
                复制图片
              </SketchButton>
              <SketchButton
                variant="primaryInk"
                size="sm"
                disabled={exporting}
                onClick={() => void handleDownloadPng()}
                data-testid="today-share-download-png-btn"
              >
                {exporting ? '生成中…' : '导出高清 PNG'}
              </SketchButton>
            </div>
          </div>
        </>
      ) : null}
    </dialog>
  );
}

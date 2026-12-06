import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getBrandCommentInsights,
  type BrandCommentInsightsDto,
  type WorkspaceSnapshotDto,
} from '../../api';
import { useModalDialog } from '../../hooks/useDesktopWindowPolish';
import {
  copyCanvasPngToClipboard,
  drawRoundedRect,
  exportCanvasPng,
  sampleThemeTokens,
  wrapCjkText,
} from '../../utils/canvasCardRenderer';
import { formatCompactNumber, SketchButton, SketchCard } from '../sketchbook';
import { addDaysToCivilDay, getLocalTodayDay } from '../../domain/followerTrends';
import {
  computeReviewPatterns,
  computeWeeklyReport,
  formatWeeklyReportMarkdown,
  getDefaultReportWeekStart,
  getMondayOfWeek,
  type ReviewWorkItem,
} from '../../domain/workReview';

export type InsightsModalTab = 'patterns' | 'weekly';

export interface ReviewInsightsModalProps {
  open: boolean;
  initialTab: InsightsModalTab;
  onClose: () => void;
  snapshot: WorkspaceSnapshotDto | null;
  works: ReviewWorkItem[];
  availableBrands: string[];
  initialBrand: string | null;
}

export function ReviewInsightsModal({
  open,
  initialTab,
  onClose,
  snapshot,
  works,
  availableBrands,
  initialBrand,
}: ReviewInsightsModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<InsightsModalTab>(initialTab);
  const [brandFilter, setBrandFilter] = useState<string | null>(initialBrand);
  const [brandInsights, setBrandInsights] = useState<BrandCommentInsightsDto | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);

  const todayDay = getLocalTodayDay();
  const currentMonday = getMondayOfWeek(todayDay);
  const [weekStart, setWeekStart] = useState<string>(() =>
    getDefaultReportWeekStart(todayDay),
  );
  const [copied, setCopied] = useState(false);
  const [pngStatus, setPngStatus] = useState<string | null>(null);
  const [exportingPng, setExportingPng] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setBrandFilter(initialBrand);
      setWeekStart(getDefaultReportWeekStart(todayDay));
      setCopied(false);
      setPngStatus(null);
      setExportingPng(false);
    }
  }, [open, initialTab, initialBrand, todayDay]);

  useModalDialog(dialogRef, open);

  useEffect(() => {
    if (!open || tab !== 'patterns') return;
    let active = true;
    setLoadingInsights(true);
    void getBrandCommentInsights(brandFilter)
      .then((res) => {
        if (active) setBrandInsights(res);
      })
      .catch(() => {
        if (active) setBrandInsights(null);
      })
      .finally(() => {
        if (active) setLoadingInsights(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab, brandFilter]);

  const patterns = useMemo(
    () => computeReviewPatterns(works, brandFilter),
    [works, brandFilter],
  );

  const weeklyReport = useMemo(
    () => computeWeeklyReport(snapshot, works, weekStart, brandFilter),
    [snapshot, works, weekStart, brandFilter],
  );

  const weeklyMarkdown = useMemo(
    () => formatWeeklyReportMarkdown(weeklyReport, brandFilter),
    [weeklyReport, brandFilter],
  );

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard?.writeText(weeklyMarkdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  const handleDownloadMarkdown = () => {
    const blob = new Blob([weeklyMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inchwise-weekly-${weeklyReport.weekStart}.md`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 500);
  };

  const renderWeeklyBentoCanvas = (): HTMLCanvasElement | null => {
    const tokens = sampleThemeTokens();
    const w = 680;
    const dpr = 2;
    const topWorks = weeklyReport.topWorks.slice(0, 5);
    const steps = weeklyReport.nextSteps.slice(0, 4);
    const h = Math.max(
      400,
      210 + topWorks.length * 32 + (steps.length > 0 ? 44 + steps.length * 24 : 0) + 64,
    );
    const canvas = document.createElement('canvas');
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = tokens.paper;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = tokens.cardPaper;
    drawRoundedRect(ctx, 24, 24, w - 48, h - 48, 18);
    ctx.fill();
    ctx.strokeStyle = tokens.inkBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Header
    const weeklyCreatorLabel = brandFilter
      ? brandFilter
      : availableBrands.length === 1
        ? availableBrands[0]
        : availableBrands.length > 1
          ? `${availableBrands[0]} 等 ${availableBrands.length} 个频道`
          : '我的频道';
    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `600 12.5px ${tokens.fontSans}`;
    ctx.fillText(
      `${weeklyCreatorLabel} · 创作周报`,
      52,
      62,
    );
    ctx.textAlign = 'right';
    ctx.font = `500 12px ${tokens.fontSans}`;
    ctx.fillText(`${weeklyReport.weekStart} ~ ${weeklyReport.weekEnd}`, w - 52, 62);
    ctx.textAlign = 'left';

    // 3 Bento KPI tiles
    const kpiW = (w - 104 - 20) / 3;
    const kpis = [
      {
        label: '本周净增粉丝',
        value:
          weeklyReport.followerDelta !== null
            ? `${weeklyReport.followerDelta >= 0 ? '+' : ''}${weeklyReport.followerDelta.toLocaleString('zh-CN')}`
            : '—',
        color:
          weeklyReport.followerDelta !== null && weeklyReport.followerDelta > 0
            ? tokens.deltaUp
            : weeklyReport.followerDelta !== null && weeklyReport.followerDelta < 0
              ? tokens.deltaDown
              : tokens.ink,
      },
      {
        label: '本周发布作品',
        value: `${weeklyReport.publishedCount} 条`,
        color: tokens.ink,
      },
      {
        label: '已完成复盘',
        value: `${weeklyReport.reviewedCount} 条`,
        color: tokens.positiveGreen,
      },
    ];
    kpis.forEach((k, idx) => {
      const kx = 52 + idx * (kpiW + 10);
      ctx.fillStyle = tokens.subtlePaper;
      drawRoundedRect(ctx, kx, 82, kpiW, 64, 10);
      ctx.fill();
      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `500 11.5px ${tokens.fontSans}`;
      ctx.fillText(k.label, kx + 14, 104);
      ctx.fillStyle = k.color;
      ctx.font = `600 22px ${tokens.fontSans}`;
      ctx.fillText(k.value, kx + 14, 134);
    });

    let y = 174;
    if (topWorks.length > 0) {
      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `600 12px ${tokens.fontSans}`;
      ctx.fillText('本周重点作品', 52, y);
      y += 14;
      for (const item of topWorks) {
        ctx.fillStyle = tokens.subtlePaper;
        drawRoundedRect(ctx, 52, y, w - 104, 26, 7);
        ctx.fill();
        ctx.fillStyle = tokens.ink;
        ctx.font = `500 12px ${tokens.fontSans}`;
        const label = `[${item.platform}] ${item.title}`;
        const wrapped = wrapCjkText(ctx, label, w - 250, 1);
        ctx.fillText(wrapped[0] ?? label, 62, y + 17);
        ctx.textAlign = 'right';
        ctx.fillStyle = tokens.inkMuted;
        const metric =
          item.value !== null
            ? `${formatCompactNumber(item.value)} ${item.basis}${item.paceLabel ? ` · ${item.paceLabel}` : ''}`
            : '暂无数据';
        ctx.fillText(metric, w - 62, y + 17);
        ctx.textAlign = 'left';
        y += 32;
      }
    }

    if (steps.length > 0) {
      y += 10;
      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `600 12px ${tokens.fontSans}`;
      ctx.fillText('下周改进清单', 52, y);
      y += 18;
      ctx.fillStyle = tokens.ink;
      ctx.font = `400 12px ${tokens.fontSans}`;
      for (const step of steps) {
        const lines = wrapCjkText(ctx, `· ${step}`, w - 108, 1);
        ctx.fillText(lines[0] ?? step, 56, y);
        y += 22;
      }
    }

    ctx.strokeStyle = tokens.inkFaint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(52, h - 62);
    ctx.lineTo(w - 52, h - 62);
    ctx.stroke();

    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `500 11.5px ${tokens.fontSans}`;
    ctx.fillText('积微 Inchwise · 本地创作者周复盘', 52, h - 42);
    return canvas;
  };

  const handleCopyWeeklyPng = async () => {
    if (exportingPng) return;
    setExportingPng(true);
    try {
      const canvas = renderWeeklyBentoCanvas();
      if (!canvas) {
        setPngStatus('当前环境不支持生成长图');
        return;
      }
      const ok = await copyCanvasPngToClipboard(canvas);
      setPngStatus(ok ? '已复制周报长图 ✓' : '请点击导出周报 PNG');
    } catch {
      setPngStatus('复制图片失败');
    } finally {
      setExportingPng(false);
    }
  };

  const handleExportWeeklyPng = async () => {
    if (exportingPng) return;
    setExportingPng(true);
    try {
      const canvas = renderWeeklyBentoCanvas();
      if (!canvas) {
        setPngStatus('当前环境不支持生成长图');
        return;
      }
      const outcome = await exportCanvasPng(
        canvas,
        `inchwise-weekly-${weeklyReport.weekStart}.png`,
      );
      setPngStatus(
        outcome.savedPath ? '周报长图已保存至「下载」✓' : '已导出周报 PNG ✓',
      );
    } catch (err) {
      setPngStatus(err instanceof Error ? err.message : '导出 PNG 失败');
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sketch-dialog"
      role="dialog"
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      data-testid="review-insights-dialog"
    >
      <div className="sketch-dialog-header">
        <div>
          <h2 className="sketch-dialog-title">
            {tab === 'patterns' ? '内容规律与观众问题' : '创作周报'}
          </h2>
          <p className="sketch-dialog-subtitle">
            {tab === 'patterns'
              ? '汇总发布满 7 天作品的表现规律与评论高频提问'
              : `${weeklyReport.weekStart} ~ ${weeklyReport.weekEnd}`}
          </p>
        </div>
        <div className="wb-inline-actions">
          <div className="sketch-segmented-group" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'patterns'}
              className="sketch-segmented-btn"
              onClick={() => setTab('patterns')}
              data-testid="insights-tab-patterns"
            >
              看规律
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'weekly'}
              className="sketch-segmented-btn"
              onClick={() => setTab('weekly')}
              data-testid="insights-tab-weekly"
            >
              周报
            </button>
          </div>
          <SketchButton variant="quiet" size="sm" onClick={onClose}>
            关闭
          </SketchButton>
        </div>
      </div>

      <div className="sketch-dialog-body sketch-scrollable">
        {availableBrands.length >= 2 ? (
          <div className="wb-toolbar-row">
            <label className="sketch-field-label" htmlFor="insights-brand-select">
              品牌范围
            </label>
            <select
              id="insights-brand-select"
              className="sketch-select"
              value={brandFilter ?? ''}
              onChange={(e) => setBrandFilter(e.target.value || null)}
            >
              <option value="">全部账号</option>
              {availableBrands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {tab === 'patterns' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="review-patterns-body">
            {!patterns.enoughSamples ? (
              <SketchCard variant="subtle">
                <p style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
                  发布满 7 天的作品目前只有 {patterns.sampleCount} 条（至少需要 8 条才能归纳规律）。
                </p>
              </SketchCard>
            ) : (
              patterns.dimensions.map((dim) => (
                <SketchCard key={dim.title} variant="subtle">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <strong>{dim.title}</strong>
                    <span style={{ fontSize: 'var(--text-secondary)' }}>{dim.summary}</span>
                  </div>
                </SketchCard>
              ))
            )}

            {patterns.commonShortcomings.length > 0 ? (
              <SketchCard variant="subtle">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <strong>复盘高频自检问题</strong>
                  <div className="sketch-chip-row">
                    {patterns.commonShortcomings.map((item) => (
                      <span key={item.label} className="sketch-chip tabular-nums">
                        {item.label} ({item.count})
                      </span>
                    ))}
                  </div>
                </div>
              </SketchCard>
            ) : null}

            <SketchCard variant="subtle" data-testid="review-brand-comment-insights">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <strong>观众在问</strong>
                {loadingInsights ? (
                  <span style={{ fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
                    正在汇总评论区提问…
                  </span>
                ) : !brandInsights ? (
                  <span style={{ fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
                    暂无跨作品评论洞察数据，先在单条作品拉取或导入评论后再看。
                  </span>
                ) : (
                  <>
                    <span style={{ fontSize: 'var(--text-secondary)' }}>
                      覆盖 {brandInsights.works} 条作品 · {brandInsights.insights.summary}
                    </span>
                    {brandInsights.insights.questions.length > 0 ? (
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--text-secondary)' }}>
                        {brandInsights.insights.questions.slice(0, 6).map((q, idx) => (
                          <li key={idx}>
                            {q.text}（{q.likes} 赞）
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                )}
              </div>
            </SketchCard>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="review-weekly-body">
            <div className="wb-toolbar-row">
              <div className="wb-inline-actions">
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => setWeekStart((w) => addDaysToCivilDay(w, -7))}
                  data-testid="weekly-prev-btn"
                >
                  ← 上一周
                </SketchButton>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  disabled={weekStart >= currentMonday}
                  onClick={() => setWeekStart((w) => addDaysToCivilDay(w, 7))}
                  data-testid="weekly-next-btn"
                >
                  下一周 →
                </SketchButton>
              </div>
              <div className="wb-inline-actions">
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void handleCopyMarkdown()}
                  data-testid="weekly-copy-md-btn"
                >
                  {copied ? '已复制 ✓' : '复制 Markdown'}
                </SketchButton>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={handleDownloadMarkdown}
                  data-testid="weekly-export-md-btn"
                >
                  导出 .md
                </SketchButton>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  disabled={exportingPng}
                  onClick={() => void handleCopyWeeklyPng()}
                  data-testid="weekly-copy-png-btn"
                >
                  复制长图
                </SketchButton>
                <SketchButton
                  variant="primaryInk"
                  size="sm"
                  disabled={exportingPng}
                  onClick={() => void handleExportWeeklyPng()}
                  data-testid="weekly-export-png-btn"
                >
                  {exportingPng ? '生成中…' : '导出周报 PNG'}
                </SketchButton>
              </div>
            </div>
            {pngStatus ? (
              <div
                className="sketch-feedback sketch-feedback--ok"
                role="status"
                data-testid="weekly-png-status"
              >
                {pngStatus}
              </div>
            ) : null}

            <div className="wb-metric-grid">
              <div className="wb-metric-tile">
                <span className="wb-metric-label">本周净增粉丝</span>
                <span className="wb-metric-value tabular-nums">
                  {weeklyReport.followerDelta !== null
                    ? weeklyReport.followerDelta >= 0
                      ? `+${weeklyReport.followerDelta}`
                      : String(weeklyReport.followerDelta)
                    : '—'}
                </span>
              </div>
              <div className="wb-metric-tile">
                <span className="wb-metric-label">本周发布</span>
                <span className="wb-metric-value tabular-nums">
                  {weeklyReport.publishedCount} 条
                </span>
              </div>
              <div className="wb-metric-tile">
                <span className="wb-metric-label">已复盘</span>
                <span className="wb-metric-value tabular-nums">
                  {weeklyReport.reviewedCount} 条
                </span>
              </div>
            </div>

            <pre
              className="sketch-mono"
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--sketch-ink-faint)',
                backgroundColor: 'var(--sketch-subtle-paper)',
                whiteSpace: 'pre-wrap',
                fontSize: 'var(--text-caption)',
                lineHeight: 1.55,
              }}
              data-testid="weekly-markdown-preview"
            >
              {weeklyMarkdown}
            </pre>
          </div>
        )}
      </div>
    </dialog>
  );
}

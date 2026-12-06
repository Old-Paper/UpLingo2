import { useEffect, useId, useRef, useState } from 'react';
import type { ReviewWorkItem, WorkMetricComparison } from '../../domain/workReview';
import { useModalDialog } from '../../hooks/useDesktopWindowPolish';
import {
  copyCanvasPngToClipboard,
  drawRoundedRect,
  exportCanvasPng,
  resolvePlatformHexColor,
  sampleThemeTokens,
  wrapCjkText,
} from '../../utils/canvasCardRenderer';
import {
  BrandMark,
  NO_PUBLIC_VIEWS_PLATFORMS,
  PlatformLogo,
  SketchButton,
  formatCompactNumber,
  normalizePlatformName,
} from '../sketchbook';

export interface ReviewShareCardModalProps {
  open: boolean;
  onClose: () => void;
  work: ReviewWorkItem;
  comparison: WorkMetricComparison;
  shortcomings: string;
  improvements: string;
}

function formatPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function ReviewShareCardModal({
  open,
  onClose,
  work,
  comparison,
  shortcomings,
  improvements,
}: ReviewShareCardModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const redactId = useId();
  const [redactNumbers, setRedactNumbers] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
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
      setStatusMsg(null);
      setExporting(false);
    }
  }, [open]);

  const flashStatus = (msg: string) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setStatusMsg(msg);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setStatusMsg(null);
    }, 2600);
  };

  const cleanShortcomings = shortcomings.trim();
  const cleanImprovements = improvements.trim();
  const versusSummary = comparison.versus
    ? `${comparison.verdictBadge} · ${comparison.versus.shortText}`
    : comparison.verdictBadge;
  const rankText =
    comparison.rank !== null && comparison.totalWithOwn > 0
      ? `同账号 ${comparison.totalWithOwn} 条里第 ${comparison.rank}`
      : null;

  const displayMetrics: Array<{ label: string; value: string; sub?: string }> = [];
  if (redactNumbers) {
    displayMetrics.push({
      label: `相对平常（${work.basis}）`,
      value: comparison.versus ? comparison.versus.shortText : comparison.verdictBadge,
      sub: rankText ?? undefined,
    });
    for (const rd of comparison.rateDiagnostics.slice(0, 3)) {
      displayMetrics.push({
        label: rd.label,
        value: formatPct(rd.currentRate),
        sub: `平常 ${rd.ratioToMedian.toFixed(1)}×`,
      });
    }
  } else {
    const isHiddenPlays =
      NO_PUBLIC_VIEWS_PLATFORMS.has(normalizePlatformName(work.platform)) &&
      work.basis === '赞';
    if (!isHiddenPlays && work.views !== null) {
      displayMetrics.push({ label: '播放', value: formatCompactNumber(work.views) });
    }
    if (work.likes !== null) {
      displayMetrics.push({ label: '赞', value: formatCompactNumber(work.likes) });
    }
    if (work.comments !== null) {
      displayMetrics.push({ label: '评论', value: formatCompactNumber(work.comments) });
    }
    if (work.collects !== null) {
      displayMetrics.push({ label: '收藏', value: formatCompactNumber(work.collects) });
    }
    if (displayMetrics.length < 4 && work.shares !== null) {
      displayMetrics.push({ label: '分享', value: formatCompactNumber(work.shares) });
    }
  }

  const buildMarkdown = (): string => {
    const lines: string[] = [
      `# 作品复盘卡 · ${work.title}`,
      '',
      `- 平台：${work.platform} · ${work.brand}${work.publishedDay ? ` · ${work.publishedDay}` : ''}`,
      `- 表现判定：${versusSummary}${rankText ? `（${rankText}）` : ''}`,
    ];
    if (displayMetrics.length > 0) {
      lines.push(
        `- 核心数据：${displayMetrics
          .map((m) => `${m.label} ${m.value}${m.sub ? ` (${m.sub})` : ''}`)
          .join(' · ')}`,
      );
    }
    if (comparison.rootCauseHint) {
      lines.push(`- 互动归因：${comparison.rootCauseHint}`);
    }
    if (cleanShortcomings) {
      lines.push('', '## 暴露不足', cleanShortcomings);
    }
    if (cleanImprovements) {
      lines.push('', '## 下次怎么改', cleanImprovements);
    }
    return lines.join('\n');
  };

  const renderCanvas = (): HTMLCanvasElement | null => {
    const tokens = sampleThemeTokens();
    const w = 680;
    const dpr = 2;
    const probeCanvas = document.createElement('canvas');
    const probeCtx = probeCanvas.getContext('2d');
    if (!probeCtx) return null;

    probeCtx.font = `600 20px ${tokens.fontSans}`;
    const titleLines = wrapCjkText(probeCtx, work.title, w - 104, 2);

    probeCtx.font = `400 13px ${tokens.fontSans}`;
    const hintLines = comparison.rootCauseHint
      ? wrapCjkText(probeCtx, comparison.rootCauseHint, w - 128, 3)
      : [];
    const hasTwoNoteCols = Boolean(cleanShortcomings && cleanImprovements);
    const noteColW = hasTwoNoteCols ? (w - 118) / 2 - 24 : w - 128;
    const scLines = cleanShortcomings
      ? wrapCjkText(probeCtx, cleanShortcomings, noteColW, 6)
      : [];
    const impLines = cleanImprovements
      ? wrapCjkText(probeCtx, cleanImprovements, noteColW, 6)
      : [];
    const noteRows = Math.max(scLines.length, impLines.length);

    let calcHeight = 112 + titleLines.length * 28;
    calcHeight += 42; // verdict badge strip
    if (displayMetrics.length > 0) calcHeight += 76;
    if (hintLines.length > 0) calcHeight += 28 + hintLines.length * 19 + 14;
    if (noteRows > 0) calcHeight += 44 + noteRows * 20 + 18;
    calcHeight += 62; // footer + outer margin

    const h = Math.max(360, calcHeight);
    const canvas = document.createElement('canvas');
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(dpr, dpr);

    // Paper canvas background
    ctx.fillStyle = tokens.paper;
    ctx.fillRect(0, 0, w, h);

    // Main card
    ctx.fillStyle = tokens.cardPaper;
    drawRoundedRect(ctx, 24, 24, w - 48, h - 48, 18);
    ctx.fill();
    ctx.strokeStyle = tokens.inkBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Platform top accent line
    ctx.fillStyle = resolvePlatformHexColor(work.platform, tokens.isDark);
    drawRoundedRect(ctx, 52, 24, 56, 3, 2);
    ctx.fill();

    // Eyebrow
    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `600 12px ${tokens.fontSans}`;
    ctx.fillText(`${work.platform} · ${work.brand} · ${work.accountName}`, 52, 60);
    ctx.textAlign = 'right';
    ctx.font = `500 12px ${tokens.fontSans}`;
    ctx.fillText(work.publishedDay ?? '作品复盘', w - 52, 60);
    ctx.textAlign = 'left';

    // Title
    let y = 92;
    ctx.fillStyle = tokens.ink;
    ctx.font = `600 20px ${tokens.fontSans}`;
    for (const line of titleLines) {
      ctx.fillText(line, 52, y);
      y += 28;
    }

    // Verdict pill
    y += 4;
    const toneColor =
      (comparison.versus?.tone ?? 0) > 0
        ? tokens.positiveGreen
        : (comparison.versus?.tone ?? 0) < 0
          ? tokens.warningAmber
          : tokens.brandBlue;
    const badgeLabel = comparison.is30DayHigh
      ? `★ 近 30 天最佳 · ${versusSummary}`
      : versusSummary;
    ctx.font = `600 12.5px ${tokens.fontSans}`;
    const badgeW = Math.min(w - 104, ctx.measureText(badgeLabel).width + 22);
    ctx.fillStyle = tokens.subtlePaper;
    drawRoundedRect(ctx, 52, y - 16, badgeW, 24, 12);
    ctx.fill();
    ctx.fillStyle = toneColor;
    ctx.fillText(badgeLabel, 63, y);
    if (rankText) {
      ctx.fillStyle = tokens.inkMuted;
      ctx.font = `500 12px ${tokens.fontSans}`;
      ctx.fillText(rankText, 52 + badgeW + 10, y);
    }
    y += 26;

    // Metrics 4-grid
    if (displayMetrics.length > 0) {
      const cols = Math.min(4, displayMetrics.length);
      const gap = 10;
      const tileW = (w - 104 - gap * (cols - 1)) / cols;
      displayMetrics.slice(0, 4).forEach((m, idx) => {
        const tx = 52 + idx * (tileW + gap);
        ctx.fillStyle = tokens.subtlePaper;
        drawRoundedRect(ctx, tx, y, tileW, 56, 10);
        ctx.fill();
        ctx.fillStyle = tokens.inkMuted;
        ctx.font = `500 11px ${tokens.fontSans}`;
        ctx.fillText(m.label, tx + 12, y + 19);
        ctx.fillStyle = tokens.ink;
        ctx.font = `600 17px ${tokens.fontSans}`;
        ctx.fillText(m.value, tx + 12, y + 42);
      });
      y += 72;
    }

    // Root cause hint
    if (hintLines.length > 0) {
      const boxH = 18 + hintLines.length * 19;
      ctx.fillStyle = tokens.subtlePaper;
      drawRoundedRect(ctx, 52, y, w - 104, boxH, 10);
      ctx.fill();
      ctx.fillStyle = tokens.ink;
      ctx.font = `400 12.5px ${tokens.fontSans}`;
      let hy = y + 20;
      for (const hl of hintLines) {
        ctx.fillText(hl, 64, hy);
        hy += 19;
      }
      y += boxH + 14;
    }

    // Notes sticky columns
    if (noteRows > 0) {
      const boxH = 38 + noteRows * 20;
      const drawNoteBox = (x: number, boxW: number, heading: string, lines: string[]) => {
        ctx.fillStyle = tokens.subtlePaper;
        drawRoundedRect(ctx, x, y, boxW, boxH, 10);
        ctx.fill();
        ctx.fillStyle = tokens.inkMuted;
        ctx.font = `600 11.5px ${tokens.fontSans}`;
        ctx.fillText(heading, x + 12, y + 20);
        ctx.fillStyle = tokens.ink;
        ctx.font = `400 12.5px ${tokens.fontSans}`;
        let ly = y + 40;
        for (const l of lines) {
          ctx.fillText(l, x + 12, ly);
          ly += 20;
        }
      };

      if (hasTwoNoteCols) {
        const colW = (w - 118) / 2;
        drawNoteBox(52, colW, '暴露不足', scLines);
        drawNoteBox(52 + colW + 14, colW, '下次怎么改', impLines);
      } else if (scLines.length > 0) {
        drawNoteBox(52, w - 104, '暴露不足', scLines);
      } else if (impLines.length > 0) {
        drawNoteBox(52, w - 104, '下次怎么改', impLines);
      }
      y += boxH + 14;
    }

    // Footer
    ctx.strokeStyle = tokens.inkFaint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(52, h - 62);
    ctx.lineTo(w - 52, h - 62);
    ctx.stroke();

    ctx.fillStyle = tokens.inkMuted;
    ctx.font = `500 11.5px ${tokens.fontSans}`;
    ctx.fillText(
      redactNumbers
        ? '积微 Inchwise · 本地创作者复盘卡（已隐藏绝对数据）'
        : '积微 Inchwise · 本地优先创作者工作台',
      52,
      h - 42,
    );

    return canvas;
  };

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard?.writeText(buildMarkdown());
      flashStatus('已复制 Markdown 复盘卡 ✓');
    } catch {
      flashStatus('复制失败，请检查剪贴板权限');
    }
  };

  const handleCopyImage = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const canvas = renderCanvas();
      if (!canvas) {
        flashStatus('当前环境不支持生成图片');
        return;
      }
      const ok = await copyCanvasPngToClipboard(canvas);
      flashStatus(
        ok ? '已复制复盘卡图片到剪贴板 ✓' : '当前浏览器不支持复制图片，请点击导出 PNG',
      );
    } catch {
      flashStatus('复制图片失败，请尝试导出 PNG');
    } finally {
      setExporting(false);
    }
  };

  const handleExportPng = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const canvas = renderCanvas();
      if (!canvas) {
        flashStatus('当前环境不支持生成图片');
        return;
      }
      const outcome = await exportCanvasPng(
        canvas,
        `inchwise-review-${work.publishedDay ?? 'card'}-${work.rawWorkId.slice(0, 12)}.png`,
      );
      flashStatus(
        outcome.savedPath
          ? '已保存 2x 高清复盘卡至「下载」文件夹 ✓'
          : '已导出 2x 高清复盘卡 PNG ✓',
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
      data-testid="review-share-card-modal"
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
                单篇作品复盘卡
              </h2>
              <p className="sketch-dialog-subtitle">
                适合同步给团队或公开分享复盘方法论，支持一键隐藏商业绝对值
              </p>
            </div>
            <button
              type="button"
              className="sketch-dialog-close-btn"
              aria-label="关闭复盘卡预览"
              onClick={onClose}
              data-testid="review-share-close-btn"
            >
              ×
            </button>
          </div>

          <div className="sketch-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="sketch-bento-share-card" data-testid="review-share-preview">
              <div className="sketch-bento-share-top">
                <span className="sketch-bento-share-brand">
                  <PlatformLogo platform={work.platform} size={15} />
                  <span>
                    {work.platform} · {work.brand}
                  </span>
                </span>
                <span className="sketch-bento-share-date tabular-nums">
                  {work.publishedDay ?? '复盘记录'}
                </span>
              </div>

              <div style={{ fontSize: '15px', fontWeight: 600, lineHeight: 1.4 }}>
                {work.title}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span className="sketch-badge sketch-badge--muted">{versusSummary}</span>
                {rankText ? (
                  <span style={{ fontSize: '11.5px', color: 'var(--sketch-ink-muted)' }} className="tabular-nums">
                    {rankText}
                  </span>
                ) : null}
              </div>

              {displayMetrics.length > 0 ? (
                <div className="sketch-bento-share-grid">
                  {displayMetrics.slice(0, 4).map((m) => (
                    <div key={m.label} className="sketch-bento-share-cell">
                      <span style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                        {m.label}
                      </span>
                      <span className="sketch-bento-share-cell-val tabular-nums">
                        {m.value}
                      </span>
                      {m.sub ? (
                        <span style={{ fontSize: '10.5px', color: 'var(--sketch-ink-muted)' }}>
                          {m.sub}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {cleanShortcomings || cleanImprovements ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns:
                      cleanShortcomings && cleanImprovements ? '1fr 1fr' : '1fr',
                    gap: 8,
                  }}
                >
                  {cleanShortcomings ? (
                    <div className="sketch-bento-share-cell">
                      <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--sketch-ink-muted)' }}>
                        暴露不足
                      </span>
                      <span style={{ fontSize: '12px', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                        {cleanShortcomings}
                      </span>
                    </div>
                  ) : null}
                  {cleanImprovements ? (
                    <div className="sketch-bento-share-cell">
                      <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--sketch-ink-muted)' }}>
                        下次怎么改
                      </span>
                      <span style={{ fontSize: '12px', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                        {cleanImprovements}
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  paddingTop: 6,
                  borderTop: '0.5px solid var(--sketch-ink-faint)',
                  fontSize: '11px',
                  color: 'var(--sketch-ink-muted)',
                }}
              >
                <BrandMark size={14} />
                <span>积微 Inchwise · 本地创作者工作台</span>
              </div>
            </div>

            <label
              htmlFor={redactId}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                fontSize: '12.5px',
                color: 'var(--sketch-ink)',
                cursor: 'pointer',
              }}
            >
              <input
                id={redactId}
                type="checkbox"
                checked={redactNumbers}
                onChange={(e) => setRedactNumbers(e.target.checked)}
                data-testid="review-share-redact-numbers-checkbox"
              />
              <span>隐藏具体播放/点赞绝对值（仅显示涨跌倍率与中位数对比）</span>
            </label>
          </div>

          <div className="sketch-dialog-footer">
            <span style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }} role="status">
              {statusMsg ?? '全部排版均在本地离线渲染'}
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => void handleCopyMarkdown()}
                data-testid="review-share-copy-md-btn"
              >
                复制 Markdown
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                disabled={exporting}
                onClick={() => void handleCopyImage()}
                data-testid="review-share-copy-image-btn"
              >
                复制图片
              </SketchButton>
              <SketchButton
                variant="primaryInk"
                size="sm"
                disabled={exporting}
                onClick={() => void handleExportPng()}
                data-testid="review-share-download-png-btn"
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

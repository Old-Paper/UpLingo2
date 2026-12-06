import { useEffect, useMemo, useRef, useState } from 'react';
import {
  checkLocalEnvironment,
  scanAgentInbox,
  type AccountDto,
  type LocalEnvironmentReportDto,
} from '../../api';
import {
  platformToSidecarSlug,
  sidecarCollect,
  sidecarDoctor,
  sidecarFetchComments,
  sidecarLogin,
  sidecarWidgetControl,
  sidecarWidgetStatus,
  type SidecarWidgetStatus,
} from '../../api/sidecar';
import { useNavigation } from '../../state/navigation';
import {
  clearBrandExpiredHealth,
  makeSidecarHealthKey,
  recordDoctorPlatformStates,
  useSidecarHealthMap,
} from '../../state/sidecarHealth';
import { PlatformLogo, QrCodeSvg, SketchButton, SketchCard, normalizePlatformName } from '../sketchbook';

export interface SidecarFeedback {
  kind: 'info' | 'error';
  text: string;
}

export interface SidecarGuideCardProps {
  brand?: string | null;
  platform?: string | null;
  accounts?: AccountDto[];
  initialFeedback?: SidecarFeedback | string | null;
  onStateChanged?: () => Promise<void> | void;
  onDismiss?: () => void;
}

function normalizeFeedbackProp(
  input: SidecarFeedback | string | null | undefined,
): SidecarFeedback | null {
  if (!input) return null;
  if (typeof input === 'string') {
    return { kind: 'info', text: input };
  }
  return input;
}

export function SidecarGuideCard({
  brand,
  platform,
  accounts = [],
  initialFeedback,
  onStateChanged,
  onDismiss,
}: SidecarGuideCardProps) {
  const { navigateTo } = useNavigation();
  const sidecarHealthMap = useSidecarHealthMap();
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedDepCmd, setCopiedDepCmd] = useState<string | null>(null);
  const [widgetStatus, setWidgetStatus] = useState<SidecarWidgetStatus | null>(null);
  const [qrInstallUrl, setQrInstallUrl] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [envReport, setEnvReport] = useState<LocalEnvironmentReportDto | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const initialPropFeedback = normalizeFeedbackProp(initialFeedback);
  const [feedback, setFeedback] = useState<SidecarFeedback | null>(initialPropFeedback);
  const hasNewerFeedbackRef = useRef(Boolean(initialPropFeedback));
  const cliTimerRef = useRef<number | null>(null);
  const depTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const next = normalizeFeedbackProp(initialFeedback);
    if (next) {
      hasNewerFeedbackRef.current = true;
      setFeedback(next);
    }
  }, [initialFeedback]);

  useEffect(() => {
    return () => {
      if (cliTimerRef.current !== null) {
        window.clearTimeout(cliTimerRef.current);
      }
      if (depTimerRef.current !== null) {
        window.clearTimeout(depTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([sidecarWidgetStatus(), checkLocalEnvironment()]).then(
      ([widgetRes, envRes]) => {
        if (!active) return;
        if (widgetRes.status === 'fulfilled') {
          setWidgetStatus(widgetRes.value);
          if (!hasNewerFeedbackRef.current && widgetRes.value.lastMessage) {
            setFeedback({ kind: 'info', text: widgetRes.value.lastMessage });
          }
        }
        if (envRes.status === 'fulfilled') {
          setEnvReport(envRes.value);
        }
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const brandRows = useMemo(() => {
    const enabled = accounts.filter((a) => a.enabled);
    const byBrand = new Map<string, string[]>();
    const order: string[] = [];
    for (const acc of enabled) {
      const b = acc.brand.trim();
      if (!b) continue;
      if (!byBrand.has(b)) {
        byBrand.set(b, []);
        order.push(b);
      }
      const plat = normalizePlatformName(acc.platform);
      const list = byBrand.get(b)!;
      if (!list.includes(plat)) {
        list.push(plat);
      }
    }
    if (order.length === 0 && brand && brand.trim()) {
      return [
        {
          brand: brand.trim(),
          platforms: [normalizePlatformName(platform || '视频号')],
        },
      ];
    }
    return order.slice(0, 12).map((b) => ({
      brand: b,
      platforms: byBrand.get(b) ?? [],
    }));
  }, [accounts, brand, platform]);

  const missingTools = useMemo(() => {
    if (envReport) {
      return envReport.tools.filter(
        (t) => (t.id === 'node' || t.id === 'chrome') && t.status !== 'ready',
      );
    }
    if (!widgetStatus) return [];
    const fallback: Array<{
      id: string;
      name: string;
      hint: string;
      installCommand: string | null;
    }> = [];
    if (!widgetStatus.nodeReady) {
      fallback.push({
        id: 'node',
        name: 'Node.js',
        hint: '需要 Node.js >= 22.5 才能启动浏览器助手。',
        installCommand: null,
      });
    }
    if (!widgetStatus.browserReady) {
      fallback.push({
        id: 'chrome',
        name: 'Chrome / Edge',
        hint: '未检测到 Google Chrome 或 Microsoft Edge，请先安装浏览器。',
        installCommand: null,
      });
    }
    return fallback;
  }, [envReport, widgetStatus]);

  const cleanBrand = (brand ?? '').trim() || brandRows[0]?.brand || '我的账号';
  const cliCommand = `node sidecar/src/hub.mjs login --brand "${cleanBrand}"`;
  const isBusy = busyKey !== null;
  const widgetRunning = Boolean(widgetStatus?.running);

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopiedCmd(true);
      if (cliTimerRef.current !== null) {
        window.clearTimeout(cliTimerRef.current);
      }
      cliTimerRef.current = window.setTimeout(() => {
        cliTimerRef.current = null;
        setCopiedCmd(false);
      }, 2500);
    } catch {
      setCopiedCmd(false);
    }
  };

  const handleCopyInstallCmd = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedDepCmd(id);
      if (depTimerRef.current !== null) {
        window.clearTimeout(depTimerRef.current);
      }
      depTimerRef.current = window.setTimeout(() => {
        depTimerRef.current = null;
        setCopiedDepCmd(null);
      }, 2500);
    } catch {
      setCopiedDepCmd(null);
    }
  };

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (isBusy) return;
    hasNewerFeedbackRef.current = true;
    setBusyKey(key);
    try {
      await fn();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleBrandLogin = (targetBrand: string) =>
    void runAction(`login:${targetBrand}`, async () => {
      setFeedback({
        kind: 'info',
        text: `正在打开「${targetBrand}」专用浏览器与已添加平台的登录页…`,
      });
      const res = await sidecarLogin({ brand: targetBrand, targetBrand });
      setFeedback({ kind: res.ok ? 'info' : 'error', text: res.message });
    });

  const handlePlatformLogin = (targetBrand: string, platformLabel: string, slug: string) =>
    void runAction(`login:${targetBrand}:${slug}`, async () => {
      setFeedback({
        kind: 'info',
        text: `正在只打开「${targetBrand}」的 ${platformLabel} 登录页…`,
      });
      const res = await sidecarLogin({
        brand: targetBrand,
        targetBrand,
        only: [slug],
      });
      setFeedback({ kind: res.ok ? 'info' : 'error', text: res.message });
    });

  const handleBrandDoctor = (targetBrand: string) =>
    void runAction(`doctor:${targetBrand}`, async () => {
      setFeedback({
        kind: 'info',
        text: `正在检查「${targetBrand}」专用浏览器登录状态（约 15–60 秒）…`,
      });
      const res = await sidecarDoctor({ brand: targetBrand, targetBrand });
      recordDoctorPlatformStates(targetBrand, res.platformStates);
      setFeedback({ kind: res.ok ? 'info' : 'error', text: res.summary });
    });

  const handleBrandCollect = (targetBrand: string) =>
    void runAction(`collect:${targetBrand}`, async () => {
      setFeedback({
        kind: 'info',
        text: `正在从「${targetBrand}」专用浏览器采集粉丝与播放…`,
      });
      const res = await sidecarCollect({ brand: targetBrand, targetBrand });
      if (res.ok && res.problems.length === 0) {
        clearBrandExpiredHealth(targetBrand);
      }
      await onStateChanged?.();
      setFeedback({ kind: res.ok ? 'info' : 'error', text: res.summary });
    });

  const handleBrandComments = (targetBrand: string) =>
    void runAction(`comments:${targetBrand}`, async () => {
      setFeedback({
        kind: 'info',
        text: `正在用「${targetBrand}」专用浏览器拉取作品评论…`,
      });
      const res = await sidecarFetchComments({ brand: targetBrand, targetBrand });
      if (res.files > 0) {
        await onStateChanged?.();
      }
      setFeedback({ kind: res.ok ? 'info' : 'error', text: res.summary });
    });

  const handleCollectAll = () =>
    void runAction('collect-all', async () => {
      setFeedback({
        kind: 'info',
        text: '正在从所有品牌的专用浏览器采集粉丝与播放…',
      });
      const res = await sidecarCollect({});
      if (res.ok && res.problems.length === 0) {
        for (const row of brandRows) {
          clearBrandExpiredHealth(row.brand);
        }
      }
      await onStateChanged?.();
      setFeedback({ kind: res.ok ? 'info' : 'error', text: res.summary });
    });

  const handleToggleWidget = () =>
    void runAction('widget-toggle', async () => {
      const action = widgetRunning ? 'stop' : 'start';
      const res = await sidecarWidgetControl({ action });
      setWidgetStatus(res.status);
      setFeedback({ kind: 'info', text: res.message });
    });

  const handleCopyWidgetUrl = () =>
    void runAction('widget-copy', async () => {
      const res = await sidecarWidgetControl({ action: 'copyInstallUrl' });
      setWidgetStatus(res.status);
      if (res.installUrl) {
        setQrInstallUrl(res.installUrl);
      }
      if (res.installUrl && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.installUrl);
      }
      // Keep raw token out of DOM text; message only carries masked token.
      setFeedback({
        kind: 'info',
        text: `${res.message}（已复制到剪贴板）`,
      });
    });

  const handleToggleQr = () => {
    if (showQr) {
      setShowQr(false);
      return;
    }
    void runAction('widget-qr', async () => {
      const res = await sidecarWidgetControl({ action: 'copyInstallUrl' });
      setWidgetStatus(res.status);
      if (res.installUrl) {
        setQrInstallUrl(res.installUrl);
        setShowQr(true);
      }
    });
  };

  const handleScanInbox = () =>
    void runAction('scan-inbox', async () => {
      const report = await scanAgentInbox();
      window.dispatchEvent(new CustomEvent('inchwise:inbox-scanned', { detail: report }));
      await onStateChanged?.();
      const parts = [`扫描投递完成：导入 ${report.importedCount} 条待审快照`];
      if (report.rejectedFiles.length > 0) {
        parts.push(`拒绝 ${report.rejectedFiles.length} 个文件`);
      }
      setFeedback({ kind: 'info', text: parts.join('，') });
    });

  return (
    <SketchCard
      variant="raised"
      style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
      data-testid="sidecar-guide-card"
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <PlatformLogo platform={platform || '视频号'} size={18} />
          <strong style={{ fontSize: '14px' }}>浏览器免密同步</strong>
          <span
            className={`sketch-badge ${widgetRunning ? 'sketch-badge--ok' : 'sketch-badge--muted'}`}
            data-testid="sidecar-widget-pill"
          >
            {widgetRunning ? '小组件已开启' : '免 API 额度'}
          </span>
        </div>
        {onDismiss ? (
          <SketchButton variant="inline" size="sm" onClick={onDismiss}>
            收起
          </SketchButton>
        ) : null}
      </div>

      <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
        为每个品牌启动独立浏览器，登录创作者后台即可直接同步精确粉丝数、30 天曲线与作品评论，不消耗云端 API 额度。点击单个平台按钮可只打开该平台扫码，不会重复打开已登录的其他网站。
      </p>

      {missingTools.length > 0 ? (
        <div
          className="sketch-banner sketch-banner--warning"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}
          data-testid="sidecar-env-warning"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: '12px' }}>
              检测到运行依赖未就绪（{missingTools.map((t) => t.name).join('、')}）
            </strong>
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => navigateTo({ tab: 'settings', settingsSection: 'connections' })}
              data-testid="sidecar-goto-settings-btn"
            >
              前往设置检查依赖 →
            </SketchButton>
          </div>
          {missingTools.map((tool) => (
            <div key={tool.id} style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
              <span>
                {tool.name}：{tool.hint}
              </span>
              {tool.installCommand ? (
                <div className="sketch-command-box">
                  <span>{tool.installCommand}</span>
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => void handleCopyInstallCmd(tool.id, tool.installCommand!)}
                  >
                    {copiedDepCmd === tool.id ? '已复制' : '复制命令'}
                  </SketchButton>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {brandRows.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {brandRows.map((row) => (
            <div
              key={row.brand}
              data-testid={`sidecar-brand-row-${row.brand}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '10px 12px',
                backgroundColor: 'var(--sketch-subtle-paper)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  flexWrap: 'wrap',
                }}
              >
                <strong style={{ fontWeight: 600, fontSize: '13px' }}>{row.brand}</strong>
                <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleBrandCollect(row.brand)}
                    data-testid={`sidecar-collect-btn-${row.brand}`}
                  >
                    同步数据
                  </SketchButton>
                  <SketchButton
                    variant="inline"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleBrandLogin(row.brand)}
                    data-testid={`sidecar-login-btn-${row.brand}`}
                    title="打开该品牌下所有已添加平台的登录页"
                  >
                    全部重新扫码
                  </SketchButton>
                  <SketchButton
                    variant="inline"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleBrandDoctor(row.brand)}
                    data-testid={`sidecar-doctor-btn-${row.brand}`}
                  >
                    检查登录
                  </SketchButton>
                  <SketchButton
                    variant="inline"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleBrandComments(row.brand)}
                    data-testid={`sidecar-comments-btn-${row.brand}`}
                  >
                    拉评论
                  </SketchButton>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                  alignItems: 'center',
                }}
              >
                <span style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)', marginRight: '2px' }}>
                  单平台扫码：
                </span>
                {row.platforms.map((plat) => {
                  const slug = platformToSidecarSlug(plat);
                  if (!slug) {
                    return (
                      <span
                        key={plat}
                        className="sketch-badge sketch-badge--muted"
                        style={{ fontSize: '11px' }}
                      >
                        {plat}
                      </span>
                    );
                  }
                  const healthEntry = sidecarHealthMap[makeSidecarHealthKey(row.brand, plat)];
                  const isExpired = healthEntry?.loggedIn === false;
                  return (
                    <SketchButton
                      key={plat}
                      variant="quiet"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => handlePlatformLogin(row.brand, plat, slug)}
                      data-testid={`sidecar-login-platform-btn-${row.brand}-${slug}`}
                      title={
                        isExpired
                          ? `登录已失效（${healthEntry.detail || '请重新扫码'}），点击只打开「${row.brand}」的 ${plat} 登录页`
                          : `只打开「${row.brand}」的 ${plat} 登录页扫码`
                      }
                      aria-label={`单平台扫码：${row.brand} ${plat}`}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                        <PlatformLogo platform={plat} size={13} />
                        <span>{plat}</span>
                        {isExpired ? (
                          <span
                            className="wb-account-health-dot wb-account-health-dot--expired"
                            data-testid={`sidecar-platform-expired-dot-${row.brand}-${slug}`}
                            aria-label="登录已失效"
                          />
                        ) : null}
                      </span>
                    </SketchButton>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <SketchButton
          variant="quiet"
          size="sm"
          disabled={isBusy}
          onClick={handleCollectAll}
          data-testid="sidecar-collect-all-btn"
        >
          同步全部品牌
        </SketchButton>
        <SketchButton
          variant="inline"
          size="sm"
          onClick={() => navigateTo({ tab: 'settings', settingsSection: 'connections' })}
        >
          检查运行依赖 →
        </SketchButton>
      </div>

      <details style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
        <summary style={{ cursor: 'pointer', userSelect: 'none' }}>
          高级工具：iPhone 小组件与外部投递
        </summary>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginTop: '8px' }}>
          <SketchButton
            variant="quiet"
            size="sm"
            disabled={isBusy}
            onClick={handleToggleWidget}
            data-testid="sidecar-widget-toggle-btn"
          >
            {widgetRunning ? '停止小组件' : '启动 iPhone 小组件'}
          </SketchButton>
          <SketchButton
            variant="quiet"
            size="sm"
            disabled={isBusy}
            onClick={handleCopyWidgetUrl}
            data-testid="sidecar-widget-copy-btn"
          >
            复制小组件地址
          </SketchButton>
          <SketchButton
            variant="quiet"
            size="sm"
            disabled={isBusy}
            onClick={handleToggleQr}
            data-testid="sidecar-widget-qr-btn"
          >
            {showQr ? '收起二维码' : '扫码安装'}
          </SketchButton>
          <SketchButton
            variant="quiet"
            size="sm"
            disabled={isBusy}
            onClick={handleScanInbox}
            data-testid="sidecar-scan-inbox-btn"
          >
            扫描外部投递
          </SketchButton>
        </div>
        {showQr && qrInstallUrl ? (
          <div
            data-testid="sidecar-widget-qr-panel"
            style={{
              marginTop: '10px',
              padding: '10px 12px',
              borderRadius: '10px',
              backgroundColor: 'var(--sketch-subtle-paper)',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              flexWrap: 'wrap',
            }}
          >
            <QrCodeSvg
              value={qrInstallUrl}
              size={140}
              data-testid="sidecar-widget-qr-svg"
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: '1 1 180px' }}>
              <strong style={{ fontSize: '12px', color: 'var(--sketch-ink)' }}>
                iPhone 相机扫码直达安装页
              </strong>
              <span className="sketch-mono" style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)', wordBreak: 'break-all' }}>
                {(() => {
                  try {
                    return `${new URL(qrInstallUrl).origin}/widget`;
                  } catch {
                    return widgetStatus?.baseUrl ?? '';
                  }
                })()}
              </span>
              {qrInstallUrl.includes('127.0.0.1') || qrInstallUrl.includes('localhost') ? (
                <span style={{ fontSize: '11px', color: 'var(--sketch-warning-amber)' }}>
                  当前未检测到局域网地址，手机扫码前请先接入同一 Wi-Fi 或启用外网隧道。
                </span>
              ) : (
                <span style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                  请确保 iPhone 与当前 Mac 在同一局域网，或已开启公网隧道。
                </span>
              )}
            </div>
          </div>
        ) : null}
      </details>

      {feedback ? (
        <div
          className={`sketch-feedback ${feedback.kind === 'error' ? 'sketch-feedback--error' : 'sketch-feedback--ok'}`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          style={{ whiteSpace: 'pre-wrap' }}
          data-testid="sidecar-feedback"
        >
          {feedback.text}
        </div>
      ) : null}

      <details>
        <summary style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)', cursor: 'pointer' }}>
          终端 CLI 备选命令
        </summary>
        <div className="sketch-command-box" style={{ marginTop: '6px' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {cliCommand}
          </span>
          <SketchButton variant="quiet" size="sm" onClick={() => void handleCopyCli()}>
            {copiedCmd ? '已复制' : '复制命令'}
          </SketchButton>
        </div>
      </details>
    </SketchCard>
  );
}

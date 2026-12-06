import { useEffect, useId, useRef, useState } from 'react';
import {
  checkLocalEnvironment,
  getMonidWalletBalance,
  getTikHubMonthlyUsage,
  migrateKeychainCredentials,
  openExternalUrl,
  saveCredentials,
  sendFeishuNotification,
  testAiConnection,
  testGatewayConnection,
  type ConnectivityStatus,
  type CredentialSource,
  type DataSourcePreference,
  type LocalEnvironmentReportDto,
  type TikHubBudgetUsageDto,
} from '../../api';
import {
  buildReviewWorkItems,
  computeWeeklyReport,
  getDefaultReportWeekStart,
} from '../../domain/workReview';
import { formatTikhubQuotaProjection } from '../../domain/tikhubQuota';
import { useNavigation } from '../../state/navigation';
import { useWorkspace } from '../../state/workspace';
import { DEFAULT_AI_MODEL, DEFAULT_DEEPSEEK_BASE_URL } from '../onboarding/AiStep';
import { redactSecretFromMessage, stripBearerPrefix } from '../onboarding/GatewayStep';
import {
  SketchButton,
  SketchCard,
  TabularNumber,
} from '../sketchbook';

const SOURCE_LABELS: Record<CredentialSource, string> = {
  environment: '环境变量',
  localFile: '本机安全存储',
  keychain: '系统钥匙串',
  unconfigured: '未配置',
  keychainUnreadable: '钥匙串不可读',
  isolated: '独立工作区',
};

const DATA_SOURCE_LABELS: Record<DataSourcePreference, string> = {
  auto: '自动选择',
  monid: 'Monid',
  tikHub: 'TikHub',
};

function formatDataSourceLabel(raw?: string | null): string {
  if (!raw) return '自动选择';
  return DATA_SOURCE_LABELS[raw as DataSourcePreference] ?? raw;
}

function formatPlatformOsLabel(raw?: string | null): string {
  if (!raw) return '检测中…';
  const lower = raw.trim().toLowerCase();
  if (lower === 'macos' || lower === 'darwin') return 'macOS';
  if (lower === 'windows' || lower === 'win32') return 'Windows';
  if (lower === 'linux') return 'Linux';
  return raw;
}

export function ConnectionsSettingsTab() {
  const { snapshot, refreshSnapshot } = useWorkspace();
  const { openSetupWizard } = useNavigation();

  const creds = snapshot?.credentialsStatus;

  const monidInputId = useId();
  const tikhubInputId = useId();
  const aiBaseInputId = useId();
  const aiModelInputId = useId();
  const aiKeyInputId = useId();
  const feishuWebhookInputId = useId();

  const [monidBalance, setMonidBalance] = useState<ConnectivityStatus | null>(null);
  const [monidBalanceErr, setMonidBalanceErr] = useState<string | null>(null);
  const [loadingBalance, setLoadingBalance] = useState(false);
  const loadingBalanceRef = useRef(false);

  const [tikhubUsage, setTikhubUsage] = useState<TikHubBudgetUsageDto | null>(null);

  const [monidDraft, setMonidDraft] = useState('');
  const [tikhubDraft, setTikhubDraft] = useState('');
  const [aiKeyDraft, setAiKeyDraft] = useState('');
  const [feishuWebhookDraft, setFeishuWebhookDraft] = useState('');
  const [aiBaseUrl, setAiBaseUrl] = useState(
    creds?.ai.baseUrl || DEFAULT_DEEPSEEK_BASE_URL,
  );
  const [aiModel, setAiModel] = useState(creds?.ai.model || DEFAULT_AI_MODEL);

  const [credFeedback, setCredFeedback] = useState<string | null>(null);
  const [credError, setCredError] = useState<string | null>(null);
  const [busyCred, setBusyCred] = useState(false);
  const busyCredRef = useRef(false);

  const [envReport, setEnvReport] = useState<LocalEnvironmentReportDto | null>(null);
  const [loadingEnv, setLoadingEnv] = useState(false);
  const loadingEnvRef = useRef(false);
  const [copiedToolId, setCopiedToolId] = useState<string | null>(null);
  const [copyFailedToolId, setCopyFailedToolId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const commandInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [confirmRemoveProvider, setConfirmRemoveProvider] = useState<
    'monid' | 'tikHub' | 'ai' | null
  >(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (creds?.ai.baseUrl) setAiBaseUrl(creds.ai.baseUrl);
    if (creds?.ai.model) setAiModel(creds.ai.model);
  }, [creds?.ai.baseUrl, creds?.ai.model]);

  const loadMonidBalance = async () => {
    if (!creds?.monid.configured) {
      setMonidBalance(null);
      return;
    }
    if (loadingBalanceRef.current || loadingBalance) return;
    loadingBalanceRef.current = true;
    setLoadingBalance(true);
    setMonidBalanceErr(null);
    try {
      const status = await getMonidWalletBalance();
      setMonidBalance(status);
    } catch (err) {
      setMonidBalance(null);
      setMonidBalanceErr(err instanceof Error ? err.message : String(err));
    } finally {
      loadingBalanceRef.current = false;
      setLoadingBalance(false);
    }
  };

  const loadTikhubUsage = async () => {
    try {
      const usage = await getTikHubMonthlyUsage();
      setTikhubUsage(usage);
    } catch {
      // Non-blocking
    }
  };

  const runEnvCheck = async () => {
    if (loadingEnvRef.current || loadingEnv) return;
    loadingEnvRef.current = true;
    setLoadingEnv(true);
    try {
      const rep = await checkLocalEnvironment();
      setEnvReport(rep);
    } catch {
      // Handled gracefully
    } finally {
      loadingEnvRef.current = false;
      setLoadingEnv(false);
    }
  };

  useEffect(() => {
    void loadTikhubUsage();
    void runEnvCheck();
  }, []);

  useEffect(() => {
    if (creds?.monid.configured) {
      void loadMonidBalance();
    } else {
      setMonidBalance(null);
      setMonidBalanceErr(null);
    }
  }, [creds?.monid.configured]);

  const runCredAction = async (
    task: () => Promise<void>,
    secretToRedact = '',
  ) => {
    if (busyCredRef.current || busyCred) return;
    busyCredRef.current = true;
    setBusyCred(true);
    setCredError(null);
    setCredFeedback(null);
    try {
      await task();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCredError(secretToRedact ? redactSecretFromMessage(msg, secretToRedact) : msg);
    } finally {
      busyCredRef.current = false;
      setBusyCred(false);
    }
  };

  const handleDataSourceChange = (dataSource: DataSourcePreference) =>
    runCredAction(async () => {
      await saveCredentials({ dataSource });
      await refreshSnapshot();
      setCredFeedback(`已切换主数据源为：${formatDataSourceLabel(dataSource)}`);
    });

  const handleSaveProviderKey = (provider: 'monid' | 'tikHub') => {
    const clean = stripBearerPrefix(provider === 'monid' ? monidDraft : tikhubDraft);
    if (!clean) return;
    return runCredAction(async () => {
      await saveCredentials({
        ...(provider === 'monid'
          ? { monidApiKey: { action: 'set', value: clean } }
          : { tikhubApiKey: { action: 'set', value: clean } }),
        ...(creds?.canPersist ? { preferLocalFile: true } : {}),
      });
      if (provider === 'monid') setMonidDraft('');
      else setTikhubDraft('');
      await refreshSnapshot();
      setCredFeedback(`${provider === 'monid' ? 'Monid' : 'TikHub'} 密钥已保存（仅展示掩码）。`);
    }, clean);
  };

  const handleTestProviderKey = (provider: 'monid' | 'tikHub') => {
    const clean = stripBearerPrefix(provider === 'monid' ? monidDraft : tikhubDraft);
    return runCredAction(async () => {
      const res = await testGatewayConnection({
        source: provider,
        temporaryApiKey: clean || null,
      });
      if (res.ok) setCredFeedback(res.summary || '网关连通测试通过');
      else setCredError(redactSecretFromMessage(res.summary || '测试未通过', clean));
    }, clean);
  };

  const handleRemoveProviderKey = (provider: 'monid' | 'tikHub' | 'ai') =>
    runCredAction(async () => {
      await saveCredentials({
        ...(provider === 'monid'
          ? { monidApiKey: { action: 'remove' } }
          : provider === 'tikHub'
            ? { tikhubApiKey: { action: 'remove' } }
            : { aiApiKey: { action: 'remove' } }),
      });
      setConfirmRemoveProvider(null);
      await refreshSnapshot();
      setCredFeedback('已清除保存的密钥。');
    });

  const handleTestAi = () => {
    const clean = stripBearerPrefix(aiKeyDraft);
    return runCredAction(async () => {
      const res = await testAiConnection({
        baseUrl: aiBaseUrl.trim() || null,
        model: aiModel.trim() || null,
        apiKey: clean || null,
      });
      if (res.ok) setCredFeedback(res.message);
      else setCredError(redactSecretFromMessage(res.message, clean));
    }, clean);
  };

  const handleSaveAi = () => {
    const clean = stripBearerPrefix(aiKeyDraft);
    return runCredAction(async () => {
      await saveCredentials({
        ...(clean ? { aiApiKey: { action: 'set', value: clean } } : {}),
        aiBaseUrl: aiBaseUrl.trim()
          ? { action: 'set', value: aiBaseUrl.trim() }
          : { action: 'resetDefault' },
        aiModel: aiModel.trim()
          ? { action: 'set', value: aiModel.trim() }
          : { action: 'resetDefault' },
        ...(creds?.canPersist ? { preferLocalFile: true } : {}),
      });
      setAiKeyDraft('');
      await refreshSnapshot();
      setCredFeedback('AI 配置已保存。');
    }, clean);
  };

  const handleMigrateKeychain = () =>
    runCredAction(async () => {
      const res = await migrateKeychainCredentials();
      await refreshSnapshot();
      setCredFeedback(
        res.migratedProviders.length > 0
          ? `已将 ${res.migratedProviders.join('、')} 从系统钥匙串迁移至本机安全存储。`
          : '未发现需要迁移的钥匙串凭据。',
      );
    });

  const handleCopyCommand = async (toolId: string, cmd: string) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }

    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(cmd);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      const inputEl = commandInputRefs.current[toolId];
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
        inputEl.setSelectionRange?.(0, cmd.length);
      }
      try {
        if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
          copied = document.execCommand('copy');
        }
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopyFailedToolId(null);
      setCopiedToolId(toolId);
    } else {
      setCopiedToolId(null);
      setCopyFailedToolId(toolId);
    }

    copyTimerRef.current = window.setTimeout(() => {
      setCopiedToolId(null);
      setCopyFailedToolId(null);
      copyTimerRef.current = null;
    }, 3500);
  };

  const hasKeychainProvider =
    Boolean(creds?.usesKeychain) &&
    (creds?.monid.source === 'keychain' ||
      creds?.tikhub.source === 'keychain' ||
      creds?.ai.source === 'keychain');

  const tikhubPct =
    tikhubUsage && tikhubUsage.limit > 0
      ? Math.min(100, Math.round((tikhubUsage.used / tikhubUsage.limit) * 100))
      : 0;
  const tikhubFillClass =
    tikhubPct >= 100
      ? 'sketch-progress-fill sketch-progress-fill--danger'
      : tikhubPct >= 85
        ? 'sketch-progress-fill sketch-progress-fill--warning'
        : 'sketch-progress-fill';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Dual Data Source Routing & Live Balances */}
      <SketchCard
        variant="raised"
        style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
        data-testid="settings-datasource-card"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>BYOK 密钥与数据源</h2>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
              当前主数据源：{formatDataSourceLabel(creds?.dataSource)} · 仅展示掩码预览
              {creds?.dataSourceFromEnv ? '（当前由环境变量 INCHWISE_DATA_SOURCE 控制）' : ''}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {hasKeychainProvider ? (
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => void handleMigrateKeychain()}
                disabled={busyCred}
                data-testid="migrate-keychain-btn"
              >
                转为免密保存…
              </SketchButton>
            ) : null}
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => openSetupWizard(1)}
              data-testid="reopen-wizard-btn"
            >
              重新打开首次引导
            </SketchButton>
          </div>
        </div>

        {/* Data Source Preference 3-way selector */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <span style={{ fontSize: '12px', fontWeight: 600 }}>数据源路由策略</span>
          <div className="sketch-chip-row" role="group" aria-label="主数据源选择">
            {(
              [
                {
                  id: 'auto',
                  label: '自动（Monid 优先 + TikHub 异常安全兜底）',
                },
                { id: 'monid', label: '仅使用 Monid' },
                { id: 'tikHub', label: '仅使用 TikHub' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="sketch-chip"
                aria-pressed={creds?.dataSource === opt.id}
                disabled={busyCred || Boolean(creds?.dataSourceFromEnv)}
                onClick={() => void handleDataSourceChange(opt.id)}
                data-testid={`datasource-option-${opt.id}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {credFeedback ? (
          <div
            className="sketch-feedback sketch-feedback--ok"
            role="status"
            data-testid="settings-cred-feedback"
          >
            {credFeedback}
          </div>
        ) : null}
        {credError ? (
          <div
            className="sketch-feedback sketch-feedback--error"
            role="alert"
            data-testid="settings-cred-error"
          >
            {credError}
          </div>
        ) : null}

        {/* Monid Balance + Key Management */}
        <div
          className="sketch-card sketch-card--subtle"
          style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
          data-testid="monid-settings-box"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <strong>Monid</strong>
              <span style={{ marginLeft: '8px', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
                来源：{creds ? SOURCE_LABELS[creds.monid.source] : '—'}
                {creds?.monid.configured
                  ? ` · ${creds.monid.maskedPreview ?? '已配置'}`
                  : ''}
              </span>
            </div>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              {creds?.monid.configured ? (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void loadMonidBalance()}
                  disabled={loadingBalance}
                  data-testid="refresh-monid-balance-btn"
                >
                  {loadingBalance ? '查询中…' : '刷新余额'}
                </SketchButton>
              ) : null}
              <SketchButton
                variant="inline"
                size="sm"
                onClick={() =>
                  void openExternalUrl(monidBalance?.topupUrl || 'https://monid.ai').catch(
                    (err) =>
                      setCredError(err instanceof Error ? err.message : String(err)),
                  )
                }
                data-testid="monid-topup-link"
              >
                前往充值 ↗
              </SketchButton>
            </div>
          </div>

          {monidBalance ? (
            <div style={{ fontSize: '12px' }} data-testid="monid-balance-info">
              可用余额：
              <strong className="tabular-nums">
                <TabularNumber value={monidBalance.balanceUsd} format="currencyUsd" />
              </strong>
              {monidBalance.heldUsd !== null ? (
                <span>
                  {' '}
                  · 冻结{' '}
                  <TabularNumber value={monidBalance.heldUsd} format="currencyUsd" />
                </span>
              ) : null}
              {monidBalance.freeCreditUsd !== null ? (
                <span>
                  {' '}
                  · 赠送{' '}
                  <TabularNumber value={monidBalance.freeCreditUsd} format="currencyUsd" />
                </span>
              ) : null}
              {monidBalance.summary &&
              !(monidBalance.balanceUsd !== null &&
                monidBalance.summary.includes(monidBalance.balanceUsd.toFixed(2))) ? (
                ` · ${monidBalance.summary}`
              ) : ''}
            </div>
          ) : monidBalanceErr ? (
            <div style={{ fontSize: '12px', color: 'var(--sketch-negative-red)' }}>
              余额查询失败：{monidBalanceErr}
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label htmlFor={monidInputId} className="visually-hidden">
              Monid API Key
            </label>
            <input
              id={monidInputId}
              type="password"
              className="sketch-input sketch-mono"
              style={{ flex: '1 1 220px' }}
              value={monidDraft}
              onChange={(e) => setMonidDraft(e.target.value)}
              placeholder="输入新 Monid Key（留空保留现有）"
              disabled={!creds?.canPersist || creds?.monid.source === 'environment'}
              autoComplete="off"
              data-testid="settings-monid-input"
            />
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => void handleTestProviderKey('monid')}
              disabled={busyCred || (!monidDraft.trim() && !creds?.monid.configured)}
              data-testid="settings-test-monid-btn"
            >
              测试连接
            </SketchButton>
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => void handleSaveProviderKey('monid')}
              disabled={busyCred || !monidDraft.trim() || !creds?.canPersist}
              data-testid="settings-save-monid-btn"
            >
              保存
            </SketchButton>
            {creds?.monid.configured && creds.canPersist && creds.monid.source !== 'environment' ? (
              confirmRemoveProvider === 'monid' ? (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void handleRemoveProviderKey('monid')}
                  disabled={busyCred}
                  data-testid="settings-confirm-remove-monid-btn"
                >
                  确认清除
                </SketchButton>
              ) : (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => setConfirmRemoveProvider('monid')}
                  data-testid="settings-remove-monid-btn"
                >
                  清除
                </SketchButton>
              )
            ) : null}
          </div>
        </div>

        {/* TikHub Quota 5000 Progress Bar + Key Management */}
        <div
          className="sketch-card sketch-card--subtle"
          style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
          data-testid="tikhub-settings-box"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <strong>TikHub</strong>
              <span style={{ marginLeft: '8px', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
                来源：{creds ? SOURCE_LABELS[creds.tikhub.source] : '—'}
                {creds?.tikhub.configured
                  ? ` · ${creds.tikhub.maskedPreview ?? '已配置'}`
                  : ''}
              </span>
            </div>
            <span style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }} className="tabular-nums">
              本月已用 {tikhubUsage?.used ?? 0} / {tikhubUsage?.limit ?? 5000} 次 · 约{' '}
              <TabularNumber value={tikhubUsage?.estimatedUsd ?? 0} format="currencyUsd" />
            </span>
          </div>

          <div
            className="sketch-progress-track"
            style={{ width: '100%', height: '8px' }}
            role="progressbar"
            aria-valuenow={tikhubPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="TikHub 本月调用配额"
            data-testid="tikhub-quota-progress"
          >
            <div className={tikhubFillClass} style={{ width: `${tikhubPct}%` }} />
          </div>
          <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
            每月上限 {(tikhubUsage?.limit ?? 5000).toLocaleString('en-US')} 次（约 $50）；超额将自动暂停请求以免超支。
            {formatTikhubQuotaProjection({
              used: tikhubUsage?.used ?? 0,
              limit: tikhubUsage?.limit ?? 5000,
              enabledCount: (snapshot?.accounts ?? []).filter((a) => a.enabled).length,
            })}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label htmlFor={tikhubInputId} className="visually-hidden">
              TikHub API Key
            </label>
            <input
              id={tikhubInputId}
              type="password"
              className="sketch-input sketch-mono"
              style={{ flex: '1 1 220px' }}
              value={tikhubDraft}
              onChange={(e) => setTikhubDraft(e.target.value)}
              placeholder="输入新 TikHub Token（留空保留现有）"
              disabled={!creds?.canPersist || creds?.tikhub.source === 'environment'}
              autoComplete="off"
              data-testid="settings-tikhub-input"
            />
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => void handleTestProviderKey('tikHub')}
              disabled={busyCred || (!tikhubDraft.trim() && !creds?.tikhub.configured)}
            >
              测试连接
            </SketchButton>
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => void handleSaveProviderKey('tikHub')}
              disabled={busyCred || !tikhubDraft.trim() || !creds?.canPersist}
              data-testid="settings-save-tikhub-btn"
            >
              保存
            </SketchButton>
            {creds?.tikhub.configured && creds.canPersist && creds.tikhub.source !== 'environment' ? (
              confirmRemoveProvider === 'tikHub' ? (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void handleRemoveProviderKey('tikHub')}
                  disabled={busyCred}
                >
                  确认清除
                </SketchButton>
              ) : (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => setConfirmRemoveProvider('tikHub')}
                >
                  清除
                </SketchButton>
              )
            ) : null}
          </div>
        </div>

        {/* AI Configuration */}
        <div
          className="sketch-card sketch-card--subtle"
          style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
          data-testid="ai-settings-box"
        >
          <div>
            <strong>AI 复盘与对标拆解模型</strong>
            <span style={{ marginLeft: '8px', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
              来源：{creds ? SOURCE_LABELS[creds.ai.source] : '—'}
              {creds?.ai.configured ? ` · ${creds.ai.maskedPreview ?? '已配置'}` : ''}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div className="sketch-field">
              <label htmlFor={aiBaseInputId} className="sketch-field-label">
                Base URL
              </label>
              <input
                id={aiBaseInputId}
                type="text"
                className="sketch-input sketch-mono"
                value={aiBaseUrl}
                onChange={(e) => setAiBaseUrl(e.target.value)}
                disabled={Boolean(creds?.ai.baseUrlFromEnv)}
              />
            </div>
            <div className="sketch-field">
              <label htmlFor={aiModelInputId} className="sketch-field-label">
                Model
              </label>
              <input
                id={aiModelInputId}
                type="text"
                className="sketch-input sketch-mono"
                value={aiModel}
                onChange={(e) => setAiModel(e.target.value)}
                disabled={Boolean(creds?.ai.modelFromEnv)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label htmlFor={aiKeyInputId} className="visually-hidden">
              AI API Key
            </label>
            <input
              id={aiKeyInputId}
              type="password"
              className="sketch-input sketch-mono"
              style={{ flex: '1 1 220px' }}
              value={aiKeyDraft}
              onChange={(e) => setAiKeyDraft(e.target.value)}
              placeholder="输入新 AI API Key（留空仅更新 URL/Model）"
              disabled={!creds?.canPersist || creds?.ai.source === 'environment'}
              autoComplete="off"
              data-testid="settings-ai-key-input"
            />
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => void handleTestAi()}
              disabled={busyCred || (!aiKeyDraft.trim() && !creds?.ai.configured)}
              data-testid="settings-test-ai-btn"
            >
              测试 AI 连接
            </SketchButton>
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() => void handleSaveAi()}
              disabled={busyCred || !creds?.canPersist}
              data-testid="settings-save-ai-btn"
            >
              保存 AI 配置
            </SketchButton>
          </div>
        </div>

        {/* Feishu Bot Webhook Notification (collapsible optional card) */}
        <details className="sketch-disclosure" data-testid="feishu-settings-section">
          <summary className="sketch-disclosure-summary">
            <span style={{ fontWeight: 600 }}>团队飞书机器人通知（可选）</span>
            <span style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)', marginLeft: 'auto' }}>
              {creds?.feishu?.configured
                ? `${SOURCE_LABELS[creds.feishu.source] ?? '已配置'}${
                    creds.feishu.maskedPreview ? ` · ${creds.feishu.maskedPreview}` : ''
                  }`
                : '未配置'}
            </span>
          </summary>
          <div className="sketch-disclosure-body" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <label htmlFor={feishuWebhookInputId} className="visually-hidden">
                飞书群机器人 Webhook 地址
              </label>
              <input
                id={feishuWebhookInputId}
                type="password"
                className="sketch-input sketch-mono"
                style={{ flex: '1 1 240px' }}
                value={feishuWebhookDraft}
                onChange={(e) => setFeishuWebhookDraft(e.target.value)}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                disabled={!creds?.canPersist || creds?.feishu?.source === 'environment'}
                autoComplete="off"
                data-testid="settings-feishu-webhook-input"
              />
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => {
                  const clean = feishuWebhookDraft.trim();
                  if (!clean) return;
                  void runCredAction(async () => {
                    await saveCredentials({
                      feishuWebhook: { action: 'set', value: clean },
                      preferLocalFile: true,
                    });
                    setFeishuWebhookDraft('');
                    await refreshSnapshot();
                    setCredFeedback('已保存飞书机器人 Webhook（仅本机加密/脱敏存储）。');
                  }, clean);
                }}
                disabled={busyCred || !feishuWebhookDraft.trim() || !creds?.canPersist}
                data-testid="settings-save-feishu-btn"
              >
                保存通知地址
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => {
                  void runCredAction(async () => {
                    const res = await sendFeishuNotification({
                      kind: 'test',
                      title: '积微 Inchwise 测试战报',
                      body: '✅ 飞书交互战报卡片连接成功！后续支持一键推送周报或里程碑突破通知。',
                    });
                    setCredFeedback(res.message);
                  });
                }}
                disabled={busyCred || !creds?.feishu?.configured}
                data-testid="settings-test-feishu-btn"
              >
                发送测试战报卡片
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => {
                  void runCredAction(async () => {
                    const weekStart = getDefaultReportWeekStart();
                    const weekly = snapshot
                      ? computeWeeklyReport(snapshot, buildReviewWorkItems(snapshot), weekStart)
                      : null;
                    const body = weekly
                      ? [
                          `统计周期：${weekly.weekStart} ~ ${weekly.weekEnd} · 发布 ${weekly.publishedCount} 条`,
                          `本周净增：${
                            weekly.followerDelta !== null
                              ? `${weekly.followerDelta >= 0 ? '+' : ''}${weekly.followerDelta.toLocaleString('zh-CN')}`
                              : '—'
                          }`,
                          weekly.topWorks.length > 0
                            ? `重点表现：${weekly.topWorks
                                .slice(0, 2)
                                .map((w) => `[${w.platform}] ${w.title}`)
                                .join('；')}`
                            : '',
                        ]
                          .filter(Boolean)
                          .join('\n')
                      : '暂无近 7 天汇总数据，已发送当前频道快照概览。';
                    const res = await sendFeishuNotification({
                      kind: 'weekly',
                      title: '积微近 7 天创作者战报',
                      body,
                    });
                    setCredFeedback(res.message);
                  });
                }}
                disabled={busyCred || !creds?.feishu?.configured}
                data-testid="settings-push-feishu-weekly-btn"
              >
                推送近期周报
              </SketchButton>
              {creds?.feishu?.configured && creds.feishu.source !== 'environment' ? (
                <SketchButton
                  variant="inline"
                  size="sm"
                  onClick={() => {
                    void runCredAction(async () => {
                      await saveCredentials({ feishuWebhook: { action: 'remove' } });
                      setFeishuWebhookDraft('');
                      await refreshSnapshot();
                      setCredFeedback('已清除飞书机器人 Webhook。');
                    });
                  }}
                  disabled={busyCred}
                  data-testid="settings-remove-feishu-btn"
                >
                  清除
                </SketchButton>
              ) : null}
            </div>
            <p style={{ margin: 0, fontSize: '11.5px', color: 'var(--sketch-ink-muted)' }}>
              Webhook 仅保存在本机凭证存储，界面只展示脱敏摘要，不会把完整地址回写页面。
            </p>
          </div>
        </details>
      </SketchCard>

      {/* Local Environment Check (yt-dlp / ffmpeg / node / chrome-edge) */}
      <SketchCard
        variant="raised"
        style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        data-testid="local-environment-card"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>
              本地依赖环境（{envReport?.readyCount ?? 0} / {envReport?.totalCount ?? 4} 就绪）
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
              系统：{formatPlatformOsLabel(envReport?.platform)} · 支持 yt-dlp、FFmpeg、Node.js (&ge; 22.5) 与 Chrome/Edge
            </p>
          </div>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => void runEnvCheck()}
            disabled={loadingEnv}
            data-testid="recheck-env-btn"
          >
            {loadingEnv ? '检测中…' : '重新检测'}
          </SketchButton>
        </div>

        <div className="sketch-tool-grid">
          {(envReport?.tools ?? []).map((tool) => {
            const badgeClass =
              tool.status === 'ready' ? 'sketch-badge sketch-badge--ok' : 'sketch-badge sketch-badge--warn';
            const statusText =
              tool.status === 'ready'
                ? '已就绪'
                : tool.status === 'outdated'
                  ? '版本过旧'
                  : '未安装';

            return (
              <div
                key={tool.id}
                className="sketch-tool-card"
                data-testid={`env-tool-${tool.id}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                  <strong style={{ fontSize: '13px' }}>{tool.name}</strong>
                  <span className={badgeClass}>{statusText}</span>
                </div>
                <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }} title={tool.path ?? undefined}>
                  {tool.version ? `版本 ${tool.version}` : tool.requirement ? `要求 ${tool.requirement}` : '未检测到可执行文件'}
                  {' · '}
                  {tool.hint}
                </div>
                {tool.installCommand ? (
                  <>
                    <div className="sketch-command-box" data-testid={`env-cmd-${tool.id}`}>
                      <input
                        ref={(el) => {
                          commandInputRefs.current[tool.id] = el;
                        }}
                        type="text"
                        readOnly
                        value={tool.installCommand}
                        aria-label={`${tool.name} 安装命令`}
                        data-testid={`env-cmd-input-${tool.id}`}
                        onClick={(e) => e.currentTarget.select()}
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: 'inherit',
                          font: 'inherit',
                          width: '100%',
                          minWidth: 0,
                          padding: 0,
                        }}
                      />
                      <span className="visually-hidden" aria-hidden="true">
                        {tool.installCommand}
                      </span>
                      <SketchButton
                        variant="quiet"
                        size="sm"
                        onClick={() => void handleCopyCommand(tool.id, tool.installCommand!)}
                        data-testid={`copy-env-cmd-${tool.id}`}
                      >
                        {copiedToolId === tool.id ? '已复制' : '复制命令'}
                      </SketchButton>
                    </div>
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid={`copy-env-status-${tool.id}`}
                      className={
                        copiedToolId === tool.id || copyFailedToolId === tool.id
                          ? 'sketch-field-hint'
                          : 'visually-hidden'
                      }
                      style={
                        copyFailedToolId === tool.id
                          ? { color: 'var(--sketch-warning-amber)' }
                          : copiedToolId === tool.id
                            ? { color: 'var(--sketch-positive-green)' }
                            : undefined
                      }
                    >
                      {copiedToolId === tool.id
                        ? `已复制：${tool.installCommand}`
                        : copyFailedToolId === tool.id
                          ? '剪贴板不可用，已选中命令请手动复制'
                          : ''}
                    </div>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      </SketchCard>
    </div>
  );
}

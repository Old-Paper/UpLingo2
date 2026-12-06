import { useEffect, useRef, useState } from 'react';
import {
  deleteAccount,
  openExternalUrl,
  refreshAccountData,
  setAccountEnabled,
  subscribeRefreshProgress,
  type AccountDto,
  type GatewayRefreshProgressEvent,
  type PlatformBindingDto,
  type RefreshMode,
} from '../../api';
import { sidecarCollect } from '../../api/sidecar';
import { useAccountUndo } from '../../state/accountUndo';
import {
  API_SUPPORTED_PLATFORMS,
  CreatorAvatar,
  KeySetupPrompt,
  SketchButton,
  SketchCard,
  normalizePlatformName,
} from '../sketchbook';

export interface AccountDetailHeaderProps {
  account: AccountDto;
  binding?: PlatformBindingDto;
  gatewayConfigured: boolean;
  worksFetchedToday?: boolean;
  showManualEntry?: boolean;
  onToggleManualEntry?: () => void;
  onEdit: () => void;
  onConnect: () => void;
  onOpenSidecar?: () => void;
  onUpdated: () => Promise<void>;
  onDeleted: () => Promise<void>;
}

export function AccountDetailHeader({
  account,
  binding,
  gatewayConfigured,
  worksFetchedToday = false,
  showManualEntry = false,
  onToggleManualEntry,
  onEdit,
  onConnect,
  onOpenSidecar,
  onUpdated,
  onDeleted,
}: AccountDetailHeaderProps) {
  const { registerDeletedAccount } = useAccountUndo();
  const [refreshing, setRefreshing] = useState(false);
  const [browserCollecting, setBrowserCollecting] = useState(false);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [progress, setProgress] = useState<GatewayRefreshProgressEvent | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [warningNote, setWarningNote] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const [showSidecarHintBtn, setShowSidecarHintBtn] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busyToggle, setBusyToggle] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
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
    setBrowserCollecting(false);
    setBusyToggle(false);
    setStatusNote(null);
    setWarningNote(null);
    setErrorNote(null);
    setShowSidecarHintBtn(false);
    setConfirmDelete(false);
    setProgress(null);
    setRefreshMenuOpen(false);
    setMoreMenuOpen(false);
  }, [account.id]);

  useEffect(() => {
    if (!refreshMenuOpen && !moreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        menuWrapRef.current &&
        e.target instanceof Node &&
        !menuWrapRef.current.contains(e.target)
      ) {
        setRefreshMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRefreshMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [refreshMenuOpen, moreMenuOpen]);

  const normalizedPlatform = normalizePlatformName(account.platform);
  const isApiPlatform = API_SUPPORTED_PLATFORMS.has(normalizedPlatform);
  const isBound = Boolean(binding);

  const handleRefreshSingle = async (mode: RefreshMode = 'smart') => {
    if (refreshing || browserCollecting || !isApiPlatform || !isBound) return;
    const gen = ++actionGenRef.current;
    const targetId = account.id;
    setRefreshMenuOpen(false);
    setRefreshing(true);
    setStatusNote(null);
    setWarningNote(null);
    setErrorNote(null);
    setShowSidecarHintBtn(false);
    setProgress(null);

    let unlisten: (() => void) | undefined;
    try {
      unlisten = await subscribeRefreshProgress((ev) => {
        if (mountedRef.current && actionGenRef.current === gen && ev.accountId === targetId) {
          setProgress(ev);
        }
      });
      const res = await refreshAccountData(targetId, mode);
      if (!mountedRef.current || actionGenRef.current !== gen) return;
      if (res.warning) {
        setWarningNote(res.warning);
      }
      if (mode === 'followersOnly' || res.skippedWorksToday) {
        setStatusNote(
          `粉丝同步完成${res.followers !== null ? `：当前粉丝 ${res.followers}` : ''}${res.skippedWorksToday ? '（今日作品已最新，已跳过重复拉取）' : ''}`,
        );
      } else {
        setStatusNote(
          `同步完成：保留 ${res.worksKept} 条作品${res.followers !== null ? ` · 当前粉丝 ${res.followers}` : ''}`,
        );
      }
      await onUpdated();
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorNote(err instanceof Error ? err.message : String(err));
      }
    } finally {
      unlisten?.();
      if (mountedRef.current && actionGenRef.current === gen) {
        setRefreshing(false);
        setProgress(null);
      }
    }
  };

  const handleBrowserCollectBrand = async () => {
    if (browserCollecting || refreshing) return;
    const gen = ++actionGenRef.current;
    const targetBrand = account.brand;
    setRefreshMenuOpen(false);
    setBrowserCollecting(true);
    setStatusNote(null);
    setWarningNote(null);
    setErrorNote(null);
    setShowSidecarHintBtn(false);
    try {
      const res = await sidecarCollect({ brand: targetBrand });
      if (!mountedRef.current || actionGenRef.current !== gen) return;
      if (res.problems.length > 0) {
        setErrorNote(res.problems.join('；'));
        setShowSidecarHintBtn(true);
      }
      if (res.summary) {
        setStatusNote(res.summary);
      }
      await onUpdated();
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorNote(err instanceof Error ? err.message : String(err));
        setShowSidecarHintBtn(true);
      }
    } finally {
      if (mountedRef.current && actionGenRef.current === gen) {
        setBrowserCollecting(false);
      }
    }
  };

  const handleToggleEnabled = async () => {
    const gen = ++actionGenRef.current;
    const targetId = account.id;
    const nextEnabled = !account.enabled;
    setBusyToggle(true);
    setErrorNote(null);
    try {
      await setAccountEnabled(targetId, nextEnabled);
      if (!mountedRef.current || actionGenRef.current !== gen) return;
      await onUpdated();
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorNote(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && actionGenRef.current === gen) {
        setBusyToggle(false);
      }
    }
  };

  const handleDelete = async () => {
    const gen = ++actionGenRef.current;
    const targetId = account.id;
    const targetBrand = account.brand;
    setBusyToggle(true);
    setErrorNote(null);
    try {
      const res = await deleteAccount(targetId);
      if (!mountedRef.current || actionGenRef.current !== gen) return;
      setConfirmDelete(false);
      registerDeletedAccount({
        undoId: res.undoId,
        displayName: res.displayName,
        accountId: targetId,
        brand: targetBrand,
      });
      await onDeleted();
    } catch (err) {
      if (mountedRef.current && actionGenRef.current === gen) {
        setErrorNote(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && actionGenRef.current === gen) {
        setBusyToggle(false);
      }
    }
  };

  return (
    <SketchCard
      variant="raised"
      style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
      data-testid="account-detail-header"
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
          <CreatorAvatar
            avatarUrl={account.avatarUrl}
            label={account.displayName || account.brand}
            size={44}
            platformBadge={account.platform}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 600 }}>
                {normalizedPlatform} · {account.displayName}
              </h2>
              <span
                className={`sketch-badge ${account.enabled ? 'sketch-badge--ok' : 'sketch-badge--muted'}`}
                data-testid="account-enabled-badge"
              >
                {account.enabled ? '已启用' : '已停用'}
              </span>
              {isBound ? (
                <span
                  className="sketch-badge sketch-badge--muted"
                  title={binding?.id ? `平台标识：${binding.id}` : undefined}
                  data-testid="account-bound-badge"
                >
                  已绑定
                </span>
              ) : null}
            </div>

            <div style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)', marginTop: '3px' }}>
              品牌：{account.brand}
              {account.notes ? ` · ${account.notes}` : ''}
              {account.url ? (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="sketch-btn sketch-btn--inline sketch-btn--sm"
                    style={{ padding: '0 4px', minHeight: '26px', minWidth: '24px', fontSize: '12px' }}
                    onClick={() =>
                      void openExternalUrl(account.url).catch((err) =>
                        setErrorNote(err instanceof Error ? err.message : String(err)),
                      )
                    }
                  >
                    打开主页 ↗
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div
          style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}
          ref={menuWrapRef}
        >
          {account.enabled ? (
            isApiPlatform && isBound ? (
              <div className="sketch-split-refresh-wrap">
                <div className="sketch-split-refresh">
                  <button
                    type="button"
                    className="sketch-split-refresh-main"
                    onClick={() =>
                      gatewayConfigured
                        ? void handleRefreshSingle('smart')
                        : void handleBrowserCollectBrand()
                    }
                    disabled={refreshing || browserCollecting}
                    title={
                      !gatewayConfigured
                        ? `使用本机已登录浏览器同步「${account.brand}」（免 API 额度）`
                        : worksFetchedToday
                          ? '今日作品已拉取，本次仅更新粉丝数'
                          : '拉取该账号最新粉丝与作品'
                    }
                    data-testid="account-refresh-btn"
                  >
                    <span>
                      {refreshing || browserCollecting
                        ? '同步中…'
                        : !gatewayConfigured
                          ? '浏览器同步'
                          : worksFetchedToday
                            ? '刷新粉丝'
                            : '刷新数据'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sketch-split-refresh-caret"
                    aria-label="选择单账号刷新方式"
                    aria-haspopup="menu"
                    aria-expanded={refreshMenuOpen}
                    disabled={refreshing || browserCollecting}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setRefreshMenuOpen((prev) => !prev);
                    }}
                    data-testid="account-refresh-menu-btn"
                  >
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path
                        d="M3 4.5L6 7.5L9 4.5"
                        stroke="currentColor"
                        strokeWidth="1.65"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>

                {refreshMenuOpen ? (
                  <div className="sketch-refresh-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="sketch-refresh-menu-item"
                      onClick={() => {
                        setRefreshMenuOpen(false);
                        void handleBrowserCollectBrand();
                      }}
                      data-testid="account-browser-collect-btn"
                    >
                      <span className="sketch-refresh-menu-title">
                        <span>用已登录浏览器同步</span>
                        <span className="sketch-refresh-menu-tag">免额度</span>
                      </span>
                      <span className="sketch-refresh-menu-desc">直接从本机已登录后台同步「{account.brand}」</span>
                    </button>
                    {gatewayConfigured ? (
                      <>
                        <div className="sketch-refresh-menu-divider" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="sketch-refresh-menu-item"
                          onClick={() => void handleRefreshSingle('followersOnly')}
                          data-testid="account-refresh-followers-only"
                        >
                          <span className="sketch-refresh-menu-title">
                            <span>仅刷粉丝数</span>
                            <span className="sketch-refresh-menu-tag">1 次请求</span>
                          </span>
                          <span className="sketch-refresh-menu-desc">只更新今日粉丝与头像，不拉作品</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="sketch-refresh-menu-item"
                          onClick={() => void handleRefreshSingle('forceWithWorks')}
                          data-testid="account-refresh-force-works"
                        >
                          <span className="sketch-refresh-menu-title">
                            <span>强制重拉作品与封面</span>
                          </span>
                          <span className="sketch-refresh-menu-desc">拉取近期视频数据并补齐封面缓存</span>
                        </button>
                      </>
                    ) : null}
                    {onOpenSidecar ? (
                      <>
                        <div className="sketch-refresh-menu-divider" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="sketch-refresh-menu-item"
                          onClick={() => {
                            setRefreshMenuOpen(false);
                            onOpenSidecar();
                          }}
                          data-testid="account-wechat-sidecar-btn"
                        >
                          <span className="sketch-refresh-menu-title">
                            <span>管理浏览器登录状态…</span>
                          </span>
                        </button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <SketchButton
                variant="primaryInk"
                size="sm"
                onClick={onConnect}
                data-testid="account-connect-btn"
              >
                {normalizedPlatform === '视频号' ? '绑定 / 扫码…' : '连接主页…'}
              </SketchButton>
            )
          ) : null}

          {isBound && onToggleManualEntry ? (
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={onToggleManualEntry}
              data-testid="account-toggle-manual-btn"
            >
              {showManualEntry ? '收起补录' : '+ 手工补录'}
            </SketchButton>
          ) : null}

          <div className="sketch-split-refresh-wrap">
            <SketchButton
              variant="quiet"
              size="sm"
              aria-label="更多账号操作"
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => {
                setRefreshMenuOpen(false);
                setConfirmDelete(false);
                setMoreMenuOpen((prev) => !prev);
              }}
              data-testid="account-more-menu-btn"
            >
              ⋯
            </SketchButton>

            {moreMenuOpen ? (
              <div className="sketch-refresh-menu" role="menu" style={{ minWidth: '176px' }}>
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onEdit();
                  }}
                  data-testid="account-edit-btn"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>编辑资料</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sketch-refresh-menu-item"
                  disabled={busyToggle}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleToggleEnabled();
                  }}
                  data-testid="account-toggle-enabled-btn"
                >
                  <span className="sketch-refresh-menu-title">
                    <span>{account.enabled ? '停用平台' : '启用平台'}</span>
                  </span>
                </button>
                {!isBound && account.enabled ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="sketch-refresh-menu-item"
                    disabled={browserCollecting || refreshing}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleBrowserCollectBrand();
                    }}
                    data-testid="account-browser-collect-btn"
                  >
                    <span className="sketch-refresh-menu-title">
                      <span>用登录浏览器同步</span>
                    </span>
                  </button>
                ) : null}
                <div className="sketch-refresh-menu-divider" role="separator" />
                {confirmDelete ? (
                  <div style={{ display: 'flex', gap: '6px', padding: '6px 8px' }}>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void handleDelete();
                      }}
                      disabled={busyToggle}
                      data-testid="account-confirm-delete-btn"
                    >
                      确认删除
                    </SketchButton>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => setConfirmDelete(false)}
                    >
                      取消
                    </SketchButton>
                  </div>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className="sketch-refresh-menu-item"
                    style={{ color: 'var(--sketch-negative-red)' }}
                    onClick={() => setConfirmDelete(true)}
                    data-testid="account-delete-btn"
                  >
                    <span className="sketch-refresh-menu-title">
                      <span>删除平台…</span>
                    </span>
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {isApiPlatform && isBound && !gatewayConfigured ? (
        <KeySetupPrompt
          kind="gateway"
          variant="inline"
          description="配置 Monid 或 TikHub 密钥后即可拉取最新粉丝与作品："
        />
      ) : null}

      {progress ? (
        <div className="sketch-feedback sketch-feedback--ok" role="status">
          {progress.message} ({progress.done}/{progress.total})
        </div>
      ) : null}

      {warningNote ? (
        <div className="sketch-conflict-alert" role="status">
          {warningNote}
        </div>
      ) : null}

      {statusNote ? (
        <div className="sketch-feedback sketch-feedback--ok" role="status">
          {statusNote}
        </div>
      ) : null}

      {errorNote ? (
        <div className="sketch-feedback sketch-feedback--error" role="alert">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span>{errorNote}</span>
            {showSidecarHintBtn && onOpenSidecar ? (
              <SketchButton variant="quiet" size="sm" onClick={onOpenSidecar}>
                去登录浏览器账号 →
              </SketchButton>
            ) : null}
          </div>
          {!gatewayConfigured ? (
            <div style={{ marginTop: '6px' }}>
              <KeySetupPrompt kind="gateway" variant="inline" />
            </div>
          ) : null}
        </div>
      ) : null}
    </SketchCard>
  );
}

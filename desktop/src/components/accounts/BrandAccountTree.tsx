import { useState, type ReactNode } from 'react';
import {
  renameBrand,
  type AccountDto,
  type AccountSnapshotDto,
  type PlatformBindingDto,
} from '../../api';
import { platformToSidecarSlug } from '../../api/sidecar';
import {
  addDaysToCivilDay,
  computeBrandTodayFollowersSummary,
  getLocalTodayDay,
} from '../../domain/followerTrends';
import { makeSidecarHealthKey, useSidecarHealthMap } from '../../state/sidecarHealth';
import {
  API_SUPPORTED_PLATFORMS,
  CreatorAvatar,
  DeltaBadge,
  PlatformLogo,
  SketchButton,
  TabularNumber,
  normalizePlatformName,
  resolveBrandAvatarUrl,
} from '../sketchbook';

export interface BrandAccountTreeProps {
  accounts: AccountDto[];
  snapshots: AccountSnapshotDto[];
  bindings: Record<string, PlatformBindingDto>;
  selectedBrand: string | null;
  selectedAccountId: string | null;
  showSidecarGuide: boolean;
  onSelectBrand: (brand: string) => void;
  onSelectAccount: (account: AccountDto) => void;
  onConnectAccount: (account: AccountDto) => void;
  onOpenSidecarForAccount: (account: AccountDto) => void;
  onReloginExpiredAccount?: (account: AccountDto, slug: string) => void;
  onRefreshStaleAccount?: (account: AccountDto) => void;
  onBrandRenamed: (oldBrand: string, newBrand: string) => Promise<void>;
  onOpenCreate: (brand?: string | null) => void;
  onToggleSidecar: () => void;
  onOpenCsvImport: () => void;
  resizer?: ReactNode;
}

export function BrandAccountTree({
  accounts,
  snapshots,
  bindings,
  selectedBrand,
  selectedAccountId,
  showSidecarGuide,
  onSelectBrand,
  onSelectAccount,
  onConnectAccount,
  onOpenSidecarForAccount,
  onReloginExpiredAccount,
  onRefreshStaleAccount,
  onBrandRenamed,
  onOpenCreate,
  onToggleSidecar,
  onOpenCsvImport,
  resizer,
}: BrandAccountTreeProps) {
  const [renamingBrand, setRenamingBrand] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [savingRename, setSavingRename] = useState(false);
  const sidecarHealthMap = useSidecarHealthMap();

  const today = getLocalTodayDay();
  const staleCutoff = addDaysToCivilDay(today, -3);

  const brandOrder: string[] = [];
  const seen = new Set<string>();
  for (const acc of accounts) {
    const b = acc.brand.trim();
    if (b && !seen.has(b)) {
      seen.add(b);
      brandOrder.push(b);
    }
  }

  const latestMap = new Map<string, AccountSnapshotDto>();
  for (const snap of snapshots) {
    if (snap.status !== 'active') continue;
    const prevLatest = latestMap.get(snap.accountId);
    if (
      !prevLatest ||
      snap.date > prevLatest.date ||
      (snap.date === prevLatest.date && snap.capturedAt > prevLatest.capturedAt)
    ) {
      latestMap.set(snap.accountId, snap);
    }
  }

  const startRename = (brand: string) => {
    setRenamingBrand(brand);
    setRenameDraft(brand);
    setRenameErr(null);
  };

  const commitRename = async (fromBrand: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameErr('品牌名称不能为空。');
      return;
    }
    if (trimmed === fromBrand) {
      setRenamingBrand(null);
      setRenameErr(null);
      return;
    }
    setSavingRename(true);
    setRenameErr(null);
    try {
      await renameBrand(fromBrand, trimmed);
      setRenamingBrand(null);
      await onBrandRenamed(fromBrand, trimmed);
    } catch (err) {
      setRenameErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingRename(false);
    }
  };

  return (
    <aside
      className="wb-studio-list-pane wb-accounts-list-pane"
      aria-label="品牌账号树"
      data-testid="brand-account-tree"
    >
      <div className="wb-studio-list-head">
        <div className="wb-toolbar-row">
          <strong style={{ fontSize: '15px', fontWeight: 600 }}>
            账号 · {accounts.length}
          </strong>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => onOpenCreate(selectedBrand)}
            data-testid="accounts-header-create-btn"
          >
            + 新增账号…
          </SketchButton>
        </div>

        <div className="wb-inline-actions" style={{ gap: 6 }}>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={onToggleSidecar}
            data-testid="accounts-toggle-sidecar-btn"
          >
            {showSidecarGuide ? '收起助手' : '浏览器助手'}
          </SketchButton>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={onOpenCsvImport}
            disabled={accounts.length === 0}
            data-testid="accounts-open-csv-btn"
          >
            导入 CSV…
          </SketchButton>
        </div>
      </div>

      <div className="wb-studio-list-scroll sketch-scrollable">
        {brandOrder.map((brand) => {
          const brandAccs = accounts.filter((a) => a.brand.trim() === brand);
          const brandSummary = computeBrandTodayFollowersSummary(
            accounts,
            snapshots,
            brand,
            today,
          );
          const totalFollowers = brandSummary.totalFollowers;
          const hasFollowers = brandSummary.hasFollowers;
          const todayDeltaSum = brandSummary.todayDelta ?? 0;
          const hasTodayDelta = brandSummary.todayDelta !== null;

          const isBrandSelected = selectedBrand === brand;
          const isEditing = renamingBrand === brand;

          return (
            <div
              key={brand}
              className="wb-brand-group"
              data-selected={isBrandSelected ? 'true' : 'false'}
            >
              <div className="wb-brand-group-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                  <CreatorAvatar
                    avatarUrl={resolveBrandAvatarUrl(accounts, brand)}
                    label={brand}
                    size={28}
                  />
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                      <input
                        type="text"
                        className="sketch-input sketch-input--compact"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void commitRename(brand);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setRenamingBrand(null);
                            setRenameErr(null);
                          }
                        }}
                        aria-label={`重命名品牌 ${brand}`}
                        autoFocus
                        data-testid="rename-brand-input"
                      />
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() => void commitRename(brand)}
                          disabled={savingRename}
                          data-testid="rename-brand-save-btn"
                        >
                          保存
                        </SketchButton>
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() => {
                            setRenamingBrand(null);
                            setRenameErr(null);
                          }}
                        >
                          取消
                        </SketchButton>
                      </div>
                      {renameErr ? (
                        <div
                          style={{ fontSize: '11px', color: 'var(--sketch-negative-red)' }}
                          role="alert"
                          data-testid="rename-brand-error"
                        >
                          {renameErr}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="wb-brand-title-btn"
                      onClick={() => onSelectBrand(brand)}
                      data-testid={`brand-tree-item-${brand}`}
                    >
                      <strong
                        style={{
                          display: 'block',
                          fontSize: '13px',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {brand}
                      </strong>
                      <span className="tabular-nums" style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                        <TabularNumber value={hasFollowers ? totalFollowers : null} format="compact" />
                        {hasTodayDelta ? (
                          <span style={{ marginLeft: 5 }}>
                            <DeltaBadge delta={todayDeltaSum} prefix="今天 " variant="inline" />
                          </span>
                        ) : null}
                      </span>
                    </button>
                  )}
                </div>

                {!isEditing ? (
                  <div className="wb-brand-head-actions">
                    <button
                      type="button"
                      className="sketch-btn sketch-btn--inline sketch-btn--sm"
                      style={{ fontSize: '11px', padding: '0 4px', minHeight: '24px' }}
                      onClick={() => startRename(brand)}
                      data-testid={`rename-brand-btn-${brand}`}
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      className="sketch-btn sketch-btn--inline sketch-btn--sm"
                      style={{ fontSize: '12px', padding: '0 4px', minHeight: '24px' }}
                      title={`给 ${brand} 添加平台`}
                      aria-label={`给 ${brand} 添加平台`}
                      onClick={() => onOpenCreate(brand)}
                      data-testid={`brand-add-platform-${brand}`}
                    >
                      +
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Direct clickable platform rows inside the left tree with quick connect / WeChat QR entry */}
              <div className="wb-brand-platform-list">
                {brandAccs.map((acc) => {
                  const plat = normalizePlatformName(acc.platform);
                  const slug = platformToSidecarSlug(plat);
                  const latest = latestMap.get(acc.id);
                  const isSel = selectedAccountId === acc.id;
                  const isBound = Boolean(bindings[acc.id]);
                  const isApi = API_SUPPORTED_PLATFORMS.has(plat);
                  const healthEntry = sidecarHealthMap[makeSidecarHealthKey(acc.brand, plat)];
                  const isLoginExpired = acc.enabled && healthEntry?.loggedIn === false;
                  const isStale =
                    acc.enabled &&
                    !isLoginExpired &&
                    Boolean(latest) &&
                    latest!.date <= staleCutoff;
                  const showQuickConnect = acc.enabled && !isBound && isApi;
                  const showQuickWechatScan = acc.enabled && isBound && plat === '视频号';

                  return (
                    <div
                      key={acc.id}
                      className="wb-brand-platform-row-wrap"
                      data-selected={isSel ? 'true' : 'false'}
                      data-disabled={acc.enabled ? 'false' : 'true'}
                    >
                      <button
                        type="button"
                        className="wb-brand-platform-row"
                        data-selected={isSel ? 'true' : 'false'}
                        data-disabled={acc.enabled ? 'false' : 'true'}
                        data-testid={`brand-platform-row-${acc.id}`}
                        onClick={() => onSelectAccount(acc)}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                          <PlatformLogo platform={plat} size={15} />
                          <span className="wb-brand-platform-name">
                            {plat}
                            {acc.displayName &&
                            acc.displayName.trim() !== plat &&
                            acc.displayName.trim() !== brand ? (
                              <span style={{ color: 'var(--sketch-ink-muted)', fontWeight: 400, marginLeft: 4 }}>
                                {acc.displayName}
                              </span>
                            ) : null}
                          </span>
                          {isLoginExpired ? (
                            <span
                              className="wb-account-health-dot wb-account-health-dot--expired"
                              title={`登录可能已失效：${healthEntry?.detail || '请重新扫码'}`}
                              data-testid={`account-health-dot-${acc.id}`}
                              data-health="expired"
                              aria-label="登录已失效"
                            />
                          ) : isStale ? (
                            <span
                              className="wb-account-health-dot wb-account-health-dot--stale"
                              title={`数据已超过 3 天未更新（上次 ${latest!.date}）`}
                              data-testid={`account-health-dot-${acc.id}`}
                              data-health="stale"
                              aria-label="数据已过期"
                            />
                          ) : null}
                        </span>
                        <span className="tabular-nums" style={{ fontSize: '11.5px', color: 'var(--sketch-ink-muted)', flexShrink: 0 }}>
                          {!acc.enabled ? (
                            '停用'
                          ) : latest ? (
                            <TabularNumber value={latest.followers} format="compact" />
                          ) : isBound ? (
                            '待刷新'
                          ) : (
                            '未连接'
                          )}
                        </span>
                      </button>

                      {isLoginExpired && slug && onReloginExpiredAccount ? (
                        <button
                          type="button"
                          className="sketch-btn sketch-btn--inline sketch-btn--sm wb-tree-inline-action wb-tree-inline-action--warn"
                          onClick={() => {
                            onSelectAccount(acc);
                            onReloginExpiredAccount(acc, slug);
                          }}
                          data-testid={`row-relogin-${acc.id}`}
                        >
                          扫码续期
                        </button>
                      ) : showQuickConnect ? (
                        <button
                          type="button"
                          className="sketch-btn sketch-btn--inline sketch-btn--sm wb-tree-inline-action"
                          onClick={() => {
                            onSelectAccount(acc);
                            onConnectAccount(acc);
                          }}
                          data-testid={`row-connect-${acc.id}`}
                        >
                          连接
                        </button>
                      ) : showQuickWechatScan ? (
                        <button
                          type="button"
                          className="sketch-btn sketch-btn--inline sketch-btn--sm wb-tree-inline-action"
                          onClick={() => {
                            onSelectAccount(acc);
                            onOpenSidecarForAccount(acc);
                          }}
                          data-testid={`row-wechat-scan-${acc.id}`}
                        >
                          扫码
                        </button>
                      ) : isStale && onRefreshStaleAccount ? (
                        <button
                          type="button"
                          className="sketch-btn sketch-btn--inline sketch-btn--sm wb-tree-inline-action"
                          onClick={() => {
                            onSelectAccount(acc);
                            onRefreshStaleAccount(acc);
                          }}
                          data-testid={`row-refresh-${acc.id}`}
                        >
                          刷新
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {resizer}
    </aside>
  );
}

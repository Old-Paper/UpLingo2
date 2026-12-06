import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { refreshAccountData, type AccountDto } from '../api';
import { platformToSidecarSlug, sidecarCollect, sidecarLogin } from '../api/sidecar';
import { getLocalTodayDay } from '../domain/followerTrends';
import {
  AccountConnectModal,
  AccountDetailHeader,
  AccountFollowerChart,
  AccountWorksCard,
  BrandAccountTree,
  CsvImportPanel,
  ManualSnapshotForm,
  PendingReviewSection,
  SidecarGuideCard,
  SnapshotHistoryTable,
  usePendingReviewController,
  type AccountConnectMode,
  type ManualSnapshotEditTarget,
  type SidecarFeedback,
} from '../components/accounts';
import {
  API_SUPPORTED_PLATFORMS,
  KeySetupPrompt,
  LineArtEmptyState,
  SketchCard,
  SplitPaneResizer,
  normalizePlatformName,
  useResizablePaneWidth,
} from '../components/sketchbook';
import { useNavigation } from '../state/navigation';
import { recordDoctorPlatformStates } from '../state/sidecarHealth';
import { useToast } from '../state/toast';
import { useWorkspace } from '../state/workspace';

export function AccountsPage() {
  const { snapshot, refreshSnapshot } = useWorkspace();
  const {
    globalBrand,
    setGlobalBrand,
    selectedBrand,
    selectedAccountId,
    accountsFocus,
    navigateTo,
  } = useNavigation();
  const { showToast } = useToast();
  const treePane = useResizablePaneWidth('accountsTree', 276, 228, 400);

  const allAccounts = snapshot?.accounts ?? [];
  const accounts = useMemo(() => {
    if (!globalBrand) return allAccounts;
    const matched = allAccounts.filter((a) => a.brand.trim() === globalBrand);
    return matched.length > 0 ? matched : allAccounts;
  }, [allAccounts, globalBrand]);
  const bindings = snapshot?.platformBindings ?? {};
  const snapshots = snapshot?.accountSnapshots ?? [];
  const creds = snapshot?.credentialsStatus;
  const gatewayConfigured = Boolean(creds?.monid.configured || creds?.tikhub.configured);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<AccountConnectMode>('create');
  const [modalBrand, setModalBrand] = useState<string | null>(null);
  const [modalTarget, setModalTarget] = useState<AccountDto | null>(null);

  const [showCsvImport, setShowCsvImport] = useState(false);
  const [showSidecarGuide, setShowSidecarGuide] = useState(false);
  const [showManualEntry, setShowManualEntry] = useState(false);
  const [sidecarFeedback, setSidecarFeedback] = useState<SidecarFeedback | null>(null);
  const [manualEditTarget, setManualEditTarget] =
    useState<ManualSnapshotEditTarget | null>(null);
  const pendingController = usePendingReviewController(
    snapshot?.revision ?? 0,
    refreshSnapshot,
  );

  useEffect(() => {
    if (accountsFocus === 'sidecar') {
      setShowSidecarGuide(true);
    }
  }, [accountsFocus]);

  const resolved = useMemo(() => {
    if (accounts.length === 0) {
      return { activeBrand: null as string | null, activeAccount: null as AccountDto | null };
    }
    if (selectedAccountId) {
      const exact = accounts.find((a) => a.id === selectedAccountId);
      if (exact) {
        return { activeBrand: exact.brand, activeAccount: exact };
      }
    }
    if (selectedBrand) {
      const brandAccs = accounts.filter((a) => a.brand === selectedBrand);
      if (brandAccs.length > 0) {
        const picked = brandAccs.find((a) => a.enabled) ?? brandAccs[0];
        return { activeBrand: picked.brand, activeAccount: picked };
      }
    }
    const fallback = accounts.find((a) => a.enabled) ?? accounts[0];
    return { activeBrand: fallback.brand, activeAccount: fallback };
  }, [accounts, selectedAccountId, selectedBrand]);

  const activeBrand = resolved.activeBrand;
  const activeAccount = resolved.activeAccount;

  useEffect(() => {
    setManualEditTarget(null);
    setShowManualEntry(false);
  }, [activeAccount?.id]);

  const activeAccountSnapshots = useMemo(
    () =>
      activeAccount
        ? snapshots.filter((s) => s.accountId === activeAccount.id)
        : [],
    [snapshots, activeAccount],
  );

  const activeAccountWorks = useMemo(
    () =>
      activeAccount ? snapshot?.followerWorks[activeAccount.id] ?? [] : [],
    [snapshot?.followerWorks, activeAccount],
  );

  const openCreateModal = (brand?: string | null) => {
    setModalMode('create');
    setModalBrand(brand ?? activeBrand ?? null);
    setModalTarget(null);
    setModalOpen(true);
  };

  const openConnectModal = (acc: AccountDto) => {
    setModalMode('connect');
    setModalBrand(acc.brand);
    setModalTarget(acc);
    setModalOpen(true);
  };

  const openEditModal = (acc: AccountDto) => {
    setModalMode('edit');
    setModalBrand(acc.brand);
    setModalTarget(acc);
    setModalOpen(true);
  };

  const handleSelectBrand = (brand: string) => {
    const brandAccs = accounts.filter((a) => a.brand === brand);
    const nextAcc = brandAccs.find((a) => a.enabled) ?? brandAccs[0] ?? null;
    navigateTo({
      tab: 'accounts',
      selectedBrand: brand,
      selectedAccountId: nextAcc?.id ?? null,
    });
  };

  const handleSelectAccount = (acc: AccountDto) => {
    navigateTo({
      tab: 'accounts',
      selectedBrand: acc.brand,
      selectedAccountId: acc.id,
    });
  };

  const handleBrandRenamed = async (oldBrand: string, newBrand: string) => {
    await refreshSnapshot();
    if (globalBrand === oldBrand) {
      setGlobalBrand(newBrand);
    }
    if (selectedBrand === oldBrand || activeBrand === oldBrand) {
      navigateTo({
        tab: 'accounts',
        selectedBrand: newBrand,
        selectedAccountId: activeAccount?.id ?? null,
      });
    }
  };

  const handleReloginExpiredAccount = async (acc: AccountDto, slug: string) => {
    const plat = normalizePlatformName(acc.platform);
    try {
      const res = await sidecarLogin({
        brand: acc.brand,
        targetBrand: acc.brand,
        only: [slug],
      });
      if (res.ok) {
        showToast({
          kind: 'success',
          message: res.message || `已打开「${acc.brand}」${plat} 登录页`,
        });
      } else {
        showToast({
          kind: 'error',
          message: res.message || `打开「${acc.brand}」${plat} 登录页失败`,
        });
      }
    } catch (err) {
      showToast({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRefreshStaleAccount = async (acc: AccountDto) => {
    const plat = normalizePlatformName(acc.platform);
    const canApiRefresh =
      gatewayConfigured && Boolean(bindings[acc.id]) && API_SUPPORTED_PLATFORMS.has(plat);
    try {
      if (canApiRefresh) {
        await refreshAccountData(acc.id, 'smart');
        await refreshSnapshot();
        showToast({
          kind: 'success',
          message: `已刷新「${acc.brand} · ${plat}」最新数据`,
        });
      } else {
        const slug = platformToSidecarSlug(acc.platform);
        if (!slug) {
          showToast({ kind: 'error', message: `浏览器助手暂不支持刷新 ${plat}` });
          return;
        }
        const res = await sidecarCollect({
          brand: acc.brand,
          targetBrand: acc.brand,
          only: [slug],
        });
        if (res.ok && res.updatedDays + res.pendingDays + res.keptDays > 0) {
          recordDoctorPlatformStates(acc.brand, [{
            platform: plat, slug, loggedIn: true, detail: '已通过同步验证',
          }]);
        }
        await refreshSnapshot();
        showToast({
          kind: res.ok ? 'success' : 'error',
          message: res.summary || `「${acc.brand}」免密采集已完成`,
        });
      }
    } catch (err) {
      showToast({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <section
      className="wb-studio-page wb-split-studio"
      style={{ '--wb-left-pane-width': `${treePane.width}px` } as CSSProperties}
      aria-labelledby="accounts-page-title"
      data-testid="accounts-page"
    >
      <h1 id="accounts-page-title" className="visually-hidden">
        账号与绑定管理
      </h1>

      <BrandAccountTree
        accounts={accounts}
        snapshots={snapshots}
        bindings={bindings}
        selectedBrand={activeBrand}
        selectedAccountId={activeAccount?.id ?? null}
        showSidecarGuide={showSidecarGuide}
        onSelectBrand={handleSelectBrand}
        onSelectAccount={handleSelectAccount}
        onConnectAccount={openConnectModal}
        onOpenSidecarForAccount={(acc) => {
          handleSelectAccount(acc);
          setSidecarFeedback(null);
          setShowSidecarGuide(true);
        }}
        onReloginExpiredAccount={(acc, slug) => void handleReloginExpiredAccount(acc, slug)}
        onRefreshStaleAccount={(acc) => void handleRefreshStaleAccount(acc)}
        onBrandRenamed={handleBrandRenamed}
        onOpenCreate={openCreateModal}
        onToggleSidecar={() => {
          setSidecarFeedback(null);
          setShowSidecarGuide((prev) => !prev);
        }}
        onOpenCsvImport={() => setShowCsvImport((prev) => !prev)}
        resizer={
          <SplitPaneResizer
            width={treePane.width}
            minWidth={treePane.minWidth}
            maxWidth={treePane.maxWidth}
            defaultWidth={treePane.defaultWidth}
            ariaLabel="拖动调整品牌账号树宽度"
            onChange={treePane.updateWidth}
            onReset={treePane.resetWidth}
          />
        }
      />

      <div className="wb-studio-detail-pane sketch-scrollable">
        <div className="wb-studio-detail-inner">
          {!gatewayConfigured ? <KeySetupPrompt kind="gateway" variant="banner" /> : null}

          {(() => {
            const pendingSectionNode =
              accounts.length > 0 ? (
                <PendingReviewSection
                  key="accounts-pending-review"
                  accounts={accounts}
                  revision={snapshot?.revision ?? 0}
                  highlightPending={accountsFocus === 'pending'}
                  onChanged={refreshSnapshot}
                  controller={pendingController}
                />
              ) : null;

            const detailBodyNode = (
              <div
                key="accounts-detail-body"
                style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
              >
                {accounts.length === 0 ? (
                  <>
                    {showSidecarGuide ? (
                      <SidecarGuideCard
                        accounts={accounts}
                        initialFeedback={sidecarFeedback}
                        onStateChanged={refreshSnapshot}
                        onDismiss={() => {
                          setSidecarFeedback(null);
                          setShowSidecarGuide(false);
                        }}
                      />
                    ) : null}
                    <SketchCard variant="raised" data-testid="accounts-empty-slot">
                      <LineArtEmptyState
                        art="works"
                        title="暂无账号，从添加第一个账号开始"
                        subtitle="支持 B站、小红书、抖音、视频号、YouTube、X、Instagram、TikTok，可反查绑定主页或使用本地录入。"
                        action={{
                          label: '添加第一个账号',
                          onClick: () => openCreateModal(null),
                          prominent: true,
                        }}
                      />
                    </SketchCard>
                  </>
                ) : activeAccount ? (
                  <>
                    <AccountDetailHeader
                      account={activeAccount}
                      binding={bindings[activeAccount.id]}
                      gatewayConfigured={gatewayConfigured}
                      worksFetchedToday={
                        snapshot?.worksFetchedDays?.[activeAccount.id] === getLocalTodayDay()
                      }
                      showManualEntry={
                        showManualEntry || manualEditTarget !== null || !bindings[activeAccount.id]
                      }
                      onToggleManualEntry={() => {
                        if (manualEditTarget) {
                          setManualEditTarget(null);
                          setShowManualEntry(false);
                        } else {
                          setShowManualEntry((prev) => !prev);
                        }
                      }}
                      onEdit={() => openEditModal(activeAccount)}
                      onConnect={() => openConnectModal(activeAccount)}
                      onOpenSidecar={() => {
                        setSidecarFeedback(null);
                        setShowSidecarGuide(true);
                      }}
                      onUpdated={refreshSnapshot}
                      onDeleted={async () => {
                        await refreshSnapshot();
                        navigateTo({
                          tab: 'accounts',
                          selectedAccountId: null,
                        });
                      }}
                    />

                    {showSidecarGuide ? (
                      <SidecarGuideCard
                        brand={activeAccount.brand}
                        platform={activeAccount.platform}
                        accounts={accounts}
                        initialFeedback={sidecarFeedback}
                        onStateChanged={refreshSnapshot}
                        onDismiss={() => {
                          setSidecarFeedback(null);
                          setShowSidecarGuide(false);
                        }}
                      />
                    ) : null}

                    {showManualEntry || manualEditTarget !== null || !bindings[activeAccount.id] ? (
                      <ManualSnapshotForm
                        accountId={activeAccount.id}
                        activeSnapshots={activeAccountSnapshots.filter(
                          (s) => s.status === 'active',
                        )}
                        editTarget={manualEditTarget}
                        onCancelEdit={() => {
                          setManualEditTarget(null);
                          setShowManualEntry(false);
                        }}
                        onSaved={refreshSnapshot}
                      />
                    ) : null}

                    <AccountFollowerChart
                      platform={activeAccount.platform}
                      snapshots={activeAccountSnapshots}
                    />

                    <AccountWorksCard
                      account={activeAccount}
                      works={activeAccountWorks}
                      binding={bindings[activeAccount.id]}
                      onSelectWork={(workId) =>
                        navigateTo({
                          tab: 'review',
                          selectedAccountId: activeAccount.id,
                          selectedWorkId: workId,
                        })
                      }
                      onConnect={() => openConnectModal(activeAccount)}
                      onShowSidecarGuide={() => {
                        setSidecarFeedback(null);
                        setShowSidecarGuide(true);
                      }}
                    />

                    <CsvImportPanel
                      account={activeAccount}
                      savedMappings={snapshot?.accountCsvMappings ?? []}
                      open={showCsvImport}
                      onClose={() => setShowCsvImport(false)}
                      onImported={refreshSnapshot}
                    />

                    <SnapshotHistoryTable
                      accountId={activeAccount.id}
                      snapshots={activeAccountSnapshots}
                      onEditSnapshot={(snap) => setManualEditTarget({ snapshot: snap })}
                      onDeleted={refreshSnapshot}
                    />
                  </>
                ) : null}
              </div>
            );

            return pendingController.isQuietEmpty
              ? [detailBodyNode, pendingSectionNode]
              : [pendingSectionNode, detailBodyNode];
          })()}
        </div>
      </div>

      <AccountConnectModal
        open={modalOpen}
        mode={modalMode}
        preselectedBrand={modalBrand}
        targetAccount={modalTarget}
        onClose={() => setModalOpen(false)}
        onCompleted={(saved) => {
          navigateTo({
            tab: 'accounts',
            selectedBrand: saved.brand,
            selectedAccountId: saved.id,
          });
        }}
        onOpenSidecarGuide={(saved, loginFeedback) => {
          setSidecarFeedback(loginFeedback ?? null);
          setShowSidecarGuide(true);
          navigateTo({
            tab: 'accounts',
            selectedBrand: saved.brand,
            selectedAccountId: saved.id,
          });
        }}
      />
    </section>
  );
}

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  bindAccount,
  createAccount,
  refreshAccountData,
  resolveGatewayAccount,
  unbindAccount,
  updateAccount,
  type AccountDto,
  type GatewayCandidate,
} from '../../api';
import { platformToSidecarSlug, sidecarLogin } from '../../api/sidecar';
import { useModalDialog } from '../../hooks/useDesktopWindowPolish';
import { useNavigation } from '../../state/navigation';
import { useWorkspace } from '../../state/workspace';
import {
  ALL_SUPPORTED_PLATFORMS,
  API_SUPPORTED_PLATFORMS,
  CachedMediaImage,
  KeySetupPrompt,
  PlatformLogo,
  SketchButton,
  TabularNumber,
  normalizePlatformName,
} from '../sketchbook';
import type { SidecarFeedback } from './SidecarGuideCard';

export type AccountConnectMode = 'create' | 'connect' | 'edit';

export interface AccountConnectModalProps {
  open: boolean;
  mode: AccountConnectMode;
  preselectedBrand?: string | null;
  targetAccount?: AccountDto | null;
  onClose: () => void;
  onCompleted?: (account: AccountDto) => void;
  onOpenSidecarGuide?: (account: AccountDto, loginFeedback?: SidecarFeedback) => void;
}

function normalizeSocialUrl(platform: string, rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  // Preserve explicit non-HTTP(S) schemes (e.g. javascript:, data:, file:) so validation rejects them.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  const handle = trimmed.replace(/^@+/, '');
  if (!handle) return '';
  if (platform === 'X') {
    return `https://x.com/${handle}`;
  }
  if (platform === 'Instagram') {
    return `https://www.instagram.com/${handle}/`;
  }
  return trimmed;
}

function validateAccountUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    return '主页链接仅支持 http:// 或 https:// 协议（已拒绝不安全或无效协议）。';
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname
    ) {
      return '主页链接必须包含有效的 http:// 或 https:// 主机名。';
    }
    return null;
  } catch {
    return '主页链接格式无效，请输入有效的 http:// 或 https:// 地址。';
  }
}

export function AccountConnectModal({
  open,
  mode,
  preselectedBrand,
  targetAccount,
  onClose,
  onCompleted,
  onOpenSidecarGuide,
}: AccountConnectModalProps) {
  const { snapshot, refreshSnapshot } = useWorkspace();
  const { openSetupWizard } = useNavigation();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const wasOpenRef = useRef(false);
  const openRef = useRef(open);
  const requestSeqRef = useRef(0);
  const autoFilledNameRef = useRef<string | null>(null);
  openRef.current = open;

  const titleId = useId();
  const brandInputId = useId();
  const lookupInputId = useId();
  const candidateSwitcherId = useId();
  const displayNameInputId = useId();
  const urlInputId = useId();
  const notesInputId = useId();
  const enabledCheckboxId = useId();

  const accounts = snapshot?.accounts ?? [];
  const bindings = snapshot?.platformBindings ?? {};
  const creds = snapshot?.credentialsStatus;
  const gatewayConfigured = Boolean(creds?.monid.configured || creds?.tikhub.configured);

  const existingBrands = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const acc of accounts) {
      const b = acc.brand.trim();
      if (b && !seen.has(b)) {
        seen.add(b);
        list.push(b);
      }
    }
    return list;
  }, [accounts]);

  const [brandMode, setBrandMode] = useState<'existing' | 'new'>('new');
  const [selectedExistingBrand, setSelectedExistingBrand] = useState('');
  const [newBrandName, setNewBrandName] = useState('');
  const [selectedPlatform, setSelectedPlatform] = useState<string>('B站');
  const [displayName, setDisplayName] = useState('');
  const displayNameRef = useRef(displayName);
  displayNameRef.current = displayName;
  const [url, setUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [enabled, setEnabled] = useState(true);

  const [lookupQuery, setLookupQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<GatewayCandidate[]>([]);
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState(0);
  const [failedCandidateAvatars, setFailedCandidateAvatars] = useState<Set<string>>(
    () => new Set(),
  );

  const [showRebindInEdit, setShowRebindInEdit] = useState(false);
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const effectiveBrand =
    mode === 'create'
      ? brandMode === 'existing'
        ? selectedExistingBrand
        : newBrandName.trim()
      : newBrandName.trim();

  const takenPlatformsForBrand = useMemo(() => {
    if (mode !== 'create' || !effectiveBrand) return new Set<string>();
    return new Set(
      accounts
        .filter((a) => a.brand.trim() === effectiveBrand)
        .map((a) => normalizePlatformName(a.platform)),
    );
  }, [accounts, effectiveBrand, mode]);

  const resetSearchAndDrafts = () => {
    requestSeqRef.current += 1;
    autoFilledNameRef.current = null;
    setLookupQuery('');
    setSearching(false);
    setLookupError(null);
    setCandidates([]);
    setSelectedCandidateIndex(0);
    setFailedCandidateAvatars(new Set());
    setSubmitError(null);
    setConfirmUnbind(false);
  };

  // Strict open/close edge initialization (layout effect settles brandMode before showModal)
  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;

    if (!wasOpen && open) {
      resetSearchAndDrafts();
      setShowRebindInEdit(false);

      if (mode === 'create') {
        const defaultBrand =
          preselectedBrand && existingBrands.includes(preselectedBrand)
            ? preselectedBrand
            : existingBrands[0] ?? '';
        if (defaultBrand) {
          setBrandMode('existing');
          setSelectedExistingBrand(defaultBrand);
          setNewBrandName('');
        } else {
          setBrandMode('new');
          setSelectedExistingBrand('');
          setNewBrandName('');
        }
        const taken = new Set(
          accounts
            .filter((a) => a.brand.trim() === defaultBrand)
            .map((a) => normalizePlatformName(a.platform)),
        );
        const firstAvailable =
          ALL_SUPPORTED_PLATFORMS.find((p) => !taken.has(p)) ?? 'B站';
        setSelectedPlatform(firstAvailable);
        setDisplayName('');
        setUrl('');
        setNotes('');
        setEnabled(true);
      } else if (targetAccount) {
        setBrandMode('new');
        setSelectedExistingBrand(targetAccount.brand);
        setNewBrandName(targetAccount.brand);
        setSelectedPlatform(normalizePlatformName(targetAccount.platform));
        setDisplayName(targetAccount.displayName);
        setUrl(targetAccount.url);
        setNotes(targetAccount.notes);
        setEnabled(targetAccount.enabled);
        setLookupQuery(targetAccount.url || targetAccount.displayName);
      }
    } else if (wasOpen && !open) {
      resetSearchAndDrafts();
      setDisplayName('');
      setUrl('');
      setNotes('');
    }
  }, [open, mode, preselectedBrand, targetAccount, existingBrands, accounts]);

  // Auto-switch away from taken platform in create mode
  useEffect(() => {
    if (!open || mode !== 'create') return;
    if (takenPlatformsForBrand.has(selectedPlatform)) {
      requestSeqRef.current += 1;
      setSearching(false);
      setCandidates([]);
      setSelectedCandidateIndex(0);
      setLookupError(null);
      if (
        autoFilledNameRef.current !== null &&
        displayNameRef.current.trim() === autoFilledNameRef.current.trim()
      ) {
        setDisplayName('');
        autoFilledNameRef.current = null;
      }
      const nextAvail = ALL_SUPPORTED_PLATFORMS.find(
        (p) => !takenPlatformsForBrand.has(p),
      );
      if (nextAvail && nextAvail !== selectedPlatform) {
        setSelectedPlatform(nextAvail);
      }
    }
  }, [open, mode, takenPlatformsForBrand, selectedPlatform]);

  useModalDialog(dialogRef, open);

  const handleClose = () => {
    if (submitting) return;
    resetSearchAndDrafts();
    onClose();
  };

  const handleSelectPlatform = (plat: string) => {
    if (mode !== 'create') return;
    if (takenPlatformsForBrand.has(plat)) return;
    if (plat !== selectedPlatform) {
      requestSeqRef.current += 1;
      setSearching(false);
      setCandidates([]);
      setSelectedCandidateIndex(0);
      setLookupError(null);
      if (
        autoFilledNameRef.current !== null &&
        displayName.trim() === autoFilledNameRef.current.trim()
      ) {
        setDisplayName('');
        autoFilledNameRef.current = null;
      }
      setSelectedPlatform(plat);
    }
  };

  const isApiPlatform = API_SUPPORTED_PLATFORMS.has(selectedPlatform);
  const selectedCandidate = candidates[selectedCandidateIndex] ?? null;
  const currentBinding = targetAccount ? bindings[targetAccount.id] : undefined;
  const allPlatformsTaken =
    mode === 'create' &&
    Boolean(effectiveBrand) &&
    takenPlatformsForBrand.size >= ALL_SUPPORTED_PLATFORMS.length;

  const handleLookup = async () => {
    const query = lookupQuery.trim();
    if (!query || !isApiPlatform || !gatewayConfigured) return;

    const seq = ++requestSeqRef.current;
    setSearching(true);
    setLookupError(null);
    try {
      const found = await resolveGatewayAccount(selectedPlatform, query);
      if (seq !== requestSeqRef.current || !openRef.current) {
        return;
      }
      const list = found.slice(0, 8);
      setCandidates(list);
      setSelectedCandidateIndex(0);
      if (list.length === 0) {
        setLookupError('未找到匹配的账号，请尝试更换主页链接、UID 或完整昵称。');
      } else {
        const currentName = displayNameRef.current.trim();
        const prevAuto = autoFilledNameRef.current?.trim() ?? null;
        if (!currentName || (prevAuto !== null && currentName === prevAuto)) {
          setDisplayName(list[0].name);
          autoFilledNameRef.current = list[0].name;
        }
      }
    } catch (err) {
      if (seq !== requestSeqRef.current || !openRef.current) {
        return;
      }
      setCandidates([]);
      setLookupError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeqRef.current && openRef.current) {
        setSearching(false);
      }
    }
  };

  const handleUnbind = async () => {
    if (!targetAccount || submittingRef.current || submitting) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await unbindAccount(targetAccount.id);
      await refreshSnapshot();
      setConfirmUnbind(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const saveAccountInternal = async (forceLocalOnly = false): Promise<AccountDto | null> => {
    const brand = effectiveBrand;
    if (!brand) {
      setSubmitError('请填写或选择品牌名称。');
      return null;
    }

    const candidateToUse = forceLocalOnly ? null : selectedCandidate;
    const resolvedName =
      displayName.trim() ||
      candidateToUse?.name?.trim() ||
      (selectedPlatform === '视频号' ? `${brand}视频号` : `${brand} ${selectedPlatform}`);

    const rawUrl =
      url.trim() ||
      candidateToUse?.profileUrl ||
      (!isApiPlatform ? lookupQuery.trim() : '');
    const resolvedUrl = normalizeSocialUrl(selectedPlatform, rawUrl);
    const urlError = validateAccountUrl(resolvedUrl);
    if (urlError) {
      setSubmitError(urlError);
      return null;
    }

    if (mode === 'create') {
      const created = await createAccount({
        brand,
        platform: selectedPlatform,
        displayName: resolvedName,
        url: resolvedUrl,
        notes: notes.trim(),
        followerBindingId: candidateToUse ? candidateToUse.id : null,
      });
      return created;
    }

    if (!targetAccount) return null;

    if (mode === 'connect') {
      if (candidateToUse && isApiPlatform) {
        const bindUrl = candidateToUse.profileUrl ?? resolvedUrl;
        const bindUrlErr = validateAccountUrl(bindUrl);
        if (bindUrlErr) {
          setSubmitError(bindUrlErr);
          return null;
        }
        return await bindAccount({
          id: targetAccount.id,
          platform: targetAccount.platform,
          remoteId: candidateToUse.id,
          displayName: candidateToUse.name || resolvedName,
          url: bindUrl,
        });
      }
      return await updateAccount({
        id: targetAccount.id,
        displayName: resolvedName,
        url: resolvedUrl,
      });
    }

    // edit mode
    let updated = await updateAccount({
      id: targetAccount.id,
      brand,
      displayName: resolvedName,
      url: resolvedUrl,
      notes: notes.trim(),
      enabled,
    });
    if (candidateToUse && isApiPlatform) {
      const bindUrl = candidateToUse.profileUrl ?? resolvedUrl;
      const bindUrlErr = validateAccountUrl(bindUrl);
      if (bindUrlErr) {
        setSubmitError(bindUrlErr);
        return null;
      }
      updated = await bindAccount({
        id: targetAccount.id,
        platform: targetAccount.platform,
        remoteId: candidateToUse.id,
        displayName: candidateToUse.name || resolvedName,
        url: bindUrl,
      });
    }
    return updated;
  };

  const handleConfirm = async () => {
    if (submittingRef.current || submitting || allPlatformsTaken) return;
    submittingRef.current = true;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const saved = await saveAccountInternal(false);
      if (!saved) {
        return;
      }
      await refreshSnapshot();
      const shouldRefresh =
        Boolean(selectedCandidate) && isApiPlatform && gatewayConfigured;
      resetSearchAndDrafts();
      onCompleted?.(saved);
      onClose();
      if (shouldRefresh) {
        void refreshAccountData(saved.id)
          .then(() => refreshSnapshot())
          .catch(() => {
            // Non-blocking post-connect refresh
          });
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSidecarQuickEntry = async () => {
    if (submittingRef.current || submitting || allPlatformsTaken) return;
    submittingRef.current = true;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const saved = await saveAccountInternal(true);
      if (!saved) {
        return;
      }
      let loginFeedback: SidecarFeedback | undefined;
      try {
        const slug = platformToSidecarSlug(saved.platform);
        const res = await sidecarLogin({
          brand: saved.brand,
          targetBrand: saved.brand,
          ...(slug ? { only: [slug] } : {}),
        });
        loginFeedback = {
          kind: res.ok ? 'info' : 'error',
          text: res.message,
        };
      } catch (loginErr) {
        const msg = loginErr instanceof Error ? loginErr.message : String(loginErr);
        loginFeedback = {
          kind: 'error',
          text: `已保存账号「${saved.displayName}」，自动打开浏览器助手失败：${msg}`,
        };
      }
      await refreshSnapshot();
      resetSearchAndDrafts();
      onCompleted?.(saved);
      onOpenSidecarGuide?.(saved, loginFeedback);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const modalTitle =
    mode === 'create'
      ? '添加新平台账号'
      : mode === 'connect'
        ? `连接 ${targetAccount?.displayName ?? ''}`
        : `编辑 ${targetAccount?.displayName ?? ''}`;

  return (
    <dialog
      ref={dialogRef}
      className="sketch-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="account-connect-modal"
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = '';
        }
        if (open) {
          handleClose();
        }
      }}
    >
      <div className="sketch-dialog-header">
        <div>
          <h1 id={titleId} className="sketch-dialog-title">
            {modalTitle}
          </h1>
          <p className="sketch-dialog-subtitle">
            支持 8 平台主页反查绑定，视频号及 X / Instagram 支持浏览器助手扫码与本地录入。
          </p>
        </div>
        <SketchButton
          variant="quiet"
          size="sm"
          onClick={handleClose}
          disabled={submitting}
          aria-label="关闭绑定弹窗"
        >
          关闭
        </SketchButton>
      </div>

      <div className="sketch-dialog-body sketch-scrollable">
        {/* Brand selection */}
        {mode === 'create' ? (
          <div className="sketch-field">
            <span className="sketch-field-label">所属品牌 / 主体</span>
            {existingBrands.length > 0 ? (
              <div className="sketch-chip-row" style={{ marginBottom: '4px' }}>
                <button
                  type="button"
                  className="sketch-chip"
                  aria-pressed={brandMode === 'existing'}
                  onClick={() => {
                    setBrandMode('existing');
                    if (!selectedExistingBrand && existingBrands[0]) {
                      setSelectedExistingBrand(existingBrands[0]);
                    }
                  }}
                >
                  加入已有品牌
                </button>
                <button
                  type="button"
                  className="sketch-chip"
                  aria-pressed={brandMode === 'new'}
                  onClick={() => setBrandMode('new')}
                >
                  新建品牌
                </button>
              </div>
            ) : null}

            {brandMode === 'existing' && existingBrands.length > 0 ? (
              <select
                id={brandInputId}
                className="sketch-select"
                aria-label="选择已有品牌"
                value={selectedExistingBrand}
                onChange={(e) => setSelectedExistingBrand(e.target.value)}
                data-testid="connect-brand-select"
              >
                {existingBrands.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={brandInputId}
                type="text"
                className="sketch-input"
                value={newBrandName}
                onChange={(e) => setNewBrandName(e.target.value)}
                placeholder="例如：积微主号"
                aria-label="新品牌名称"
                data-testid="connect-brand-input"
              />
            )}
          </div>
        ) : (
          <div className="sketch-field">
            <label htmlFor={brandInputId} className="sketch-field-label">
              品牌名称
            </label>
            <input
              id={brandInputId}
              type="text"
              className="sketch-input"
              value={newBrandName}
              onChange={(e) => setNewBrandName(e.target.value)}
              disabled={mode === 'connect'}
            />
          </div>
        )}

        {/* 8-Platform 4x2 Tile Grid */}
        <div className="sketch-field">
          <span className="sketch-field-label">选择平台</span>
          <div className="sketch-platform-tile-grid" role="group" aria-label="支持平台">
            {ALL_SUPPORTED_PLATFORMS.map((plat) => {
              const isTaken = mode === 'create' && takenPlatformsForBrand.has(plat);
              const isLocked = mode !== 'create' && plat !== selectedPlatform;
              return (
                <button
                  key={plat}
                  type="button"
                  className="sketch-platform-tile"
                  aria-pressed={selectedPlatform === plat}
                  disabled={isTaken || isLocked}
                  onClick={() => handleSelectPlatform(plat)}
                  data-testid={`platform-tile-${plat}`}
                >
                  <PlatformLogo platform={plat} size={22} />
                  <span>{plat}</span>
                  {isTaken ? (
                    <span style={{ fontSize: '10px', color: 'var(--sketch-ink-muted)' }}>
                      已添加
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {allPlatformsTaken ? (
            <div className="sketch-feedback sketch-feedback--error" role="alert">
              当前品牌下 8 个平台均已添加，请切换为「新建品牌」或选择其他品牌。
            </div>
          ) : null}
        </div>

        {/* Lookup / Rebind Section */}
        {mode !== 'edit' || showRebindInEdit ? (
          isApiPlatform ? (
            <div
              className="sketch-card sketch-card--subtle"
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <div className="sketch-field">
                <label htmlFor={lookupInputId} className="sketch-field-label">
                  查找 {selectedPlatform} 主页（链接 / 句柄 / 昵称 / UID）
                </label>
                {!gatewayConfigured ? (
                  <KeySetupPrompt
                    kind="gateway"
                    variant="inline"
                    description="配置 Monid 或 TikHub 密钥后可一键反查并同步数据："
                    onConfigure={() => {
                      handleClose();
                      openSetupWizard(1);
                    }}
                    testId="modal-goto-configure-key"
                  />
                ) : null}
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    id={lookupInputId}
                    type="text"
                    className="sketch-input"
                    value={lookupQuery}
                    onChange={(e) => setLookupQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleLookup();
                      }
                    }}
                    placeholder={
                      selectedPlatform === '视频号'
                        ? '粘贴 weixin.qq.com/sph/... 链接或输入视频号名称'
                        : '粘贴主页链接、@handle、UID 或昵称'
                    }
                    data-testid="connect-lookup-input"
                  />
                  <SketchButton
                    variant="primaryInk"
                    size="sm"
                    onClick={() => void handleLookup()}
                    disabled={!lookupQuery.trim() || !gatewayConfigured}
                    aria-busy={searching}
                    data-testid="connect-lookup-btn"
                  >
                    {searching
                      ? '查找中…'
                      : selectedPlatform === '视频号'
                        ? '识别账号'
                        : '查找'}
                  </SketchButton>
                </div>
              </div>

              {lookupError ? (
                <div className="sketch-feedback sketch-feedback--error" role="alert">
                  {lookupError}
                </div>
              ) : null}

              {candidates.length > 1 ? (
                <div className="sketch-field">
                  <label className="sketch-field-label" htmlFor={candidateSwitcherId}>
                    匹配到 {candidates.length} 个候选账号，请选择：
                  </label>
                  <select
                    id={candidateSwitcherId}
                    className="sketch-select"
                    value={selectedCandidateIndex}
                    data-testid="candidate-switcher"
                    onChange={(e) => {
                      const idx = Number(e.target.value);
                      setSelectedCandidateIndex(idx);
                      const picked = candidates[idx];
                      if (picked) {
                        const currentName = displayName.trim();
                        const prevAuto = autoFilledNameRef.current?.trim() ?? null;
                        if (!currentName || (prevAuto !== null && currentName === prevAuto)) {
                          setDisplayName(picked.name);
                          autoFilledNameRef.current = picked.name;
                        }
                      }
                    }}
                  >
                    {candidates.map((c, idx) => (
                      <option key={c.id} value={idx}>
                        {c.handle && c.handle !== c.id
                          ? `${c.name} (@${c.handle}) · ID: ${c.id}`
                          : `${c.name} · ID: ${c.id}`}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {selectedCandidate ? (
                <div
                  className="sketch-candidate-card"
                  data-testid="connect-candidate-preview"
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                    {selectedCandidate.avatarUrl &&
                    !failedCandidateAvatars.has(selectedCandidate.id) ? (
                      <div className="sketch-avatar-badge">
                        <CachedMediaImage
                          src={selectedCandidate.avatarUrl}
                          folder="avatars"
                          cacheKey={`cand_${selectedCandidate.id}`}
                          alt={selectedCandidate.name}
                          onError={() =>
                            setFailedCandidateAvatars((prev) =>
                              new Set(prev).add(selectedCandidate.id),
                            )
                          }
                        />
                      </div>
                    ) : (
                      <PlatformLogo platform={selectedPlatform} size={32} />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: '13px' }}>
                        {selectedCandidate.name}
                      </div>
                      <div
                        style={{
                          fontSize: '12px',
                          color: 'var(--sketch-ink-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {selectedCandidate.handle && selectedCandidate.handle !== selectedCandidate.id
                          ? `${selectedCandidate.handle} · ID: ${selectedCandidate.id}`
                          : `ID: ${selectedCandidate.id}`}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                        {selectedCandidate.followers !== null ? (
                          <>
                            粉丝{' '}
                            <TabularNumber
                              value={selectedCandidate.followers}
                              format="integer"
                            />
                          </>
                        ) : selectedPlatform === '视频号' ? (
                          '微信公开主页隐藏粉丝数（确认后自动拉取作品）'
                        ) : (
                          '粉丝数将在确认后自动同步'
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {selectedPlatform === '视频号' ? (
                <div
                  className="sketch-banner sketch-banner--info"
                  data-testid="wechat-sidecar-quick-entry"
                >
                  <div className="sketch-banner-body">
                    <p className="sketch-banner-title">微信视频号助手扫码采粉（零 API 额度）</p>
                    <p className="sketch-banner-desc">
                      微信视频号公开主页隐藏粉丝数，可通过浏览器助手（Sidecar）扫码登录视频号助手采集精确粉丝与 30 天曲线（不消耗 API 额度）。
                    </p>
                  </div>
                  <div className="sketch-banner-actions">
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => void handleSidecarQuickEntry()}
                      disabled={submitting || allPlatformsTaken}
                      data-testid="open-wechat-sidecar-btn"
                    >
                      打开视频号助手扫码…
                    </SketchButton>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            /* X / Instagram: No gateway lookup, social handle + browser assistant guide */
            <div
              className="sketch-card sketch-card--subtle"
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
              data-testid="non-gateway-platform-note"
            >
              <div className="sketch-field">
                <label htmlFor={lookupInputId} className="sketch-field-label">
                  {selectedPlatform} 句柄（@handle）或主页链接
                </label>
                <input
                  id={lookupInputId}
                  type="text"
                  className="sketch-input"
                  value={lookupQuery}
                  onChange={(e) => {
                    setLookupQuery(e.target.value);
                    if (!url.trim() || url === normalizeSocialUrl(selectedPlatform, lookupQuery)) {
                      setUrl(normalizeSocialUrl(selectedPlatform, e.target.value));
                    }
                  }}
                  placeholder={
                    selectedPlatform === 'X'
                      ? '输入 @handle 或 https://x.com/...'
                      : '输入 @handle 或 https://www.instagram.com/...'
                  }
                  data-testid="connect-social-handle-input"
                />
              </div>
              <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
                此平台暂不支持数据网关自动拉取作品，可通过浏览器助手登录采集粉丝或手动录入快照。
              </p>
              <div>
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => void handleSidecarQuickEntry()}
                  disabled={submitting || allPlatformsTaken}
                  data-testid="open-social-sidecar-btn"
                >
                  保存并打开浏览器助手登录…
                </SketchButton>
              </div>
            </div>
          )
        ) : null}

        {/* Edit mode: expandable rebind & unbind */}
        {mode === 'edit' && targetAccount ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            {isApiPlatform ? (
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => setShowRebindInEdit((prev) => !prev)}
                data-testid="toggle-rebind-btn"
              >
                {showRebindInEdit ? '收起更换绑定主页' : '更换绑定主页…'}
              </SketchButton>
            ) : null}

            {currentBinding ? (
              confirmUnbind ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontSize: '12px', color: 'var(--sketch-warning-amber)' }}>
                    确认解除当前绑定（{currentBinding.id}）？
                  </span>
                  <SketchButton
                    variant="primaryInk"
                    size="sm"
                    onClick={() => void handleUnbind()}
                    disabled={submitting}
                    data-testid="confirm-unbind-btn"
                  >
                    确认解绑
                  </SketchButton>
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => setConfirmUnbind(false)}
                  >
                    取消
                  </SketchButton>
                </div>
              ) : (
                <SketchButton
                  variant="quiet"
                  size="sm"
                  onClick={() => setConfirmUnbind(true)}
                  data-testid="unbind-account-btn"
                >
                  解除绑定
                </SketchButton>
              )
            ) : null}
          </div>
        ) : null}

        {/* Common fields: Display Name, URL, Notes, Enabled */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
          <div className="sketch-field">
            <label htmlFor={displayNameInputId} className="sketch-field-label">
              账号显示名称
            </label>
            <input
              id={displayNameInputId}
              type="text"
              className="sketch-input"
              value={displayName}
              onChange={(e) => {
                autoFilledNameRef.current = null;
                setDisplayName(e.target.value);
              }}
              placeholder="默认使用平台昵称或品牌名"
              data-testid="connect-display-name-input"
            />
          </div>
          <div className="sketch-field">
            <label htmlFor={urlInputId} className="sketch-field-label">
              主页链接（可选）
            </label>
            <input
              id={urlInputId}
              type="text"
              className="sketch-input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://..."
              data-testid="connect-url-input"
            />
          </div>
        </div>

        <div className="sketch-field">
          <label htmlFor={notesInputId} className="sketch-field-label">
            备注（可选）
          </label>
          <input
            id={notesInputId}
            type="text"
            className="sketch-input"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="记录账号定位、负责人或注意事项"
          />
        </div>

        {mode === 'edit' ? (
          <label
            htmlFor={enabledCheckboxId}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px' }}
          >
            <input
              id={enabledCheckboxId}
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            <span>启用该账号（参与「今天」总览统计与一键刷新）</span>
          </label>
        ) : null}

        {submitError ? (
          <div className="sketch-feedback sketch-feedback--error" role="alert">
            {submitError}
          </div>
        ) : null}
      </div>

      <div className="sketch-dialog-footer">
        <SketchButton
          variant="quiet"
          onClick={handleClose}
          disabled={submitting}
        >
          取消
        </SketchButton>
        <SketchButton
          variant="primaryInk"
          onClick={() => void handleConfirm()}
          disabled={submitting || allPlatformsTaken}
          data-testid="connect-confirm-btn"
        >
          {submitting
            ? '保存中…'
            : mode === 'create'
              ? '确认创建'
              : mode === 'connect'
                ? '确认绑定'
                : '保存修改'}
        </SketchButton>
      </div>
    </dialog>
  );
}

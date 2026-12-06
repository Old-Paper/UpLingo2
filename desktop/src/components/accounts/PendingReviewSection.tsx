import { useCallback, useEffect, useRef, useState } from 'react';
import {
  approvePendingSnapshot,
  listPendingSnapshots,
  rejectPendingSnapshot,
  scanAgentInbox,
  type AccountDto,
  type AgentInboxScanReport,
  type PendingSnapshotDto,
} from '../../api';
import {
  PlatformLogo,
  SketchButton,
  SketchCard,
  TabularNumber,
} from '../sketchbook';

export interface PendingReviewController {
  items: PendingSnapshotDto[];
  busyIds: Set<string>;
  scanning: boolean;
  batchBusy: boolean;
  scanReport: AgentInboxScanReport | null;
  feedback: string | null;
  errorMsg: string | null;
  isQuietEmpty: boolean;
  nonConflictCount: number;
  handleScanInbox: () => Promise<void>;
  handleApprove: (id: string, force: boolean) => Promise<void>;
  handleReject: (id: string) => Promise<void>;
  handleBatchApproveNonConflict: () => Promise<void>;
  handleBatchRejectAll: () => Promise<void>;
}

export function usePendingReviewController(
  revision: number,
  onChanged: () => Promise<void>,
): PendingReviewController {
  const [items, setItems] = useState<PendingSnapshotDto[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const busyIdsRef = useRef<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const scanningRef = useRef(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchBusyRef = useRef(false);
  const [scanReport, setScanReport] = useState<AgentInboxScanReport | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadPending = useCallback(async () => {
    try {
      const list = await listPendingSnapshots();
      setItems(list);
    } catch {
      // Handled gracefully
    }
  }, []);

  useEffect(() => {
    if (revision < 0) return;
    void loadPending();
  }, [loadPending, revision]);

  useEffect(() => {
    if (revision < 0) return;
    const onInboxScanned = (event: Event) => {
      const report = (event as CustomEvent<AgentInboxScanReport>).detail;
      if (report) {
        setScanReport(report);
      }
      void loadPending();
    };
    window.addEventListener('inchwise:inbox-scanned', onInboxScanned);
    return () => {
      window.removeEventListener('inchwise:inbox-scanned', onInboxScanned);
    };
  }, [loadPending, revision]);

  const handleScanInbox = async () => {
    if (scanningRef.current || scanning) return;
    scanningRef.current = true;
    setScanning(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const report = await scanAgentInbox();
      setScanReport(report);
      await loadPending();
      if (report.importedCount > 0) {
        await onChanged();
      }
      setFeedback(
        `扫描完成：新增 ${report.importedCount} 条待审，跳过/拒收 ${report.rejectedFiles.length} 个文件。`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      scanningRef.current = false;
      setScanning(false);
    }
  };

  const handleApprove = async (id: string, force: boolean) => {
    if (busyIdsRef.current.has(id) || busyIds.has(id) || batchBusyRef.current || batchBusy) return;
    busyIdsRef.current.add(id);
    setBusyIds((prev) => new Set(prev).add(id));
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await approvePendingSnapshot(id, force);
      await loadPending();
      await onChanged();
      if (res.status === 'rejected') {
        setFeedback(
          res.previousValuesNote || '该日已有更新数据，已按冲突规则归档为未采用。',
        );
      } else {
        setFeedback(force ? '已强制采纳并覆盖同日旧快照。' : '已采纳并生效。');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      busyIdsRef.current.delete(id);
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleReject = async (id: string) => {
    if (busyIdsRef.current.has(id) || busyIds.has(id) || batchBusyRef.current || batchBusy) return;
    busyIdsRef.current.add(id);
    setBusyIds((prev) => new Set(prev).add(id));
    setErrorMsg(null);
    setFeedback(null);
    try {
      await rejectPendingSnapshot(id, '人工拒绝');
      await loadPending();
      await onChanged();
      setFeedback('已拒绝该待审快照。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      busyIdsRef.current.delete(id);
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleBatchApproveNonConflict = async () => {
    const nonConflict = items.filter((i) => i.newerActiveConflict === null);
    if (
      nonConflict.length === 0 ||
      batchBusyRef.current ||
      batchBusy ||
      busyIdsRef.current.size > 0 ||
      busyIds.size > 0
    ) {
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    setErrorMsg(null);
    try {
      for (const entry of nonConflict) {
        await approvePendingSnapshot(entry.snapshot.id, false);
      }
      await loadPending();
      await onChanged();
      setFeedback(`已批量采纳 ${nonConflict.length} 条无冲突待审快照。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      batchBusyRef.current = false;
      setBatchBusy(false);
    }
  };

  const handleBatchRejectAll = async () => {
    if (
      items.length === 0 ||
      batchBusyRef.current ||
      batchBusy ||
      busyIdsRef.current.size > 0 ||
      busyIds.size > 0
    ) {
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    setErrorMsg(null);
    try {
      for (const entry of items) {
        await rejectPendingSnapshot(entry.snapshot.id, '批量拒绝');
      }
      await loadPending();
      await onChanged();
      setFeedback(`已批量拒绝 ${items.length} 条待审快照。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      batchBusyRef.current = false;
      setBatchBusy(false);
    }
  };

  const nonConflictCount = items.filter((i) => i.newerActiveConflict === null).length;
  const isQuietEmpty =
    items.length === 0 &&
    !feedback &&
    !errorMsg &&
    !(scanReport && scanReport.rejectedFiles.length > 0);

  return {
    items,
    busyIds,
    scanning,
    batchBusy,
    scanReport,
    feedback,
    errorMsg,
    isQuietEmpty,
    nonConflictCount,
    handleScanInbox,
    handleApprove,
    handleReject,
    handleBatchApproveNonConflict,
    handleBatchRejectAll,
  };
}

export interface PendingReviewSectionProps {
  accounts: AccountDto[];
  revision: number;
  highlightPending?: boolean;
  onChanged: () => Promise<void>;
  controller?: PendingReviewController;
}

export function PendingReviewSection({
  accounts,
  revision,
  highlightPending = false,
  onChanged,
  controller,
}: PendingReviewSectionProps) {
  const internalController = usePendingReviewController(
    controller ? -1 : revision,
    onChanged,
  );
  const ctrl = controller ?? internalController;
  const {
    items,
    busyIds,
    scanning,
    batchBusy,
    scanReport,
    feedback,
    errorMsg,
    isQuietEmpty,
    nonConflictCount,
    handleScanInbox,
    handleApprove,
    handleReject,
    handleBatchApproveNonConflict,
    handleBatchRejectAll,
  } = ctrl;

  const accountMap = new Map<string, AccountDto>();
  for (const acc of accounts) {
    accountMap.set(acc.id, acc);
  }

  if (isQuietEmpty) {
    return null;
  }

  return (
    <SketchCard
      variant="raised"
      selected={highlightPending && items.length > 0}
      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
      data-testid="pending-review-section"
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <h2 style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>
            待确认数据
          </h2>
          <span
            className={`sketch-badge ${items.length > 0 ? 'sketch-badge--warn' : 'sketch-badge--muted'}`}
            data-testid="pending-count-badge"
          >
            待确认 {items.length} 条
          </span>
        </div>

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => void handleScanInbox()}
            disabled={scanning}
            data-testid="scan-agent-inbox-btn"
          >
            {scanning ? '扫描中…' : '扫描投递'}
          </SketchButton>
          {items.length > 0 ? (
            <>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => void handleBatchApproveNonConflict()}
                disabled={batchBusy || busyIds.size > 0 || nonConflictCount === 0}
                data-testid="batch-approve-btn"
              >
                全部采纳无冲突 ({nonConflictCount})
              </SketchButton>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => void handleBatchRejectAll()}
                disabled={batchBusy || busyIds.size > 0}
                data-testid="batch-reject-btn"
              >
                全部拒绝
              </SketchButton>
            </>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <div className="sketch-feedback sketch-feedback--ok" role="status">
          {feedback}
        </div>
      ) : null}
      {errorMsg ? (
        <div className="sketch-feedback sketch-feedback--error" role="alert">
          {errorMsg}
        </div>
      ) : null}

      {scanReport && scanReport.rejectedFiles.length > 0 ? (
        <div className="sketch-conflict-alert" data-testid="inbox-rejected-files">
          投递拒收文件：{scanReport.rejectedFiles.join('、')}
        </div>
      ) : null}

      {items.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {items.map((entry) => {
            const snap = entry.snapshot;
            const conflict = entry.newerActiveConflict;
            const acc = accountMap.get(snap.accountId);
            const isBusy = busyIds.has(snap.id) || batchBusy;

            return (
              <div
                key={snap.id}
                className="sketch-card sketch-card--subtle"
                style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}
                data-testid={`pending-item-${snap.id}`}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <PlatformLogo platform={acc?.platform ?? ''} size={18} />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '13px' }}>
                        {acc ? `${acc.brand} · ${acc.platform} · ${acc.displayName}` : snap.accountId}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                        日期 {snap.date} · 粉丝{' '}
                        <strong>
                          <TabularNumber value={snap.followers} format="integer" />
                        </strong>
                        {snap.views !== null ? ` · 播放 ${snap.views}` : ''}
                        {snap.likes !== null ? ` · 获赞 ${snap.likes}` : ''}
                        {snap.works !== null ? ` · 作品 ${snap.works}` : ''}
                        {' · '}提交方：{snap.submittedBy || snap.source}
                      </div>
                      {conflict && conflict.followers > 0 && Math.abs((snap.followers - conflict.followers) / conflict.followers) > 0.3 ? (
                        <div
                          style={{ fontSize: '11px', color: 'var(--status-warn, var(--sketch-warning-amber))', marginTop: '2px' }}
                          data-testid={`pending-slope-warning-${snap.id}`}
                        >
                          ⚠ 较当前生效值（{conflict.followers.toLocaleString('zh-CN')}）跳变{' '}
                          {snap.followers > conflict.followers ? '+' : ''}
                          {Math.round(((snap.followers - conflict.followers) / conflict.followers) * 100)}%，请核对单位
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {conflict ? (
                      <>
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() => void handleApprove(snap.id, true)}
                          disabled={isBusy}
                          data-testid={`force-approve-${snap.id}`}
                        >
                          强制采纳
                        </SketchButton>
                        <SketchButton
                          variant="quiet"
                          size="sm"
                          onClick={() => void handleApprove(snap.id, false)}
                          disabled={isBusy}
                          data-testid={`normal-approve-${snap.id}`}
                        >
                          按冲突归档
                        </SketchButton>
                      </>
                    ) : (
                      <SketchButton
                        variant="quiet"
                        size="sm"
                        onClick={() => void handleApprove(snap.id, false)}
                        disabled={isBusy}
                        data-testid={`approve-pending-${snap.id}`}
                      >
                        采纳
                      </SketchButton>
                    )}
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={() => void handleReject(snap.id)}
                      disabled={isBusy}
                      data-testid={`reject-pending-${snap.id}`}
                    >
                      拒绝
                    </SketchButton>
                  </div>
                </div>

                {conflict ? (
                  <div className="sketch-conflict-alert" data-testid={`conflict-alert-${snap.id}`}>
                    冲突警告：该日期已有更新的生效数据（粉丝{' '}
                    <TabularNumber value={conflict.followers} format="integer" />，来源{' '}
                    {conflict.source}，采集于 {conflict.capturedAt}）。直接采纳会被后端归档为未采用，如需覆盖请点击「强制采纳」。
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </SketchCard>
  );
}

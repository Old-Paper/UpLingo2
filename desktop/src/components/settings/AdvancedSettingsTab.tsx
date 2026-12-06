import { useEffect, useId, useRef, useState } from 'react';
import {
  createBackup,
  listBackups,
  openLocalDirectory,
  restoreBackup,
  type BackupInfo,
} from '../../api';
import { useModalDialog } from '../../hooks/useDesktopWindowPolish';
import { useWorkspace } from '../../state/workspace';
import { SketchButton, SketchCard } from '../sketchbook';

export function AdvancedSettingsTab() {
  const { snapshot, safeDataDir, refreshSnapshot } = useWorkspace();

  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupErr, setBackupErr] = useState<string | null>(null);
  const [busyBackup, setBusyBackup] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<BackupInfo | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const dialogTitleId = useId();

  useEffect(() => {
    if (snapshot?.startupStatus.ready) {
      void listBackups()
        .then(setBackups)
        .catch(() => {
          // Handled interactively
        });
    }
  }, [snapshot?.startupStatus.ready, snapshot?.revision]);

  useModalDialog(dialogRef, Boolean(pendingRestore));

  const handleCreateBackup = async () => {
    setBackupErr(null);
    setBackupMsg(null);
    setBusyBackup(true);
    try {
      const info = await createBackup();
      setBackupMsg(`已创建备份：${info.fileName}`);
      const next = await listBackups();
      setBackups(next);
    } catch (err) {
      setBackupErr(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBackup(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore || busyBackup) return;
    const targetName = pendingRestore.fileName;
    setBackupErr(null);
    setBackupMsg(null);
    setBusyBackup(true);
    try {
      const res = await restoreBackup(targetName);
      setPendingRestore(null);
      setBackupMsg(res.message);
      await refreshSnapshot();
    } catch (err) {
      setBackupErr(err instanceof Error ? err.message : String(err));
      setPendingRestore(null);
    } finally {
      setBusyBackup(false);
    }
  };

  const rootDir = safeDataDir?.rootDir ?? snapshot?.safeDataDir ?? '';

  return (
    <SketchCard
      variant="raised"
      style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
      data-testid="settings-advanced-card"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>数据目录与备份恢复</h2>
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
            目录：<span className="sketch-mono">{rootDir || '—'}</span>
            {safeDataDir?.isIsolatedRoot ? '（独立隔离工作区）' : ''}
          </p>
          <p style={{ margin: 0, fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
            Revision: r{snapshot?.revision ?? 0} · State ID:{' '}
            <span className="sketch-mono">{snapshot?.stateId ?? '—'}</span>
            {snapshot?.updatedAt ? ` · 更新于 ${snapshot.updatedAt}` : ''}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
            <span>
              Hash: <span className="sketch-mono">{snapshot?.stateHash ?? '—'}</span>
            </span>
            {snapshot?.stateHash ? (
              <SketchButton
                variant="inline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(snapshot.stateHash)
                    .then(() => {
                      setCopiedHash(true);
                      window.setTimeout(() => setCopiedHash(false), 2000);
                    })
                    .catch(() => {});
                }}
              >
                {copiedHash ? '已复制' : '复制 Hash'}
              </SketchButton>
            ) : null}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {rootDir ? (
            <SketchButton
              variant="quiet"
              size="sm"
              onClick={() =>
                void openLocalDirectory(rootDir).catch((err) =>
                  setBackupErr(err instanceof Error ? err.message : String(err)),
                )
              }
              data-testid="open-data-dir-btn"
            >
              打开数据目录
            </SketchButton>
          ) : null}
          <SketchButton
            variant="primaryInk"
            size="sm"
            onClick={() => void handleCreateBackup()}
            disabled={busyBackup || !snapshot?.startupStatus.ready}
            data-testid="create-backup-btn"
          >
            立即创建备份
          </SketchButton>
        </div>
      </div>

      {backupMsg ? (
        <div
          className="sketch-feedback sketch-feedback--ok"
          role="status"
          data-testid="backup-ok-feedback"
        >
          {backupMsg}
        </div>
      ) : null}
      {backupErr ? (
        <div
          className="sketch-feedback sketch-feedback--error"
          role="alert"
          data-testid="backup-error-feedback"
        >
          {backupErr}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {backups.length === 0 ? (
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
            暂无可用备份记录。
          </p>
        ) : (
          backups.map((b) => (
            <div
              key={b.fileName}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 10px',
                borderRadius: '6px',
                border: '1px solid var(--sketch-ink-faint)',
              }}
              data-testid={`backup-row-${b.fileName}`}
            >
              <span className="sketch-mono" style={{ fontSize: '12px' }}>
                {b.fileName} ({b.sizeBytes} B)
              </span>
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => setPendingRestore(b)}
                disabled={busyBackup}
                data-testid={`restore-backup-btn-${b.fileName}`}
              >
                恢复此备份
              </SketchButton>
            </div>
          ))
        )}
      </div>

      {/* Native <dialog> Secondary Confirmation for Backup Restore */}
      <dialog
        ref={dialogRef}
        className="sketch-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={dialogTitleId}
        data-testid="restore-confirm-dialog"
        onCancel={(e) => {
          e.preventDefault();
          if (!busyBackup) setPendingRestore(null);
        }}
        onClose={() => {
          if (dialogRef.current) dialogRef.current.returnValue = '';
          if (pendingRestore && !busyBackup) setPendingRestore(null);
        }}
      >
        <div className="sketch-dialog-header">
          <div>
            <h1 id={dialogTitleId} className="sketch-dialog-title">
              确认恢复工作区备份？
            </h1>
            <p className="sketch-dialog-subtitle">
              此操作将用所选备份覆盖当前 state.json 数据。
            </p>
          </div>
        </div>
        <div className="sketch-dialog-body">
          {pendingRestore ? (
            <p style={{ margin: 0, fontSize: '13px' }}>
              即将恢复备份文件{' '}
              <strong className="sketch-mono">{pendingRestore.fileName}</strong>（
              {pendingRestore.sizeBytes} 字节）。当前未备份的新增修改将被替换。
            </p>
          ) : null}
        </div>
        <div className="sketch-dialog-footer">
          <SketchButton
            variant="quiet"
            onClick={() => setPendingRestore(null)}
            disabled={busyBackup}
            autoFocus
            data-testid="restore-cancel-btn"
          >
            取消
          </SketchButton>
          <SketchButton
            variant="primaryInk"
            onClick={() => void handleConfirmRestore()}
            disabled={busyBackup}
            data-testid="restore-confirm-btn"
          >
            {busyBackup ? '恢复中…' : '确认恢复'}
          </SketchButton>
        </div>
      </dialog>
    </SketchCard>
  );
}

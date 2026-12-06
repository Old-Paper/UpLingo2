import { useEffect, useMemo, useState } from 'react';
import { deleteAccountSnapshot, type AccountSnapshotDto } from '../../api';
import { SketchButton, TabularNumber } from '../sketchbook';

const RECENT_SNAPSHOT_ROWS = 14;

export interface SnapshotHistoryTableProps {
  accountId: string;
  snapshots: AccountSnapshotDto[];
  onEditSnapshot: (snap: AccountSnapshotDto) => void;
  onDeleted: () => Promise<void>;
}

export function SnapshotHistoryTable({
  accountId,
  snapshots,
  onEditSnapshot,
  onDeleted,
}: SnapshotHistoryTableProps) {
  const [showAll, setShowAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setShowAll(false);
    setConfirmDeleteId(null);
    setErrorMsg(null);
  }, [accountId]);

  const sorted = useMemo(
    () =>
      snapshots
        .filter((s) => s.status === 'active')
        .sort((a, b) => {
          if (a.date !== b.date) return b.date.localeCompare(a.date);
          return b.capturedAt.localeCompare(a.capturedAt);
        }),
    [snapshots],
  );

  const visibleRows = showAll ? sorted : sorted.slice(0, RECENT_SNAPSHOT_ROWS);

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setErrorMsg(null);
    try {
      await deleteAccountSnapshot(id);
      setConfirmDeleteId(null);
      await onDeleted();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <details
      className="sketch-disclosure"
      data-testid="snapshot-history-section"
    >
      <summary className="sketch-disclosure-summary" data-testid="snapshots-disclosure-toggle">
        <span style={{ fontWeight: 600, marginRight: 'auto' }}>历史快照 ({sorted.length})</span>
        <span style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
          {sorted.length > 0 ? `最新 ${sorted[0].date} · 点击展开明细` : '暂无记录'}
        </span>
      </summary>

      <div className="sketch-disclosure-body">
        {sorted.length > RECENT_SNAPSHOT_ROWS ? (
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <SketchButton
              variant="inline"
              size="sm"
              onClick={() => setShowAll((prev) => !prev)}
              data-testid="snapshots-toggle-all-btn"
            >
              {showAll ? `只看最近 ${RECENT_SNAPSHOT_ROWS} 条` : `显示全部 ${sorted.length} 条`}
            </SketchButton>
          </div>
        ) : null}

        {errorMsg ? (
          <div className="sketch-feedback sketch-feedback--error" role="alert">
            {errorMsg}
          </div>
        ) : null}

        {sorted.length === 0 ? (
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
            暂无生效历史快照。
          </p>
        ) : (
          <div className="sketch-table-wrapper">
            <table className="sketch-table">
              <thead>
                <tr>
                  <th scope="col">日期</th>
                  <th scope="col">粉丝</th>
                  <th scope="col">播放</th>
                  <th scope="col">获赞</th>
                  <th scope="col">作品</th>
                  <th scope="col">来源</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((snap) => (
                  <tr key={snap.id} data-testid={`snapshot-row-${snap.date}`}>
                    <td className="sketch-mono">
                      <div>{snap.date}</div>
                      {snap.previousValuesNote ? (
                        <div
                          style={{
                            fontSize: '10px',
                            color: 'var(--sketch-warning-amber)',
                            fontFamily: 'var(--font-sans)',
                          }}
                          data-testid={`snapshot-audit-${snap.date}`}
                        >
                          历史覆盖留痕：{snap.previousValuesNote}
                        </div>
                      ) : null}
                    </td>
                    <td className="tabular-nums">
                      <TabularNumber value={snap.followers} format="integer" />
                    </td>
                    <td className="tabular-nums">
                      <TabularNumber value={snap.views} format="compact" />
                    </td>
                    <td className="tabular-nums">
                      <TabularNumber value={snap.likes} format="compact" />
                    </td>
                    <td className="tabular-nums">
                      <TabularNumber value={snap.works} format="integer" />
                    </td>
                    <td style={{ fontSize: '11px', color: 'var(--sketch-ink-muted)' }}>
                      {snap.source}
                    </td>
                    <td>
                      <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                        <SketchButton
                          variant="inline"
                          size="sm"
                          onClick={() => onEditSnapshot(snap)}
                          data-testid={`snapshot-edit-${snap.date}`}
                        >
                          编辑
                        </SketchButton>
                        {confirmDeleteId === snap.id ? (
                          <>
                            <SketchButton
                              variant="quiet"
                              size="sm"
                              onClick={() => void handleDelete(snap.id)}
                              disabled={deletingId === snap.id}
                              data-testid={`snapshot-confirm-delete-${snap.date}`}
                            >
                              确认删
                            </SketchButton>
                            <SketchButton
                              variant="quiet"
                              size="sm"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </SketchButton>
                          </>
                        ) : (
                          <SketchButton
                            variant="inline"
                            size="sm"
                            onClick={() => setConfirmDeleteId(snap.id)}
                            data-testid={`snapshot-delete-${snap.date}`}
                          >
                            删除
                          </SketchButton>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  );
}

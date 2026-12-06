import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  normalizeCivilDate,
  parseChineseNumber,
  recordAccountSnapshot,
  type AccountSnapshotDto,
} from '../../api';
import { getLocalTodayDay } from '../../domain/followerTrends';
import { SketchButton, SketchCard, TabularNumber } from '../sketchbook';

export interface ManualSnapshotEditTarget {
  snapshot: AccountSnapshotDto;
}

export interface ManualSnapshotFormProps {
  accountId: string;
  activeSnapshots: AccountSnapshotDto[];
  editTarget: ManualSnapshotEditTarget | null;
  onCancelEdit: () => void;
  onSaved: () => Promise<void>;
}

export function ManualSnapshotForm({
  accountId,
  activeSnapshots,
  editTarget,
  onCancelEdit,
  onSaved,
}: ManualSnapshotFormProps) {
  const dateInputId = useId();
  const followersInputId = useId();
  const viewsInputId = useId();
  const likesInputId = useId();
  const worksInputId = useId();

  const [dateRaw, setDateRaw] = useState<string>(() => getLocalTodayDay());
  const [followersRaw, setFollowersRaw] = useState('');
  const [viewsRaw, setViewsRaw] = useState('');
  const [likesRaw, setLikesRaw] = useState('');
  const [worksRaw, setWorksRaw] = useState('');
  const [showMoreFields, setShowMoreFields] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    setDateRaw(getLocalTodayDay());
    setFollowersRaw('');
    setViewsRaw('');
    setLikesRaw('');
    setWorksRaw('');
    setShowMoreFields(false);
    setErrorMsg(null);
    setOkMsg(null);
  }, [accountId]);

  useEffect(() => {
    if (!editTarget) return;
    const snap = editTarget.snapshot;
    setDateRaw(snap.date);
    setFollowersRaw(String(snap.followers));
    setViewsRaw(snap.views !== null ? String(snap.views) : '');
    setLikesRaw(snap.likes !== null ? String(snap.likes) : '');
    setWorksRaw(snap.works !== null ? String(snap.works) : '');
    if (snap.views !== null || snap.likes !== null || snap.works !== null) {
      setShowMoreFields(true);
    }
    setErrorMsg(null);
    setOkMsg(null);
  }, [editTarget]);

  const normalizedCandidateDay = (() => {
    const cleaned = dateRaw.trim().replace(/\//g, '-');
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(cleaned);
    if (!m) return null;
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  })();

  const existingSameDay = normalizedCandidateDay
    ? activeSnapshots.find((s) => s.date === normalizedCandidateDay) ?? null
    : null;

  // ±30% slope pre-check against latest valid snapshot to catch accidental extra/missing zero
  const slopeWarning = (() => {
    const raw = followersRaw.trim().replace(/,/g, '');
    if (!raw || activeSnapshots.length === 0) return null;
    const m = /^(\d+(?:\.\d+)?)\s*(万|w|W|千|k|K)?$/.exec(raw);
    if (!m) return null;
    const base = Number(m[1]);
    if (!Number.isFinite(base) || base <= 0) return null;
    const mult =
      m[2] === '万' || m[2] === 'w' || m[2] === 'W'
        ? 10_000
        : m[2] === '千' || m[2] === 'k' || m[2] === 'K'
          ? 1_000
          : 1;
    const parsed = Math.round(base * mult);
    let latest: AccountSnapshotDto | null = null;
    for (const s of activeSnapshots) {
      if (s.status !== 'active' || s.followers <= 0) continue;
      if (!latest || s.date > latest.date || (s.date === latest.date && s.capturedAt > latest.capturedAt)) {
        latest = s;
      }
    }
    if (!latest || latest.followers <= 0) return null;
    const pct = ((parsed - latest.followers) / latest.followers) * 100;
    if (Math.abs(pct) <= 30) return null;
    const sign = pct > 0 ? '+' : '';
    return `较上次（${latest.followers.toLocaleString('zh-CN')}）跳变 ${sign}${Math.round(pct)}%，请确认单位无误`;
  })();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setErrorMsg(null);
    setOkMsg(null);
    setSaving(true);

    try {
      const normalizedDate = await normalizeCivilDate(dateRaw);
      await parseChineseNumber(followersRaw, '粉丝数');
      if (viewsRaw.trim()) await parseChineseNumber(viewsRaw, '累计播放/阅读');
      if (likesRaw.trim()) await parseChineseNumber(likesRaw, '累计获赞');
      if (worksRaw.trim()) await parseChineseNumber(worksRaw, '作品数');

      await recordAccountSnapshot({
        accountId,
        date: normalizedDate,
        followersRaw: followersRaw.trim(),
        viewsRaw: viewsRaw.trim() || null,
        likesRaw: likesRaw.trim() || null,
        worksRaw: worksRaw.trim() || null,
        source: 'manual',
        replaceSnapshotId:
          editTarget && editTarget.snapshot.date !== normalizedDate
            ? editTarget.snapshot.id
            : null,
      });

      onCancelEdit();
      setFollowersRaw('');
      setViewsRaw('');
      setLikesRaw('');
      setWorksRaw('');
      setOkMsg(`已记录 ${normalizedDate} 快照`);
      await onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SketchCard variant="subtle" className="sketch-compact-manual-card" data-testid="manual-snapshot-form-card">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
      >
        <div className="sketch-manual-inline-row">
          <span className="sketch-manual-inline-title">
            {editTarget ? `编辑 ${editTarget.snapshot.date}` : '手动录入'}
          </span>
          <input
            id={dateInputId}
            type="text"
            aria-label="统计日期"
            className="sketch-input sketch-mono sketch-input--compact"
            style={{ width: '112px' }}
            value={dateRaw}
            onChange={(e) => setDateRaw(e.target.value)}
            placeholder="YYYY-MM-DD"
            required
            data-testid="manual-date-input"
          />
          <input
            id={followersInputId}
            type="text"
            aria-label="粉丝数（支持 万/w/千/k）"
            className="sketch-input sketch-input--compact"
            style={{ flex: '1 1 160px', minWidth: '130px' }}
            value={followersRaw}
            onChange={(e) => setFollowersRaw(e.target.value)}
            placeholder="粉丝数（如 1.2万 / 1.5w）"
            required
            data-testid="manual-followers-input"
          />
          <SketchButton
            variant="inline"
            size="sm"
            onClick={() => setShowMoreFields((prev) => !prev)}
            data-testid="manual-toggle-more-btn"
          >
            {showMoreFields ? '收起' : '更多字段'}
          </SketchButton>
          {editTarget ? (
            <SketchButton
              variant="inline"
              size="sm"
              onClick={onCancelEdit}
              data-testid="manual-cancel-edit-btn"
            >
              取消
            </SketchButton>
          ) : null}
          <SketchButton
            type="submit"
            variant="quiet"
            size="sm"
            disabled={saving}
            data-testid="manual-submit-btn"
          >
            {saving ? '保存中…' : editTarget ? '更新' : '保存'}
          </SketchButton>
        </div>

        {slopeWarning ? (
          <div
            style={{ fontSize: '11px', color: 'var(--status-warn, var(--sketch-warning-amber))' }}
            data-testid="manual-slope-warning"
          >
            ⚠ {slopeWarning}
          </div>
        ) : null}

        {existingSameDay ? (
          <div
            style={{ fontSize: '11px', color: 'var(--sketch-warning-amber)' }}
            data-testid="manual-overwrite-hint"
          >
            该日已有记录（<TabularNumber value={existingSameDay.followers} format="integer" />{' '}
            粉），提交将更新并保留旧值
          </div>
        ) : null}

        {showMoreFields ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: '8px',
            }}
            data-testid="manual-extra-fields"
          >
            <div className="sketch-field">
              <label htmlFor={viewsInputId} className="sketch-field-label">
                累计播放 / 阅读
              </label>
              <input
                id={viewsInputId}
                type="text"
                className="sketch-input sketch-input--compact"
                value={viewsRaw}
                onChange={(e) => setViewsRaw(e.target.value)}
                placeholder="可选，如 8.5万"
                data-testid="manual-views-input"
              />
            </div>
            <div className="sketch-field">
              <label htmlFor={likesInputId} className="sketch-field-label">
                累计获赞
              </label>
              <input
                id={likesInputId}
                type="text"
                className="sketch-input sketch-input--compact"
                value={likesRaw}
                onChange={(e) => setLikesRaw(e.target.value)}
                placeholder="可选，如 3.2千"
                data-testid="manual-likes-input"
              />
            </div>
            <div className="sketch-field">
              <label htmlFor={worksInputId} className="sketch-field-label">
                作品数
              </label>
              <input
                id={worksInputId}
                type="text"
                className="sketch-input sketch-input--compact"
                value={worksRaw}
                onChange={(e) => setWorksRaw(e.target.value)}
                placeholder="可选整数"
                data-testid="manual-works-input"
              />
            </div>
          </div>
        ) : null}

        {errorMsg ? (
          <div
            className="sketch-feedback sketch-feedback--error"
            role="alert"
            data-testid="manual-error-feedback"
          >
            {errorMsg}
          </div>
        ) : null}

        {okMsg ? (
          <div className="sketch-feedback sketch-feedback--ok" role="status">
            {okMsg}
          </div>
        ) : null}
      </form>
    </SketchCard>
  );
}

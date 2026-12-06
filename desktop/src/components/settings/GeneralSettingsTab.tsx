import { useEffect, useId, useRef, useState } from 'react';
import {
  getSchedulerStatus,
  setTrayVisible,
  subscribeSchedulerStatus,
  triggerDailyRefresh,
  updateSchedulerSettings,
  type DailyRefreshRecord,
  type SchedulerStatusSnapshot,
} from '../../api';
import { readUiPreferences, useUiPreferences } from '../../state/preferences';
import { useWorkspace } from '../../state/workspace';
import { SketchButton, SketchCard } from '../sketchbook';

function minuteToTimeValue(minuteOfDay: number): string {
  const clamped =
    Number.isFinite(minuteOfDay) && minuteOfDay >= 0 && minuteOfDay < 1440
      ? Math.round(minuteOfDay)
      : 540;
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function timeValueToMinute(val: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(val.trim());
  if (!m) return 540;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return 540;
  return hh * 60 + mm;
}

export function GeneralSettingsTab() {
  const { snapshot, refreshSnapshot } = useWorkspace();
  const { preferences, updatePreferences } = useUiPreferences();
  const timeInputId = useId();
  const includeWorksId = useId();
  const includeBenchmarksId = useId();

  const [scheduler, setScheduler] = useState<SchedulerStatusSnapshot | null>(
    snapshot?.schedulerStatus ?? null,
  );
  const [lastRecord, setLastRecord] = useState<DailyRefreshRecord | null>(
    snapshot?.schedulerStatus?.todayRecord ?? null,
  );
  const [saving, setSaving] = useState(false);
  const [runningManual, setRunningManual] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [trayBusy, setTrayBusy] = useState(false);
  const [trayErrorMsg, setTrayErrorMsg] = useState<string | null>(null);
  const trayReqSeqRef = useRef(0);

  const handleTrayToggle = async () => {
    const seq = ++trayReqSeqRef.current;
    const prev = readUiPreferences().trayIconEnabled;
    const next = !prev;
    setTrayBusy(true);
    setTrayErrorMsg(null);
    updatePreferences({ trayIconEnabled: next });
    try {
      await setTrayVisible(next);
    } catch (err) {
      if (seq === trayReqSeqRef.current) {
        updatePreferences({ trayIconEnabled: prev });
        setTrayErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (seq === trayReqSeqRef.current) {
        setTrayBusy(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    if (!snapshot?.schedulerStatus) {
      void getSchedulerStatus()
        .then((status) => {
          if (active) {
            setScheduler(status);
            if (status.todayRecord) setLastRecord(status.todayRecord);
          }
        })
        .catch(() => {
          // Non-blocking
        });
    }

    let unlisten: (() => void) | undefined;
    void subscribeSchedulerStatus((status) => {
      if (active) {
        setScheduler(status);
        if (status.todayRecord) setLastRecord(status.todayRecord);
      }
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [snapshot?.schedulerStatus]);

  const current = scheduler ?? snapshot?.schedulerStatus;
  const enabled = current?.enabled ?? true;
  const minuteOfDay = current?.minuteOfDay ?? 540;
  const includeWorks = current?.includeWorks ?? true;
  const includeBenchmarks = current?.includeBenchmarks ?? false;

  const applySchedulerPatch = async (
    patch: Partial<{
      enabled: boolean;
      minuteOfDay: number;
      includeWorks: boolean;
      includeBenchmarks: boolean;
    }>,
  ) => {
    setSaving(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const updated = await updateSchedulerSettings({
        enabled: patch.enabled ?? enabled,
        minuteOfDay: patch.minuteOfDay ?? minuteOfDay,
        includeWorks: patch.includeWorks ?? includeWorks,
        includeBenchmarks: patch.includeBenchmarks ?? includeBenchmarks,
      });
      setScheduler(updated);
      setFeedback(`已更新定时刷新计划：${updated.scheduleHint}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleManualRun = async () => {
    setRunningManual(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const rec = await triggerDailyRefresh();
      setLastRecord(rec);
      setFeedback(`每日刷新已执行（${rec.day}）：${rec.note}`);
      await refreshSnapshot();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningManual(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <SketchCard
        variant="raised"
        style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        data-testid="settings-scheduler-card"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>每日定时自动刷新</h2>
            <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
              {current?.scheduleHint ?? '每日 09:00 自动刷新'}
              {current?.statusText ? ` · ${current.statusText}` : ''}
            </p>
          </div>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => void applySchedulerPatch({ enabled: !enabled })}
            disabled={saving}
            aria-pressed={enabled}
            data-testid="scheduler-enabled-toggle"
          >
            {enabled ? '每天定时已开启' : '每天定时已关闭'}
          </SketchButton>
        </div>

        {current?.isIsolatedRoot ? (
          <div className="sketch-conflict-alert" data-testid="scheduler-isolated-notice">
            独立工作区不会后台自动刷新，只在手动触发时联网。
          </div>
        ) : null}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'center' }}>
          <div className="sketch-field" style={{ maxWidth: '160px' }}>
            <label htmlFor={timeInputId} className="sketch-field-label">
              每天触发时间
            </label>
            <input
              id={timeInputId}
              type="time"
              className="sketch-input sketch-mono"
              value={minuteToTimeValue(minuteOfDay)}
              onChange={(e) =>
                void applySchedulerPatch({
                  minuteOfDay: timeValueToMinute(e.target.value),
                })
              }
              disabled={saving}
              data-testid="scheduler-time-input"
            />
          </div>

          <label
            htmlFor={includeWorksId}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}
          >
            <input
              id={includeWorksId}
              type="checkbox"
              checked={includeWorks}
              onChange={(e) =>
                void applySchedulerPatch({ includeWorks: e.target.checked })
              }
              disabled={saving}
              data-testid="scheduler-include-works"
            />
            <span>同时刷新作品列表</span>
          </label>

          <label
            htmlFor={includeBenchmarksId}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}
          >
            <input
              id={includeBenchmarksId}
              type="checkbox"
              checked={includeBenchmarks}
              onChange={(e) =>
                void applySchedulerPatch({ includeBenchmarks: e.target.checked })
              }
              disabled={saving}
              data-testid="scheduler-include-benchmarks"
            />
            <span>同时刷新对标账号</span>
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => void handleManualRun()}
            disabled={runningManual}
            data-testid="scheduler-trigger-now-btn"
          >
            {runningManual ? '执行中…' : '立即执行一次刷新'}
          </SketchButton>
          {lastRecord ? (
            <span style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }} data-testid="scheduler-today-record">
              最近记录：{lastRecord.day} · 粉丝{lastRecord.followersDone ? '✓' : '—'} · 作品
              {lastRecord.worksDone ? '✓' : '—'} · 对标{lastRecord.benchmarksDone ? '✓' : '—'}
              {lastRecord.failed ? '（含失败）' : ''}
            </span>
          ) : null}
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
      </SketchCard>

      <SketchCard
        variant="raised"
        style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
        data-testid="settings-tray-card"
      >
        <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>系统托盘与菜单栏</h2>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <div style={{ fontWeight: 500 }}>系统托盘图标</div>
            <div style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
              显示菜单栏 / 托盘悬浮小卡片（即时同步原生托盘显隐，偏好保存在 localStorage）
            </div>
          </div>
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => void handleTrayToggle()}
            disabled={trayBusy}
            aria-pressed={preferences.trayIconEnabled}
            data-testid="tray-icon-toggle"
          >
            {preferences.trayIconEnabled ? '已启用' : '已关闭'}
          </SketchButton>
        </div>
        {trayErrorMsg ? (
          <div
            className="sketch-feedback sketch-feedback--error"
            role="alert"
            data-testid="tray-settings-error"
          >
            {trayErrorMsg}
          </div>
        ) : null}
      </SketchCard>
    </div>
  );
}

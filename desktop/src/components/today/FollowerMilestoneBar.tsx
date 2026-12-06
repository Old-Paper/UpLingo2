import {
  formatMonthDay,
  type FollowerMilestone,
} from '../../domain/followerTrends';
import { formatCompactNumber, formatIntegerZh } from '../sketchbook';

export interface FollowerMilestoneBarProps {
  milestone: FollowerMilestone | null;
}

export function FollowerMilestoneBar({ milestone }: FollowerMilestoneBarProps) {
  if (!milestone) {
    return null;
  }

  const pct = Math.round(milestone.progress * 100);
  const fillWidth =
    milestone.progress <= 0
      ? '0px'
      : `max(6px, ${Math.min(100, pct)}%)`;

  if (milestone.crossedOn) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          fontSize: '12px',
          color: 'var(--sketch-ink)',
        }}
        data-testid="follower-milestone"
      >
        <span>
          🎉 {formatMonthDay(milestone.crossedOn)} 跨过{' '}
          <strong className="tabular-nums">{formatCompactNumber(milestone.previous)}</strong> · 下一站{' '}
          <strong className="tabular-nums">{formatCompactNumber(milestone.target)}</strong>
        </span>
        <div
          className="sketch-progress-track"
          style={{ width: '96px', height: '6px' }}
          title={`当前阶段进度 ${pct}%`}
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="粉丝里程碑进度"
        >
          <div className="sketch-progress-fill sketch-progress-fill--accent" style={{ width: fillWidth }} />
        </div>
      </div>
    );
  }

  const etaText =
    milestone.etaDays === null
      ? null
      : milestone.etaDays <= 1
        ? '照这个速度明天就到'
        : `约 ${milestone.etaDays} 天`;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '10px',
        fontSize: '12px',
        color: 'var(--sketch-ink-muted)',
      }}
      data-testid="follower-milestone"
    >
      <div
        className="sketch-progress-track"
        style={{ width: '96px', height: '6px' }}
        title={`距离 ${formatCompactNumber(milestone.target)} 已完成 ${pct}%`}
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="粉丝里程碑进度"
      >
        <div className="sketch-progress-fill" style={{ width: fillWidth }} />
      </div>
      <span>
        距 <strong style={{ color: 'var(--sketch-ink)' }} className="tabular-nums">{formatCompactNumber(milestone.target)}</strong> 还差{' '}
        <span className="tabular-nums">{formatIntegerZh(milestone.remaining)}</span>
        {etaText ? ` · ${etaText}` : ''}
        {milestone.streak >= 3 ? ` · 已连续 ${milestone.streak} 天涨粉` : ''}
      </span>
    </div>
  );
}

import { describe, expect, it } from 'vitest';
import { formatTikhubQuotaProjection } from '../tikhubQuota';

describe('formatTikhubQuotaProjection', () => {
  it('reports month-end percentage instead of absurd multi-year days when quota is healthy', () => {
    const text = formatTikhubQuotaProjection({
      used: 120,
      limit: 5000,
      enabledCount: 4,
      now: new Date(2026, 11, 3), // 2026-12-03 -> 28 remaining days in Dec
    });
    expect(text).not.toContain('1220');
    expect(text).not.toContain('触顶');
    expect(text).toContain('本月剩余 28 天');
    expect(text).toContain('预计总消耗约 5%');
  });

  it('warns with expected cap date only when projected usage exceeds monthly limit', () => {
    const text = formatTikhubQuotaProjection({
      used: 4850,
      limit: 5000,
      enabledCount: 10,
      now: new Date(2026, 11, 3), // 28 remaining days -> 4850 + 280 = 5130 > 5000
    });
    expect(text).toContain('存在超支风险');
    expect(text).toContain('103%');
    expect(text).toContain('预计 12 月 18 日触顶');
  });

  it('reports exhausted state when used reaches limit', () => {
    const text = formatTikhubQuotaProjection({
      used: 5000,
      limit: 5000,
      enabledCount: 2,
      now: new Date(2026, 11, 3),
    });
    expect(text).toContain('本月额度已用尽');
  });
});

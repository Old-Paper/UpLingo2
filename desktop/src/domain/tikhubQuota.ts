export interface TikhubQuotaProjectionInput {
  used: number;
  limit: number;
  enabledCount: number;
  now?: Date;
}

/**
 * Estimates month-end TikHub consumption based on remaining natural days in the current
 * calendar month (replacing the naive `remaining / enabledCount` multi-year day estimate).
 * Reports an expected cap date only when projected usage exceeds the monthly limit.
 */
export function formatTikhubQuotaProjection({
  used,
  limit,
  enabledCount,
  now = new Date(),
}: TikhubQuotaProjectionInput): string {
  const effectiveLimit = limit > 0 ? limit : 5000;
  const safeUsed = Math.max(0, used);
  if (safeUsed >= effectiveLimit) {
    return ' 本月额度已用尽，将于下月 1 日重置。';
  }
  if (enabledCount <= 0) {
    return '';
  }

  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const currentDay = now.getDate();
  const remainingDaysInMonth = Math.max(0, daysInMonth - currentDay);
  const projectedTotal = safeUsed + enabledCount * remainingDaysInMonth;
  const projectedPct = Math.round((projectedTotal / effectiveLimit) * 100);

  if (projectedTotal > effectiveLimit) {
    const remainingQuota = Math.max(0, effectiveLimit - safeUsed);
    const daysUntilCap = Math.floor(remainingQuota / enabledCount);
    const capDay = Math.min(daysInMonth, currentDay + daysUntilCap);
    return ` 按当前 ${enabledCount} 个启用账号日刷 1 次估算，月末预计消耗 ${projectedPct}%，存在超支风险，预计 ${monthIndex + 1} 月 ${capDay} 日触顶。`;
  }

  return ` 按当前 ${enabledCount} 个启用账号日刷 1 次估算，本月剩余 ${remainingDaysInMonth} 天预计总消耗约 ${projectedPct}%（月末余量充足）。`;
}

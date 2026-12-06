// Parse localized compact counts such as "1.2万", "6,017", "5.3K", "1.4M"
//
// Everything here is scraped text, so a value that is not a number has to come back as null rather than NaN: NaN is
// not `!= null`, so it would be written into a follower snapshot as if it were a count. A page rendering a bare "."
// or a lazily-filled placeholder would otherwise store a broken point in the history.
const MULTIPLIERS = { '万': 1e4, w: 1e4, '亿': 1e8, k: 1e3, m: 1e6 };

export function parseMetricNumber(s) {
  if (s == null) return null;
  if (typeof s === 'number') return Number.isFinite(s) ? Math.round(s) : null;
  const cleaned = String(s).replace(/,/g, '').trim();
  // One decimal separator, at most one fraction digit group, and no thousands leftovers.
  const m = cleaned.match(/^(\d+(?:\.\d+)?)\s*(万|亿|K|M|w)?/i);
  if (!m) return null;
  const value = Number.parseFloat(m[1]);
  if (!Number.isFinite(value)) return null;
  const mult = MULTIPLIERS[(m[2] || '').toLowerCase()] || 1;
  const out = Math.round(value * mult);
  return Number.isFinite(out) ? out : null;
}

export type TabularNumberFormat = 'integer' | 'compact' | 'signed' | 'currencyUsd';

export interface TabularNumberProps {
  value: number | null | undefined;
  format?: TabularNumberFormat;
  decimals?: number;
  fallback?: string;
  className?: string;
}

const integerFormatter = new Intl.NumberFormat('zh-CN');

export function formatIntegerZh(value: number): string {
  return integerFormatter.format(Math.round(value));
}

export function formatCompactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 10_000) {
    const wan = value / 10_000;
    const text =
      Math.abs(wan) >= 100
        ? Math.round(wan).toString()
        : wan.toFixed(1).replace(/\.0$/, '');
    return `${text}万`;
  }
  return integerFormatter.format(Math.round(value));
}

export function formatTabularValue(
  value: number | null | undefined,
  format: TabularNumberFormat = 'integer',
  decimals?: number,
  fallback = '—',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  switch (format) {
    case 'compact':
      return formatCompactNumber(value);
    case 'signed': {
      const rounded = Math.round(value);
      if (rounded > 0) {
        return `+${integerFormatter.format(rounded)}`;
      }
      if (rounded < 0) {
        return `-${integerFormatter.format(Math.abs(rounded))}`;
      }
      return '0';
    }
    case 'currencyUsd': {
      const digits = decimals ?? 2;
      const fixed = Math.abs(value).toFixed(digits);
      return `${value < 0 ? '-' : ''}$${fixed}`;
    }
    case 'integer':
    default:
      return integerFormatter.format(Math.round(value));
  }
}

export function TabularNumber({
  value,
  format = 'integer',
  decimals,
  fallback = '—',
  className,
}: TabularNumberProps) {
  const text = formatTabularValue(value, format, decimals, fallback);
  return (
    <span className={className ? `tabular-nums ${className}` : 'tabular-nums'}>
      {text}
    </span>
  );
}

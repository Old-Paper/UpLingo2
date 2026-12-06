import { useEffect, useState } from 'react';
import type { AccountDto } from '../../api';
import { CachedMediaImage } from './CachedMediaImage';
import { PlatformLogo } from './PlatformLogo';

export interface CreatorAvatarProps {
  avatarUrl?: string | null;
  label: string;
  size?: number;
  platformBadge?: string | null;
  className?: string;
}

/**
 * Picks the best cached avatar URL for a creator brand across its platform accounts
 * (matching native macOS BrandAvatarView.forBrand).
 */
export function resolveBrandAvatarUrl(
  accounts: readonly AccountDto[],
  brand: string,
): string | null {
  const clean = brand.trim();
  if (!clean) return null;
  const matching = accounts.filter((a) => a.brand.trim() === clean);
  const preferred =
    matching.find((a) => a.enabled && Boolean(a.avatarUrl)) ??
    matching.find((a) => Boolean(a.avatarUrl));
  return preferred?.avatarUrl ?? null;
}

export function CreatorAvatar({
  avatarUrl,
  label,
  size = 32,
  platformBadge,
  className,
}: CreatorAvatarProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  const showImg = Boolean(avatarUrl) && !failed;
  const initial = (label.trim().slice(0, 1) || '?').toUpperCase();
  const fontSize = Math.max(9, Math.round(size * 0.44));
  const badgeSize = Math.max(12, Math.round(size * 0.4));

  return (
    <span
      className={className ? `sketch-creator-avatar-wrap ${className}` : 'sketch-creator-avatar-wrap'}
      style={{ width: `${size}px`, height: `${size}px` }}
    >
      <span
        className="sketch-avatar-badge"
        style={{
          width: `${size}px`,
          height: `${size}px`,
          fontSize: `${fontSize}px`,
        }}
      >
        {showImg ? (
          <CachedMediaImage
            src={avatarUrl}
            folder="avatars"
            cacheKey={label}
            alt={label}
            fallback={<span aria-hidden="true">{initial}</span>}
            onError={() => setFailed(true)}
          />
        ) : (
          <span aria-hidden="true">{initial}</span>
        )}
      </span>
      {platformBadge ? (
        <span
          className="sketch-creator-avatar-badge"
          style={{
            width: `${badgeSize}px`,
            height: `${badgeSize}px`,
          }}
        >
          <PlatformLogo platform={platformBadge} size={Math.max(10, badgeSize - 4)} />
        </span>
      ) : null}
    </span>
  );
}

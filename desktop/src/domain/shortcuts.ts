// [FORK-FIX]: Match the shortcut hints to the keyboard on the current platform.
export function formatPrimaryShortcut(key: string): string {
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent;
  return /mac/i.test(platform) ? `⌘${key}` : `Ctrl+${key}`;
}

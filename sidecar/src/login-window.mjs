/// The 登录 window: after the user clicks 登录 the sidecar leaves a Chrome open so they can sign in. While that
/// window is live, unattended runs (collect / comments / 体检) must not open tabs in it or close it — that is what
/// used to turn "I just opened the YouTube login page" into a window showing B站, and then into no window at all.
///
/// The marker is a timestamp in the sidecar DB (it must survive across processes: 登录 and collect are separate
/// `node hub.mjs` runs). A marker alone would keep collecting blocked for its whole TTL even after the user closed
/// the browser, so liveness is also checked against the profile's debugging port: no browser, no sign-in, done.

/// Marker TTL when the config doesn't say: long enough to scan a QR code and finish a Google sign-in.
export const DEFAULT_LOGIN_WINDOW_MINUTES = 5;

export function loginWindowMs(config) {
  const minutes = Number(config?.loginWindowMinutes);
  return Math.max(1, Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_LOGIN_WINDOW_MINUTES) * 60 * 1000;
}

/// Mark the brand's browser as being signed in on, until `untilMs` (default: one window from now).
export function markLoginWindow(db, profileKey, untilMs) {
  try { db.setLoginKeepAlive?.(profileKey, untilMs); } catch { /* a missing marker only costs us the guard */ }
}

/// Clear the marker (the sign-in is over, or no page was opened at all).
export function clearLoginWindow(db, profileKey) {
  markLoginWindow(db, profileKey, 0);
}

/// Is the browser still reachable on its debugging port? A cheap probe: the port answers only while Chrome runs.
async function portAlive(port, { fetchImpl = globalThis.fetch, timeoutMs = 800 } = {}) {
  if (!port) return false;
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    return Boolean(r?.ok);
  } catch {
    return false;
  }
}

/// Should an unattended run keep its hands off this brand's browser right now?
///
/// True only while a sign-in window is marked AND the browser it was marked for is still up. When the browser is
/// gone the marker is cleared, so collecting resumes as soon as the user closes the window they signed in on.
export async function loginWindowActive(db, profile, { fetchImpl } = {}) {
  if (!profile?.key) return false;
  if (!db.loginKeepAliveActive?.(profile.key)) return false;
  if (await portAlive(profile.chromePort, { fetchImpl })) return true;
  clearLoginWindow(db, profile.key);
  return false;
}

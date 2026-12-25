// تخزين رمز الدعوة مؤقتًا على الجهاز حتى يُرسل للخادم وقت التسجيل.
// The server copy (links_pending_attributions) is the source of truth; this is only the hand-off.

const PENDING_INVITE_KEY = 'radar_pending_links_invite';
// Kept until sign-up succeeds, so a session already open on the device cannot drop it.
const PENDING_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const INVITE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export type LinksInviteKind = 'RIDER' | 'CAPTAIN';

export function isValidLinksInviteToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && INVITE_TOKEN_PATTERN.test(token.trim());
}

export function readLinksInviteFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = new URLSearchParams(window.location.search).get('invite');
    return isValidLinksInviteToken(token) ? token.trim() : null;
  } catch {
    return null;
  }
}

export function storePendingLinksInvite(token: string): void {
  if (typeof window === 'undefined' || !isValidLinksInviteToken(token)) return;
  try {
    window.localStorage.setItem(PENDING_INVITE_KEY, `${token.trim()}.${Date.now() + PENDING_INVITE_TTL_MS}`);
  } catch {
    // ignore
  }
}

export function getPendingLinksInvite(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const [token, expiresAt] = (window.localStorage.getItem(PENDING_INVITE_KEY) ?? '').split('.');
    return isValidLinksInviteToken(token) && Number(expiresAt) > Date.now() ? token : null;
  } catch {
    return null;
  }
}

export function clearPendingLinksInvite(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // ignore
  }
}

/** Rider links open rider sign-up, captain links open captain sign-up. */
export function buildLinksInviteUrl(token: string, kind: LinksInviteKind): string {
  const role = kind === 'CAPTAIN' ? 'driver' : 'rider';
  const path = `/register/${role}?invite=${encodeURIComponent(token)}`;
  if (typeof window === 'undefined') return path;
  return `${window.location.origin}${path}`;
}

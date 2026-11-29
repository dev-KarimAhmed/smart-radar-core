import type { User } from '@supabase/supabase-js';

/**
 * Extracts the Supabase `session_id` (or `sid`) claim from an already-verified JWT.
 */
export function extractJwtSessionId(token: string): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr =
      typeof Buffer !== 'undefined'
        ? Buffer.from(padded, 'base64').toString('utf8')
        : atob(padded);
    const payload = JSON.parse(jsonStr) as Record<string, unknown>;
    const rawSid = payload?.session_id ?? payload?.sid;
    if (typeof rawSid === 'string' && rawSid.trim().length > 0) {
      return rawSid.trim();
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Returns true if the account has an authoritative `active_session_id` recorded
 * in `user_metadata` and the presented JWT belongs to a different (superseded) session.
 */
export function isSessionSuperseded(
  user: Pick<User, 'user_metadata'> | null | undefined,
  tokenSessionId: string | null,
): boolean {
  const rawActive = user?.user_metadata?.active_session_id;
  if (typeof rawActive !== 'string' || !rawActive.trim()) {
    return false;
  }
  if (!tokenSessionId) {
    return false;
  }
  return rawActive.trim() !== tokenSessionId;
}

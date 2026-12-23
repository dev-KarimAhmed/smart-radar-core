/**
 * Single Source of Truth (SSOT) for official atomic serial prefixes.
 * Mirrors backend trigger public.assign_profile_serial_id() in
 * supabase/migrations/20261215120000_phase2_profiles_rls_and_serial_seq.sql:114-120.
 */

export type OfficialAtomicSerialPrefix = 'C-' | 'R-' | 'A-' | 'D-' | 'S-';

export const OFFICIAL_ATOMIC_SERIAL_PREFIXES: Readonly<Record<string, OfficialAtomicSerialPrefix>> = Object.freeze({
  CAPTAIN: 'C-',
  DRIVER: 'C-',
  RIDER: 'R-',
  ADVERTISER: 'A-',
  DELEGATE: 'D-',
  ADMIN: 'S-',
});

const INVALID_INVITE_IDENTIFIERS = new Set(['CAPTAIN', 'UNDEFINED', 'NULL', 'NAN']);

/** Resolves the canonical server-aligned serial prefix for any user role. */
export function resolveOfficialSerialPrefix(role: unknown): OfficialAtomicSerialPrefix {
  const normalized = typeof role === 'string' ? role.trim().toUpperCase() : '';
  return OFFICIAL_ATOMIC_SERIAL_PREFIXES[normalized] ?? 'R-';
}

/** Builds a non-colliding display/audit fallback serial using the official role prefix. */
export function buildSafeFallbackSerial(role: unknown, uid: string): string {
  const prefix = resolveOfficialSerialPrefix(role);
  const cleanUid = typeof uid === 'string' ? uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() : '';
  return `${prefix}${cleanUid || 'PENDING'}`;
}

/**
 * Resolves a safe captain invite identifier (`serial_id` first, then real `uid`).
 * Returns `null` when unavailable so invite buttons never emit broken `?ref=CAPTAIN` links.
 */
export function resolveInviteCaptainIdentifier(
  serialId?: string | null,
  uid?: string | null,
): string | null {
  const cleanSerial = typeof serialId === 'string' ? serialId.trim() : '';
  if (cleanSerial && !INVALID_INVITE_IDENTIFIERS.has(cleanSerial.toUpperCase())) {
    return cleanSerial;
  }
  const cleanUid = typeof uid === 'string' ? uid.trim() : '';
  if (cleanUid && !INVALID_INVITE_IDENTIFIERS.has(cleanUid.toUpperCase())) {
    return cleanUid;
  }
  return null;
}

import type { SupabaseClient } from '@supabase/supabase-js';

const BASE_COLUMNS = 'id, role, status, rank_audit_log';
const SESSION_COLUMNS = 'active_device_id, last_seen_at';
const UNDEFINED_COLUMN = '42703';

/**
 * Reads the authoritative login profile.
 * A database without the single-session columns still returns the role, so
 * captains are not mistaken for riders. Any other read error is thrown, so it
 * surfaces as a server error instead of "wrong phone or password".
 */
export async function loadLoginProfile(adminClient: SupabaseClient, userId: string) {
  const read = (columns: string) =>
    adminClient.from('profiles').select(columns).eq('id', userId).maybeSingle();

  let result = await read(`${BASE_COLUMNS}, ${SESSION_COLUMNS}`);
  if (result.error?.code === UNDEFINED_COLUMN) {
    result = await read(BASE_COLUMNS);
  }
  if (result.error) throw result.error;

  return result.data as Record<string, unknown> | null;
}

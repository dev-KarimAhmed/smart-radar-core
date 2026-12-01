import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getServerSupabaseAdmin } from './auth-guard-clients';
import { extractBearerToken } from './auth-guard-requests';
import { extractJwtSessionId, isSessionSuperseded } from './auth-guard-session';

export interface VerifiedCallerUser {
  id: string;
  role: string;
  status: string;
  email: string | null;
  phone: string | null;
  fullName: string | null;
  serialId: string | null;
  allowedSectors: string[] | null;
  rankAuditLog: string[] | null;
  rawUser: User;
  profile: Record<string, unknown>;
  token: string;
  sessionId: string | null;
}

export function isTransientAuthNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; status?: unknown; code?: unknown; message?: unknown; cause?: unknown };
  const name = String(err.name || '');
  const status = typeof err.status === 'number' ? err.status : null;
  const msg = String(err.message || '').toLowerCase();
  const causeCode = String((err.cause as { code?: unknown } | undefined)?.code || err.code || '').toUpperCase();

  if (name === 'AuthRetryableFetchError') return true;
  if (status === 0 || (status !== null && status >= 500)) return true;
  if (
    causeCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    causeCode === 'ETIMEDOUT' ||
    causeCode === 'ECONNRESET' ||
    causeCode === 'ECONNREFUSED' ||
    causeCode === 'ENOTFOUND'
  ) {
    return true;
  }
  return msg.includes('fetch failed') || msg.includes('timeout') || msg.includes('network');
}

export type VerifiedUserResult =
  | { status: 'ok'; user: VerifiedCallerUser }
  | { status: 'unauthorized' }
  | { status: 'transient_error' };

export async function getVerifiedUserResult(
  req: { headers: Headers | Record<string, unknown> },
  options: { allowSuspended?: boolean } = {},
): Promise<VerifiedUserResult> {
  const token = extractBearerToken(req);
  if (!token) return { status: 'unauthorized' };

  let adminClient: SupabaseClient;
  try {
    adminClient = getServerSupabaseAdmin();
  } catch {
    return { status: 'transient_error' };
  }

  let userData: { user: User | null } | null = null;
  let authError: unknown = null;
  try {
    const res = await adminClient.auth.getUser(token);
    userData = res.data;
    authError = res.error;
  } catch (err) {
    return isTransientAuthNetworkError(err) ? { status: 'transient_error' } : { status: 'unauthorized' };
  }

  if (authError) {
    return isTransientAuthNetworkError(authError) ? { status: 'transient_error' } : { status: 'unauthorized' };
  }
  if (!userData?.user) return { status: 'unauthorized' };

  const sessionId = extractJwtSessionId(token);
  if (isSessionSuperseded(userData.user, sessionId)) {
    return { status: 'unauthorized' };
  }

  const { data: profile, error: profileError } = await adminClient
    .from('profiles')
    .select('id, role, status, full_name, phone, email, serial_id, allowed_sectors, rank_audit_log')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (profileError) {
    return isTransientAuthNetworkError(profileError) ? { status: 'transient_error' } : { status: 'unauthorized' };
  }
  if (!profile) return { status: 'unauthorized' };

  const role = String(profile.role || '').toUpperCase();
  const status = String(profile.status || 'ACTIVE').toUpperCase();
  if (status === 'BANNED') return { status: 'unauthorized' };
  if (status === 'SUSPENDED' && !options.allowSuspended) return { status: 'unauthorized' };

  return {
    status: 'ok',
    user: {
      id: userData.user.id,
      role,
      status,
      email: (profile.email as string | null) ?? userData.user.email ?? null,
      phone: (profile.phone as string | null) ?? userData.user.phone ?? null,
      fullName: (profile.full_name as string | null) ?? null,
      serialId: (profile.serial_id as string | null) ?? null,
      allowedSectors: Array.isArray(profile.allowed_sectors) ? (profile.allowed_sectors as string[]) : null,
      rankAuditLog: Array.isArray(profile.rank_audit_log) ? (profile.rank_audit_log as string[]) : null,
      rawUser: userData.user,
      profile: profile as Record<string, unknown>,
      token,
      sessionId,
    },
  };
}

export async function getVerifiedUser(
  req: { headers: Headers | Record<string, unknown> },
  options: { allowSuspended?: boolean } = {},
): Promise<VerifiedCallerUser | null> {
  const result = await getVerifiedUserResult(req, options);
  return result.status === 'ok' ? result.user : null;
}

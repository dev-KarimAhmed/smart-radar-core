import { supabaseAdmin } from './supabase-admin';
import { extractJwtSessionId, isSessionSuperseded } from '@/shared/server/auth-guard/auth-guard-session';

export type AdminRank = 'GENERAL_ADMIN' | 'ASSISTANT_ADMIN';

export const PRIMARY_SOVEREIGN_ADMIN_ID = '70b4a26f-10ac-4888-8df6-c3a5ad824b8a';
export const PRIMARY_SOVEREIGN_ADMIN_PHONE = '+201551981922';

import { hasAdminSectorAccess } from '@/features/admin/lib/admin-permissions';

export {
  ADMIN_SECTORS,
  ALL_SECTOR_IDS,
  ALL_SUB_PERMISSION_IDS,
  UNRESTRICTED_GEO_SCOPE,
  getAdminAllowedPermissions,
  getAdminAllowedSectors,
  getAdminGeoScope,
  hasAdminPermission,
  hasAdminSectorAccess,
  isEntityWithinGeoScope,
  isGeoScopeRestricted,
  type AdminGeoScope,
  type AdminSectorId,
} from '@/features/admin/lib/admin-permissions';

// Rank must not depend on profiles.phone: the account owner can edit that column themselves.
export function getAdminRank(admin: any): AdminRank {
  if (!admin) return 'ASSISTANT_ADMIN';

  if (
    admin.id === PRIMARY_SOVEREIGN_ADMIN_ID ||
    (process.env.NODE_ENV !== 'production' && admin.id === 'dev-admin-001')
  ) {
    return 'GENERAL_ADMIN';
  }

  if (admin.admin_rank === 'GENERAL_ADMIN') return 'GENERAL_ADMIN';
  if (admin.admin_rank === 'ASSISTANT_ADMIN') return 'ASSISTANT_ADMIN';

  const auditLog = admin.rank_audit_log;
  if (Array.isArray(auditLog)) {
    if (auditLog.includes('RANK_GENERAL_ADMIN')) return 'GENERAL_ADMIN';
    if (auditLog.includes('RANK_ASSISTANT_ADMIN')) return 'ASSISTANT_ADMIN';
  }

  return 'ASSISTANT_ADMIN';
}

/** Quick FAQ, AI knowledge and AI limits share one admin tab, shown to these two sectors. */
export async function verifyAssistantContentAdmin(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) return null;
  return hasAdminSectorAccess(admin, 'riders') || hasAdminSectorAccess(admin, 'captains') ? admin : null;
}

/** For screens that only the general admin can open. */
export async function verifyGeneralAdminCaller(req: Request) {
  const admin = await verifyAdminCaller(req);
  return admin && getAdminRank(admin) === 'GENERAL_ADMIN' ? admin : null;
}

interface CachedAdmin {
  admin: any;
  expiresAt: number;
}

const adminCache = new Map<string, CachedAdmin>();

export function invalidateAdminCache(adminId?: string) {
  if (!adminId) {
    adminCache.clear();
    return;
  }
  for (const [key, cached] of adminCache.entries()) {
    if (cached?.admin?.id === adminId || key === adminId) {
      adminCache.delete(key);
    }
  }
}

async function resolveDevFallbackAdmin() {
  const cachedDev = adminCache.get('__dev_admin__');
  if (cachedDev && cachedDev.expiresAt > Date.now()) {
    return cachedDev.admin;
  }

  try {
    const { data: defaultAdmin } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('role', 'ADMIN')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (defaultAdmin) {
      adminCache.set('__dev_admin__', { admin: defaultAdmin, expiresAt: Date.now() + 60_000 });
      return defaultAdmin;
    }
  } catch (err) {
    console.warn('[Admin Verifier] Dev default admin fetch error:', err);
  }

  return { id: 'dev-admin-001', role: 'ADMIN', full_name: 'مشرف التطوير' };
}

export async function verifyAdminCaller(req: Request) {
  const isDev = process.env.NODE_ENV !== 'production';
  const authHeader = req.headers.get('authorization') || '';
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
  const bearerToken = bearerMatch?.[1]?.trim() || '';
  const adminIdHeader = (req.headers.get('x-admin-id') || '').trim();

  // Development-only shortcut when no real Bearer JWT is supplied
  if (isDev && !bearerToken && (!adminIdHeader || adminIdHeader === 'dev-admin-001' || adminIdHeader.startsWith('dev-'))) {
    return resolveDevFallbackAdmin();
  }

  const token = bearerToken || (isDev ? adminIdHeader : '');
  if (!token) return null;

  // In development only, allow bare UUID lookup when explicit x-admin-id is used without Bearer JWT
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token);
  if (isDev && !bearerToken && isUuid) {
    try {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', token)
        .maybeSingle();
      if (profile && String(profile.role).toUpperCase() === 'ADMIN') {
        return profile;
      }
    } catch {}
    return null;
  }

  const cached = adminCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.admin;
  }

  if (token.length <= 20) {
    return isDev ? resolveDevFallbackAdmin() : null;
  }

  // Authoritative cryptographic verification via Supabase Auth (never decode unsigned JWTs)
  try {
    const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
    const authPromise = supabaseAdmin.auth.getUser(token).then(({ data, error }) => {
      if (error || !data?.user) return null;
      return data.user;
    });

    const user = await Promise.race([authPromise, timeoutPromise]);
    if (!user) return null;

    const tokenSessionId = extractJwtSessionId(token);
    if (isSessionSuperseded(user, tokenSessionId)) {
      return null;
    }

    // Authoritative role & status MUST come from server-managed public.profiles, never user_metadata
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || String(profile.role || '').toUpperCase() !== 'ADMIN') {
      return null;
    }

    const status = String(profile.status || 'ACTIVE').toUpperCase();
    if (status === 'BANNED' || status === 'SUSPENDED') {
      return null;
    }

    adminCache.set(token, { admin: profile, expiresAt: Date.now() + 60_000 });
    return profile;
  } catch (err) {
    console.warn('[Admin Verifier] Verification error:', err);
  }

  return isDev && !bearerToken ? resolveDevFallbackAdmin() : null;
}

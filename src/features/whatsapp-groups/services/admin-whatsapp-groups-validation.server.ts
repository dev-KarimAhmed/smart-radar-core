import { NextResponse } from 'next/server';
import { hasSupabaseServiceRoleKey, supabaseAdmin } from '@/lib/supabase-admin';
import { hasAdminSectorAccess, verifyAdminCaller } from '@/lib/admin-auth-verifier';
import type {
  AdminCaptainLookupItem, AdminWhatsAppGroupLinkItem, AdminWhatsAppGroupsSummary,
} from '../contract';
import {
  buildZoneGroupItemsAndSummary, type GroupMembershipRoleRow, type GroupZoneAnalyticsBundle,
} from './admin-whatsapp-groups-analytics.server';

export type AdminWhatsAppGroupsDbClient = typeof supabaseAdmin;

export interface ProfileRowInput {
  id: string;
  full_name?: string | null;
  phone?: string | null;
  role?: string | null;
  status?: string | null;
  rank_audit_log?: unknown;
  governorate_id?: number | null;
  district_id?: number | null;
  governorate?: string | null;
  district?: string | null;
}

export interface GroupLinkRowInput {
  id: string; group_code: string; group_name: string; leader_captain_id: string;
  status: string; owner_unlinked_at?: string | null; created_at: string; updated_at: string;
}

export interface TimeCounterRowInput {
  group_id: string; total_qualified_seconds: number | null;
  qualified_trips_count: number | null; updated_at?: string | null;
}

export function isEligibleCaptainProfile(profile: {
  role?: string | null;
  status?: string | null;
  rank_audit_log?: unknown;
}): boolean {
  const role = String(profile.role || '').trim().toUpperCase();
  const status = String(profile.status || 'ACTIVE').trim().toUpperCase();
  const auditLog = Array.isArray(profile.rank_audit_log) ? profile.rank_audit_log : [];
  if (role !== 'CAPTAIN' && role !== 'DRIVER') return false;
  if (status === 'BANNED' || status === 'SUSPENDED') return false;
  if (auditLog.includes('ACCOUNT_SUSPENDED')) return false;
  return true;
}

export function normalizeCaptainItem(profile: ProfileRowInput): AdminCaptainLookupItem {
  return {
    id: profile.id,
    fullName: String(profile.full_name || '').trim() || 'Captain',
    phone: String(profile.phone || '').trim(),
    role: String(profile.role || 'CAPTAIN').trim().toUpperCase(),
    status: String(profile.status || 'ACTIVE').trim().toUpperCase(),
    governorateId: profile.governorate_id != null ? Number(profile.governorate_id) : null,
    districtId: profile.district_id != null ? Number(profile.district_id) : null,
    governorateName: String(profile.governorate || '').trim(),
    districtName: String(profile.district || '').trim(),
    isRestricted: !isEligibleCaptainProfile(profile),
  };
}

export const ADMIN_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, private',
} as const;

export function jsonError(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status, headers: ADMIN_NO_STORE_HEADERS });
}

export async function authorizeWhatsAppGroupsAdmin(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) {
    return { admin: null, errorResponse: jsonError('Unauthorized: Admin privileges required', 401) };
  }
  if (!hasAdminSectorAccess(admin, 'whatsapp_groups')) {
    return { admin: null, errorResponse: jsonError('Forbidden: Missing whatsapp_groups sector access', 403) };
  }
  return { admin, errorResponse: null };
}

export function shouldUseDevAnonFallback(admin: { id?: string | null } | null): boolean {
  return process.env.NODE_ENV !== 'production' && !hasSupabaseServiceRoleKey && admin?.id === 'dev-admin-001';
}

const ADMIN_QUERY_PAGE_SIZE = 1000;
const ADMIN_QUERY_MAX_PAGES = 50;

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export async function fetchAllCaptainProfiles(
  allowDevAnonFallback = false,
  db: AdminWhatsAppGroupsDbClient = supabaseAdmin,
): Promise<ProfileRowInput[]> {
  const rows: ProfileRowInput[] = [];
  for (let page = 0; page < ADMIN_QUERY_MAX_PAGES; page += 1) {
    const from = page * ADMIN_QUERY_PAGE_SIZE;
    const to = from + ADMIN_QUERY_PAGE_SIZE - 1;
    const { data, error } = await db
      .from('profiles')
      .select('id, full_name, phone, role, status, rank_audit_log, governorate_id, district_id')
      .eq('role', 'CAPTAIN')
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to);
    if (error) {
      if (allowDevAnonFallback && String(error.code || '') === '42501') return [];
      throw error;
    }
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < ADMIN_QUERY_PAGE_SIZE) break;
  }
  return rows;
}

export function isMissingWhatsAppGroupTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; message?: unknown };
  const code = String(err.code || '').toUpperCase();
  const message = String(err.message || '').toLowerCase();
  return code === 'PGRST205' || code === '42P01' || message.includes('schema cache') || message.includes('does not exist');
}

export async function fetchAllGroupMemberships(
  db: AdminWhatsAppGroupsDbClient = supabaseAdmin,
  allowDevAnonFallback = false,
): Promise<{ rows: GroupMembershipRoleRow[]; missingTable: boolean; truncated: boolean }> {
  const rows: GroupMembershipRoleRow[] = [];
  let truncated = false;
  for (let page = 0; page < ADMIN_QUERY_MAX_PAGES; page += 1) {
    const from = page * ADMIN_QUERY_PAGE_SIZE;
    const to = from + ADMIN_QUERY_PAGE_SIZE - 1;
    const { data, error } = await db
      .from('whatsapp_group_memberships')
      .select('group_id, user_role')
      .order('user_id', { ascending: true })
      .range(from, to);
    if (error) {
      if (isMissingWhatsAppGroupTableError(error)) return { rows: [], missingTable: true, truncated: false };
      if (allowDevAnonFallback && String(error.code || '') === '42501') return { rows: [], missingTable: false, truncated: false };
      throw error;
    }
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < ADMIN_QUERY_PAGE_SIZE) break;
    if (page === ADMIN_QUERY_MAX_PAGES - 1) truncated = true;
  }
  return { rows, missingTable: false, truncated };
}

export async function fetchAllGroupLinks(
  db: AdminWhatsAppGroupsDbClient = supabaseAdmin,
): Promise<{ rows: GroupLinkRowInput[]; missingTable: boolean }> {
  const rows: GroupLinkRowInput[] = [];
  let includeUnlinkedCol = true;
  for (let page = 0; page < ADMIN_QUERY_MAX_PAGES; page += 1) {
    const from = page * ADMIN_QUERY_PAGE_SIZE;
    const to = from + ADMIN_QUERY_PAGE_SIZE - 1;
    const cols = includeUnlinkedCol
      ? 'id, group_code, group_name, leader_captain_id, status, owner_unlinked_at, created_at, updated_at'
      : 'id, group_code, group_name, leader_captain_id, status, created_at, updated_at';
    const { data, error } = await db
      .from('whatsapp_group_links').select(cols)
      .order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
    if (error) {
      if (includeUnlinkedCol && (String(error.code || '') === '42703' || String(error.code || '') === 'PGRST204')) {
        includeUnlinkedCol = false; page -= 1; continue;
      }
      if (isMissingWhatsAppGroupTableError(error)) return { rows: [], missingTable: true };
      throw error;
    }
    const batch = (data || []) as unknown as GroupLinkRowInput[];
    rows.push(...batch);
    if (batch.length < ADMIN_QUERY_PAGE_SIZE) break;
  }
  return { rows, missingTable: false };
}

export async function fetchAllTimeCounters(
  db: AdminWhatsAppGroupsDbClient = supabaseAdmin,
): Promise<{ rows: TimeCounterRowInput[]; missingTable: boolean }> {
  const rows: TimeCounterRowInput[] = [];
  for (let page = 0; page < ADMIN_QUERY_MAX_PAGES; page += 1) {
    const from = page * ADMIN_QUERY_PAGE_SIZE;
    const to = from + ADMIN_QUERY_PAGE_SIZE - 1;
    const { data, error } = await db
      .from('whatsapp_group_time_counters')
      .select('group_id, total_qualified_seconds, qualified_trips_count, updated_at')
      .order('group_id', { ascending: true })
      .range(from, to);
    if (error) {
      if (isMissingWhatsAppGroupTableError(error)) return { rows: [], missingTable: true };
      throw error;
    }
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < ADMIN_QUERY_PAGE_SIZE) break;
  }
  return { rows, missingTable: false };
}

export function filterEligibleCaptains(profiles: ProfileRowInput[]): AdminCaptainLookupItem[] {
  return profiles.filter(isEligibleCaptainProfile).map(normalizeCaptainItem);
}

export async function resolveLeaderMap(
  links: GroupLinkRowInput[],
  captainProfiles: ProfileRowInput[],
  db: AdminWhatsAppGroupsDbClient = supabaseAdmin,
  allowDevAnonFallback = false,
): Promise<Map<string, AdminCaptainLookupItem>> {
  const leaderMap = new Map<string, AdminCaptainLookupItem>();
  for (const cap of captainProfiles) leaderMap.set(cap.id, normalizeCaptainItem(cap));

  const leaderIds = Array.from(new Set(links.map((row) => row.leader_captain_id).filter(Boolean)));
  const missingLeaderIds = leaderIds.filter((id) => !leaderMap.has(id));
  if (missingLeaderIds.length > 0) {
    const { data: extraLeaders, error: extraErr } = await db
      .from('profiles')
      .select('id, full_name, phone, role, status, rank_audit_log, governorate_id, district_id')
      .in('id', missingLeaderIds);
    if (extraErr) {
      if (!(allowDevAnonFallback && String(extraErr.code || '') === '42501')) {
        console.warn('[Admin WhatsApp Groups] resolveLeaderMap warning:', extraErr.code || 'UNKNOWN');
      }
      return leaderMap;
    }
    for (const leader of extraLeaders || []) leaderMap.set(leader.id, normalizeCaptainItem(leader));
  }
  return leaderMap;
}

export function buildGroupItemsAndSummary(
  links: GroupLinkRowInput[], counters: TimeCounterRowInput[], memberships: GroupMembershipRoleRow[],
  leaderMap: Map<string, AdminCaptainLookupItem>, analytics?: GroupZoneAnalyticsBundle,
): { groups: AdminWhatsAppGroupLinkItem[]; summary: AdminWhatsAppGroupsSummary } {
  return buildZoneGroupItemsAndSummary(links, counters, memberships, leaderMap, analytics);
}

import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import {
  WHATSAPP_GROUP_CODE_REGEX,
  WHATSAPP_GROUP_UUID_REGEX,
} from '../constants';
import type { AdminWhatsAppGroupLinkItem } from '../contract';
import {
  ADMIN_NO_STORE_HEADERS,
  type AdminWhatsAppGroupsDbClient,
  authorizeWhatsAppGroupsAdmin,
  buildGroupItemsAndSummary,
  escapeLikePattern,
  fetchAllCaptainProfiles,
  fetchAllGroupLinks,
  fetchAllGroupMemberships,
  fetchAllTimeCounters,
  filterEligibleCaptains,
  isEligibleCaptainProfile,
  isMissingWhatsAppGroupTableError,
  jsonError,
  normalizeCaptainItem,
  resolveLeaderMap,
  shouldUseDevAnonFallback,
} from './admin-whatsapp-groups-validation.server';
import { fetchGroupZoneAnalytics, resolveLeaderZoneNames } from './admin-whatsapp-groups-analytics.server';
import { handleUnlinkAdminWhatsAppGroupOwner } from './admin-whatsapp-groups-unlink.server';

export interface AdminWhatsAppGroupsServerDeps {
  db?: AdminWhatsAppGroupsDbClient;
  authorize?: typeof authorizeWhatsAppGroupsAdmin;
}

export async function handleGetAdminWhatsAppGroups(
  req: Request,
  deps?: AdminWhatsAppGroupsServerDeps,
) {
  const db = deps?.db ?? supabaseAdmin;
  const authorize = deps?.authorize ?? authorizeWhatsAppGroupsAdmin;
  const { admin, errorResponse } = await authorize(req);
  if (errorResponse) return errorResponse;

  const allowDevAnonFallback = shouldUseDevAnonFallback(admin);

  try {
    const [rawCaptains, linksRes, countersRes, membershipsRes, analytics] = await Promise.all([
      fetchAllCaptainProfiles(allowDevAnonFallback, db),
      fetchAllGroupLinks(db),
      fetchAllTimeCounters(db),
      fetchAllGroupMemberships(db, allowDevAnonFallback),
      fetchGroupZoneAnalytics(db, allowDevAnonFallback),
    ]);

    const schemaReady = !linksRes.missingTable && !countersRes.missingTable && !membershipsRes.missingTable;
    const eligibleCaptains = filterEligibleCaptains(rawCaptains);
    const leaderMap = await resolveLeaderMap(linksRes.rows, rawCaptains, db, allowDevAnonFallback);
    const { groups, summary } = buildGroupItemsAndSummary(
      linksRes.rows,
      countersRes.rows,
      membershipsRes.rows,
      leaderMap,
      analytics,
    );

    return NextResponse.json(
      { success: true, schemaReady, monthlySchemaReady: analytics.monthlySchemaReady !== false, activityTruncated: Boolean(analytics.activityTruncated), membersTruncated: membershipsRes.truncated, periodMonth: analytics.periodMonth, groups, captains: eligibleCaptains, summary, geoOptions: analytics.geoOptions },
      { headers: ADMIN_NO_STORE_HEADERS },
    );
  } catch (err: unknown) {
    console.error('[Admin WhatsApp Groups API] GET error:', err);
    return jsonError('Failed to load WhatsApp group links', 500);
  }
}

function postError(error: string, status: number, errorCode: string) {
  return NextResponse.json({ success: false, error, errorCode }, { status, headers: ADMIN_NO_STORE_HEADERS });
}

export async function handlePostAdminWhatsAppGroups(
  req: Request,
  deps?: AdminWhatsAppGroupsServerDeps,
) {
  const db = deps?.db ?? supabaseAdmin;
  const authorize = deps?.authorize ?? authorizeWhatsAppGroupsAdmin;
  const { admin, errorResponse } = await authorize(req);
  if (errorResponse) return errorResponse;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return postError('Invalid request payload', 400, 'INVALID_PAYLOAD');

    const groupName = String(body.groupName || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
    const rawCode = String(body.groupCode || '').trim();
    const leaderCaptainId = String(body.leaderCaptainId || '').trim();

    if (groupName.length < 2 || groupName.length > 120) return postError('Group name must be between 2 and 120 characters', 400, 'INVALID_GROUP_NAME');
    if (!WHATSAPP_GROUP_UUID_REGEX.test(leaderCaptainId)) return postError('Valid leaderCaptainId UUID is required', 400, 'INVALID_CAPTAIN_ID');

    const groupCode = rawCode || `WA-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    if (!WHATSAPP_GROUP_CODE_REGEX.test(groupCode)) return postError('Group code must be 4-64 alphanumeric, underscore, or hyphen characters', 400, 'INVALID_GROUP_CODE');

    const { data: leaderProfile, error: leaderErr } = await db
      .from('profiles')
      .select('id, full_name, phone, role, status, rank_audit_log, governorate_id, district_id')
      .eq('id', leaderCaptainId)
      .maybeSingle();

    if (leaderErr) throw leaderErr;
    if (!leaderProfile) return postError('Selected captain was not found', 404, 'CAPTAIN_NOT_FOUND');
    if (!isEligibleCaptainProfile(leaderProfile)) return postError('Selected profile is not an active non-restricted captain', 400, 'CAPTAIN_INELIGIBLE');

    if (rawCode) {
      const { data: duplicateRows, error: dupErr } = await db
        .from('whatsapp_group_links')
        .select('id, group_code')
        .ilike('group_code', escapeLikePattern(groupCode))
        .limit(5);
      if (dupErr) {
        if (isMissingWhatsAppGroupTableError(dupErr)) return postError('WhatsApp group schema migration is not applied yet', 503, 'SCHEMA_NOT_READY');
        throw dupErr;
      }
      if ((duplicateRows || []).some((row) => String(row.group_code || '').toLowerCase() === groupCode.toLowerCase())) {
        return postError('Group code is already registered', 409, 'DUPLICATE_CODE');
      }
    }

    const { data: inserted, error: insertErr } = await db
      .from('whatsapp_group_links')
      .insert({ group_code: groupCode, group_name: groupName, leader_captain_id: leaderCaptainId, status: 'ACTIVE' })
      .select('id, group_code, group_name, leader_captain_id, status, created_at, updated_at')
      .single();

    if (insertErr) {
      if (isMissingWhatsAppGroupTableError(insertErr)) return postError('WhatsApp group schema migration is not applied yet', 503, 'SCHEMA_NOT_READY');
      if (insertErr.code === '23505') return postError('Group code is already registered', 409, 'DUPLICATE_CODE');
      throw insertErr;
    }

    const leader = normalizeCaptainItem(leaderProfile);
    const zoneNames = leader.governorateId != null || leader.districtId != null
      ? await resolveLeaderZoneNames(db, leader.governorateId, leader.districtId)
      : { governorateName: '', districtName: '' };
    let initialLeaderMembershipCount = 0;
    try {
      const { data: leaderMembership } = await db
        .from('whatsapp_group_memberships')
        .select('user_id')
        .eq('group_id', inserted.id)
        .eq('user_id', inserted.leader_captain_id)
        .maybeSingle();
      if (leaderMembership?.user_id) initialLeaderMembershipCount = 1;
    } catch {
      initialLeaderMembershipCount = 0;
    }
    const group: AdminWhatsAppGroupLinkItem = {
      id: inserted.id, groupCode: inserted.group_code, groupName: inserted.group_name,
      status: inserted.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
      leaderCaptainId: inserted.leader_captain_id, leaderFullName: leader.fullName,
      leaderPhone: leader.phone, leaderRole: leader.role, leaderStatus: leader.status,
      governorateId: leader.governorateId ?? null, governorateName: zoneNames.governorateName || leader.governorateName || '',
      districtId: leader.districtId ?? null, districtName: zoneNames.districtName || leader.districtName || '',
      activeMembersCount: initialLeaderMembershipCount, captainsCount: initialLeaderMembershipCount, ridersCount: 0, activeCaptainsCount: 0, activeRidersCount: 0,
      totalQualifiedSeconds: 0, currentMonthQualifiedSeconds: 0, currentMonthQualifiedTrips: 0,
      qualifiedTripsCount: 0, lastQualifiedAt: null, createdAt: inserted.created_at, updatedAt: inserted.updated_at,
    };

    console.info('[Admin WhatsApp Groups API] link_created:', { adminId: admin?.id ?? 'unknown', groupId: inserted.id, status: group.status });
    return NextResponse.json({ success: true, group }, { status: 201, headers: ADMIN_NO_STORE_HEADERS });
  } catch (err: unknown) {
    console.error('[Admin WhatsApp Groups API] POST error:', err);
    return jsonError('Failed to create WhatsApp group link', 500);
  }
}

export async function handlePatchAdminWhatsAppGroups(
  req: Request,
  deps?: AdminWhatsAppGroupsServerDeps,
) {
  const db = deps?.db ?? supabaseAdmin;
  const authorize = deps?.authorize ?? authorizeWhatsAppGroupsAdmin;
  const { admin, errorResponse } = await authorize(req);
  if (errorResponse) return errorResponse;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return jsonError('Invalid request payload', 400);

    if (String((body as Record<string, unknown>).action || '').trim().toUpperCase() === 'UNLINK_OWNER') {
      return await handleUnlinkAdminWhatsAppGroupOwner(db, admin, body as Record<string, unknown>);
    }

    const id = String(body.id || '').trim();
    const nextStatus = String(body.status || '').trim().toUpperCase();
    if (!WHATSAPP_GROUP_UUID_REGEX.test(id)) return jsonError('Valid group id UUID is required', 400);
    if (nextStatus !== 'ACTIVE' && nextStatus !== 'INACTIVE') return jsonError('Status must be ACTIVE or INACTIVE', 400);

    let { data: existing, error: fetchErr } = await db
      .from('whatsapp_group_links').select('id, leader_captain_id, status, owner_unlinked_at').eq('id', id).maybeSingle();
    if (fetchErr && (String(fetchErr.code || '') === '42703' || String(fetchErr.code || '') === 'PGRST204')) {
      const fallback = await db.from('whatsapp_group_links').select('id, leader_captain_id, status').eq('id', id).maybeSingle();
      existing = fallback.data ? { ...fallback.data, owner_unlinked_at: null } : null;
      fetchErr = fallback.error;
    }

    if (fetchErr) {
      if (isMissingWhatsAppGroupTableError(fetchErr)) return postError('WhatsApp group schema migration is not applied yet', 503, 'SCHEMA_NOT_READY');
      throw fetchErr;
    }
    if (!existing) return postError('Group link not found', 404, 'GROUP_NOT_FOUND');
    if (existing.owner_unlinked_at) return postError('Group link owner has been unlinked', 409, 'OWNER_UNLINKED');

    const currentStatus = String(existing.status || '').trim().toUpperCase();
    if (currentStatus === nextStatus) {
      return NextResponse.json({ success: true, unchanged: true, group: existing }, { headers: ADMIN_NO_STORE_HEADERS });
    }

    if (nextStatus === 'ACTIVE') {
      const { data: leaderProfile, error: leaderErr } = await db
        .from('profiles').select('id, role, status, rank_audit_log').eq('id', existing.leader_captain_id).maybeSingle();
      if (leaderErr) throw leaderErr;
      if (!leaderProfile || !isEligibleCaptainProfile(leaderProfile)) {
        return postError('Selected profile is not an active non-restricted captain', 400, 'CAPTAIN_INELIGIBLE');
      }
    }

    const { data: updated, error: updateErr } = await db
      .from('whatsapp_group_links')
      .update({ status: nextStatus, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id, group_code, group_name, leader_captain_id, status, created_at, updated_at')
      .single();

    if (updateErr) {
      if (isMissingWhatsAppGroupTableError(updateErr)) return postError('WhatsApp group schema migration is not applied yet', 503, 'SCHEMA_NOT_READY');
      throw updateErr;
    }

    console.info('[Admin WhatsApp Groups API] status_changed:', { adminId: admin?.id ?? 'unknown', groupId: id, from: currentStatus, to: nextStatus });
    return NextResponse.json({ success: true, group: updated }, { headers: ADMIN_NO_STORE_HEADERS });
  } catch (err: unknown) {
    console.error('[Admin WhatsApp Groups API] PATCH error:', err);
    return jsonError('Failed to update WhatsApp group link status', 500);
  }
}

import { formatUtcPeriodMonth } from './whatsapp-group-qualified-minutes';
import { computeWhatsAppGroupsSummary } from './whatsapp-group-zone-sorting';
import type {
  AdminCaptainLookupItem, AdminWhatsAppGeoOptions, AdminWhatsAppGroupLinkItem,
  AdminWhatsAppGroupsSummary, WhatsAppGroupLinkStatus,
} from '../contract';
import type {
  AdminWhatsAppGroupsDbClient, GroupLinkRowInput, TimeCounterRowInput,
} from './admin-whatsapp-groups-validation.server';
import { isMissingWhatsAppGroupTableError } from './admin-whatsapp-groups-validation.server';

const ANALYTICS_PAGE_SIZE = 1000;
const ANALYTICS_MAX_PAGES = 50;

export interface GroupMembershipRoleRow {
  group_id: string;
  user_role?: string | null;
}

export interface GroupTripActivityAggregate {
  activeCaptainsCount: number;
  activeRidersCount: number;
}

export interface GroupZoneAnalyticsBundle {
  governorateNames: Map<number, string>;
  districtNames: Map<number, string>;
  monthlySecondsMap: Map<string, number>;
  monthlyTripsMap?: Map<string, number>;
  monthlySchemaReady?: boolean;
  activityTruncated?: boolean;
  periodMonth?: string;
  tripActivityMap: Map<string, GroupTripActivityAggregate>;
  uniqueActiveCaptains?: number;
  uniqueActiveRiders?: number;
  geoOptions: AdminWhatsAppGeoOptions;
}

function toSafeNonNegInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function isIgnorableLookupError(error: unknown, allowDevAnonFallback: boolean): boolean {
  if (isMissingWhatsAppGroupTableError(error)) return true;
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code || '');
  return allowDevAnonFallback && code === '42501';
}

async function fetchTripActivityCounts(
  db: AdminWhatsAppGroupsDbClient,
  allowDevAnonFallback: boolean,
): Promise<{ counts: Map<string, GroupTripActivityAggregate>; uniqueCaptains: number; uniqueRiders: number; truncated: boolean }> {
  const sets = new Map<string, { captains: Set<string>; riders: Set<string> }>();
  const globalCaptains = new Set<string>();
  const globalRiders = new Set<string>();
  let truncated = false;
  for (let page = 0; page < ANALYTICS_MAX_PAGES; page += 1) {
    const from = page * ANALYTICS_PAGE_SIZE;
    const to = from + ANALYTICS_PAGE_SIZE - 1;
    const { data, error } = await db
      .from('whatsapp_group_trip_dedup')
      .select('group_id, captain_id, rider_id, qualified_seconds')
      .gt('qualified_seconds', 0)
      .order('trip_id', { ascending: true })
      .range(from, to);
    if (error) {
      if (isIgnorableLookupError(error, allowDevAnonFallback)) return { counts: new Map(), uniqueCaptains: 0, uniqueRiders: 0, truncated: false };
      throw error;
    }
    const batch = data || [];
    for (const row of batch) {
      if (!row.group_id) continue;
      let bucket = sets.get(row.group_id);
      if (!bucket) { bucket = { captains: new Set<string>(), riders: new Set<string>() }; sets.set(row.group_id, bucket); }
      if (row.captain_id) { bucket.captains.add(row.captain_id); globalCaptains.add(row.captain_id); }
      if (row.rider_id) { bucket.riders.add(row.rider_id); globalRiders.add(row.rider_id); }
    }
    if (batch.length < ANALYTICS_PAGE_SIZE) break;
    if (page === ANALYTICS_MAX_PAGES - 1) truncated = true;
  }
  const counts = new Map<string, GroupTripActivityAggregate>();
  for (const [groupId, bucket] of sets.entries()) {
    counts.set(groupId, { activeCaptainsCount: bucket.captains.size, activeRidersCount: bucket.riders.size });
  }
  return { counts, uniqueCaptains: globalCaptains.size, uniqueRiders: globalRiders.size, truncated };
}

async function fetchMonthlyCounterSeconds(
  db: AdminWhatsAppGroupsDbClient,
  periodMonth: string,
  allowDevAnonFallback: boolean,
): Promise<{ secondsMap: Map<string, number>; tripsMap: Map<string, number>; missingTable: boolean }> {
  const secondsMap = new Map<string, number>();
  const tripsMap = new Map<string, number>();
  for (let page = 0; page < ANALYTICS_MAX_PAGES; page += 1) {
    const from = page * ANALYTICS_PAGE_SIZE;
    const to = from + ANALYTICS_PAGE_SIZE - 1;
    const { data, error } = await db
      .from('whatsapp_group_monthly_counters')
      .select('group_id, total_qualified_seconds, qualified_trips_count')
      .eq('period_month', periodMonth)
      .order('group_id', { ascending: true })
      .range(from, to);
    if (error) {
      if (isMissingWhatsAppGroupTableError(error)) return { secondsMap: new Map(), tripsMap: new Map(), missingTable: true };
      if (isIgnorableLookupError(error, allowDevAnonFallback)) return { secondsMap: new Map(), tripsMap: new Map(), missingTable: false };
      throw error;
    }
    const batch = data || [];
    for (const m of batch) {
      if (!m.group_id) continue;
      secondsMap.set(m.group_id, toSafeNonNegInt(m.total_qualified_seconds));
      tripsMap.set(m.group_id, toSafeNonNegInt(m.qualified_trips_count));
    }
    if (batch.length < ANALYTICS_PAGE_SIZE) break;
  }
  return { secondsMap, tripsMap, missingTable: false };
}

export async function resolveLeaderZoneNames(
  db: AdminWhatsAppGroupsDbClient,
  governorateId: number | null | undefined,
  districtId: number | null | undefined,
): Promise<{ governorateName: string; districtName: string }> {
  try {
    const [govRes, distRes] = await Promise.all([
      governorateId != null ? db.from('governorates').select('name_ar').eq('id', governorateId).maybeSingle() : Promise.resolve({ data: null, error: null }),
      districtId != null ? db.from('districts').select('name_ar').eq('id', districtId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    ]);
    return {
      governorateName: !govRes.error ? String(govRes.data?.name_ar || '').trim() : '',
      districtName: !distRes.error ? String(distRes.data?.name_ar || '').trim() : '',
    };
  } catch {
    return { governorateName: '', districtName: '' };
  }
}

export async function fetchGroupZoneAnalytics(
  db: AdminWhatsAppGroupsDbClient,
  allowDevAnonFallback = false,
): Promise<GroupZoneAnalyticsBundle> {
  const periodMonth = formatUtcPeriodMonth(new Date().toISOString());

  const [govRes, distRes, monthlyRes, tripActivityRes] = await Promise.all([
    db.from('governorates').select('id, name_ar').order('id', { ascending: true }),
    db.from('districts').select('id, name_ar, governorate_id').order('id', { ascending: true }),
    fetchMonthlyCounterSeconds(db, periodMonth, allowDevAnonFallback),
    fetchTripActivityCounts(db, allowDevAnonFallback),
  ]);

  const govRows = govRes.error && isIgnorableLookupError(govRes.error, allowDevAnonFallback) ? [] : (govRes.data || []);
  const distRows = distRes.error && isIgnorableLookupError(distRes.error, allowDevAnonFallback) ? [] : (distRes.data || []);
  if (govRes.error && !isIgnorableLookupError(govRes.error, allowDevAnonFallback)) throw govRes.error;
  if (distRes.error && !isIgnorableLookupError(distRes.error, allowDevAnonFallback)) throw distRes.error;

  const governorateNames = new Map<number, string>();
  const districtNames = new Map<number, string>();
  for (const g of govRows) if (g.id != null && g.name_ar) governorateNames.set(Number(g.id), String(g.name_ar).trim());
  for (const d of distRows) if (d.id != null && d.name_ar) districtNames.set(Number(d.id), String(d.name_ar).trim());

  return {
    governorateNames,
    districtNames,
    monthlySecondsMap: monthlyRes.secondsMap,
    monthlyTripsMap: monthlyRes.tripsMap,
    monthlySchemaReady: !monthlyRes.missingTable,
    activityTruncated: tripActivityRes.truncated,
    periodMonth,
    tripActivityMap: tripActivityRes.counts,
    uniqueActiveCaptains: tripActivityRes.uniqueCaptains,
    uniqueActiveRiders: tripActivityRes.uniqueRiders,
    geoOptions: {
      governorates: govRows.filter((g) => g.id != null && g.name_ar).map((g) => ({ id: String(g.id), name: String(g.name_ar).trim() })),
      districts: distRows
        .filter((d) => d.id != null && d.name_ar)
        .map((d) => ({ id: String(d.id), name: String(d.name_ar).trim(), governorateId: d.governorate_id != null ? String(d.governorate_id) : undefined })),
    },
  };
}

export function buildZoneGroupItemsAndSummary(
  links: GroupLinkRowInput[],
  counters: TimeCounterRowInput[],
  memberships: GroupMembershipRoleRow[],
  leaderMap: Map<string, AdminCaptainLookupItem>,
  analytics?: GroupZoneAnalyticsBundle,
): { groups: AdminWhatsAppGroupLinkItem[]; summary: AdminWhatsAppGroupsSummary } {
  const counterMap = new Map(
    counters.map((r) => [
      r.group_id,
      {
        totalQualifiedSeconds: toSafeNonNegInt(r.total_qualified_seconds),
        qualifiedTripsCount: toSafeNonNegInt(r.qualified_trips_count),
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : null,
      },
    ]),
  );

  const memberRolesMap = new Map<string, { captains: number; riders: number }>();
  for (const row of memberships) {
    const bucket = memberRolesMap.get(row.group_id) || { captains: 0, riders: 0 };
    const role = String(row.user_role || '').trim().toUpperCase();
    if (role === 'CAPTAIN' || role === 'DRIVER') bucket.captains += 1;
    else if (role === 'RIDER') bucket.riders += 1;
    memberRolesMap.set(row.group_id, bucket);
  }

  const groups: AdminWhatsAppGroupLinkItem[] = links.map((row) => {
    const leader = leaderMap.get(row.leader_captain_id);
    const counter = counterMap.get(row.id) || { totalQualifiedSeconds: 0, qualifiedTripsCount: 0, updatedAt: null };
    const roleCounts = memberRolesMap.get(row.id) || { captains: 0, riders: 0 };
    const activity = analytics?.tripActivityMap.get(row.id) || { activeCaptainsCount: 0, activeRidersCount: 0 };
    const governorateId = leader?.governorateId ?? null;
    const districtId = leader?.districtId ?? null;
    const governorateName = (governorateId !== null ? analytics?.governorateNames.get(governorateId) : undefined) || leader?.governorateName || '';
    const districtName = (districtId !== null ? analytics?.districtNames.get(districtId) : undefined) || leader?.districtName || '';
    const status: WhatsAppGroupLinkStatus = String(row.status || '').trim().toUpperCase() === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';

    return {
      id: row.id, groupCode: row.group_code, groupName: row.group_name, status,
      leaderCaptainId: row.leader_captain_id, leaderFullName: leader?.fullName || 'Captain',
      leaderPhone: leader?.phone || '', leaderRole: leader?.role || 'CAPTAIN',
      leaderStatus: leader?.status || 'ACTIVE', leaderRestricted: Boolean(leader?.isRestricted),
      governorateId, governorateName, districtId, districtName,
      activeMembersCount: roleCounts.captains + roleCounts.riders,
      captainsCount: roleCounts.captains, ridersCount: roleCounts.riders,
      activeCaptainsCount: activity.activeCaptainsCount, activeRidersCount: activity.activeRidersCount,
      totalQualifiedSeconds: counter.totalQualifiedSeconds,
      currentMonthQualifiedSeconds: analytics?.monthlySecondsMap.get(row.id) || 0,
      currentMonthQualifiedTrips: analytics?.monthlyTripsMap?.get(row.id) || 0,
      qualifiedTripsCount: counter.qualifiedTripsCount,
      lastQualifiedAt: counter.totalQualifiedSeconds > 0 ? counter.updatedAt : null,
      ownerUnlinkedAt: typeof row.owner_unlinked_at === 'string' ? row.owner_unlinked_at : null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  });

  const summary = computeWhatsAppGroupsSummary(groups);
  if (typeof analytics?.uniqueActiveCaptains === 'number') summary.totalActiveCaptains = analytics.uniqueActiveCaptains;
  if (typeof analytics?.uniqueActiveRiders === 'number') summary.totalActiveRiders = analytics.uniqueActiveRiders;
  return { groups, summary };
}

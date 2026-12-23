import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { hasAdminSectorAccess, verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { MAX_REWARD_HOUR_RATE, resolveZoneHourRate } from '../reward-math';
import type {
  GroupLinkCaptainDefault, GroupLinkRewardRow, GroupLinkRewardsResponse, ZoneHourRateTables, ZoneProfileRef,
} from '../types';

export type Db = typeof supabaseAdmin;
const NO_STORE = { 'Cache-Control': 'no-store, private' } as const;
const PAGE = 1000;
const MAX_PAGES = 50;
const ID_CHUNK = 150;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LinkRow { id: string; leader_captain_id: string; reward_hour_rate?: number | string | null; disabled_at?: string | null; owner_unlinked_at?: string | null }
interface MemberRow { group_id: string; user_id: string; user_role: string | null; joined_at: string | null }
interface ProfileRow extends ZoneProfileRef { id: string }

function fail(error: string, status: number, errorCode?: string) {
  return NextResponse.json({ success: false, error, errorCode }, { status, headers: NO_STORE });
}

function isMissingColumn(error: { code?: unknown } | null | undefined): boolean {
  const code = String(error?.code || '');
  return code === '42703' || code === 'PGRST204';
}

async function authorize(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) return fail('Unauthorized: Admin privileges required', 401);
  if (!hasAdminSectorAccess(admin, 'whatsapp_groups')) return fail('Forbidden: Missing whatsapp_groups sector access', 403);
  return null;
}

export async function fetchPaged<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { code?: unknown } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, error } = await build(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    const batch = (data || []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return rows;
}

async function fetchLinks(db: Db): Promise<{ rows: LinkRow[]; schemaReady: boolean }> {
  try {
    const rows = await fetchPaged<LinkRow>((from, to) => db.from('whatsapp_group_links')
      .select('id, leader_captain_id, reward_hour_rate, disabled_at, owner_unlinked_at').order('id', { ascending: true }).range(from, to));
    return { rows, schemaReady: true };
  } catch (err: unknown) {
    if (!isMissingColumn(err as { code?: unknown })) throw err;
    const rows = await fetchPaged<LinkRow>((from, to) => db.from('whatsapp_group_links')
      .select('id, leader_captain_id').order('id', { ascending: true }).range(from, to));
    return { rows, schemaReady: false };
  }
}

async function fetchZoneTables(db: Db): Promise<ZoneHourRateTables> {
  const [dist, gov, ctry] = await Promise.all([
    db.from('districts').select('id, radar_hour_price'),
    db.from('governorates').select('id, radar_hour_price, country_id'),
    db.from('countries').select('id, radar_hour_price, currency_ar, currency_en'),
  ]);
  for (const res of [dist, gov, ctry]) if (res.error) throw res.error;
  const toNum = (v: unknown) => (v == null || v === '' ? null : Number(v));
  return {
    districts: new Map((dist.data || []).map((d) => [Number(d.id), Number(d.radar_hour_price) || 0])),
    governorates: new Map((gov.data || []).map((g) => [Number(g.id), { rate: toNum(g.radar_hour_price), countryId: toNum(g.country_id) }])),
    countries: new Map((ctry.data || []).map((c) => [Number(c.id), {
      rate: toNum(c.radar_hour_price), currencyAr: String(c.currency_ar || ''), currencyEn: String(c.currency_en || ''),
    }])),
  };
}

/** Sums radar_minute_consumption minutes per captain inside each captain's [joined_at, disabled_at) window. */
export async function sumConsumedMinutes(
  db: Db, windows: Map<string, { from: number; until: number }>, monthTotals?: Map<string, number>, freeTotals?: Map<string, number>,
): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  // Same UTC month as the group counters.
  const now = new Date();
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const ids = Array.from(windows.keys());
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const rows = await fetchPaged<{ profile_id: string; created_at: string; metadata: { minutesConsumed?: unknown; freeMonth?: unknown } | null }>(
      (from, to) => db.from('wallet_transactions').select('profile_id, created_at, metadata')
        .in('transaction_type', ['radar_minute_consumption', 'radar_minute_free']).in('profile_id', chunk)
        .order('id', { ascending: true }).range(from, to),
    );
    for (const row of rows) {
      const win = windows.get(row.profile_id);
      const at = Date.parse(row.created_at);
      if (!win || !Number.isFinite(at) || at < win.from || at >= win.until) continue;
      const minutes = Number(row.metadata?.minutesConsumed);
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      totals.set(row.profile_id, (totals.get(row.profile_id) || 0) + minutes);
      if (row.metadata?.freeMonth === true) freeTotals?.set(row.profile_id, (freeTotals.get(row.profile_id) || 0) + minutes);
      if (at >= monthStart) monthTotals?.set(row.profile_id, (monthTotals.get(row.profile_id) || 0) + minutes);
    }
  }
  return totals;
}

export async function handleGetGroupLinkRewards(req: Request, db: Db = supabaseAdmin) {
  const denied = await authorize(req);
  if (denied) return denied;
  try {
    const [links, zones, members, captains] = await Promise.all([
      fetchLinks(db),
      fetchZoneTables(db),
      fetchPaged<MemberRow>((from, to) => db.from('whatsapp_group_memberships')
        .select('group_id, user_id, user_role, joined_at').order('user_id', { ascending: true }).range(from, to)),
      fetchPaged<ProfileRow>((from, to) => db.from('profiles')
        .select('id, governorate_id, district_id, country_id').eq('role', 'CAPTAIN').order('id', { ascending: true }).range(from, to)),
    ]);

    const linkById = new Map(links.rows.map((l) => [l.id, l]));
    const windows = new Map<string, { from: number; until: number }>();
    const captainGroup = new Map<string, string>();
    for (const m of members) {
      const link = linkById.get(m.group_id);
      const role = String(m.user_role || '').toUpperCase();
      if (!link || m.user_id === link.leader_captain_id || (role !== 'CAPTAIN' && role !== 'DRIVER')) continue;
      // Members who joined before the leader unlinked keep counting; an admin disable stops the count.
      const capAt = link.owner_unlinked_at ? null : link.disabled_at;
      const until = capAt ? Date.parse(capAt) : Number.POSITIVE_INFINITY;
      windows.set(m.user_id, { from: Date.parse(m.joined_at || '') || 0, until: Number.isFinite(until) ? until : Number.POSITIVE_INFINITY });
      captainGroup.set(m.user_id, m.group_id);
    }
    const monthByCaptain = new Map<string, number>();
    const freeByCaptain = new Map<string, number>();
    const minutesByCaptain = await sumConsumedMinutes(db, windows, monthByCaptain, freeByCaptain);

    const captainDefaults: Record<string, GroupLinkCaptainDefault> = {};
    const profileById = new Map(captains.map((p) => [p.id, p]));
    for (const p of captains) captainDefaults[p.id] = resolveZoneHourRate(p, zones);

    const missingLeaders = links.rows.map((l) => l.leader_captain_id).filter((id) => id && !profileById.has(id));
    if (missingLeaders.length > 0) {
      const { data } = await db.from('profiles').select('id, governorate_id, district_id, country_id').in('id', Array.from(new Set(missingLeaders)));
      for (const p of (data || []) as ProfileRow[]) profileById.set(p.id, p);
    }

    const groups: Record<string, GroupLinkRewardRow> = {};
    for (const link of links.rows) {
      const zoneDefault = resolveZoneHourRate(profileById.get(link.leader_captain_id), zones);
      const custom = link.reward_hour_rate == null ? null : Number(link.reward_hour_rate);
      groups[link.id] = {
        groupId: link.id, consumedMinutes: 0, monthMinutes: 0, freeMinutes: 0, contributingCaptains: 0,
        defaultHourRate: zoneDefault.hourRate, customHourRate: Number.isFinite(custom) ? custom : null,
        currencyAr: zoneDefault.currencyAr, currencyEn: zoneDefault.currencyEn,
      };
    }
    for (const [captainId, minutes] of minutesByCaptain.entries()) {
      const row = groups[captainGroup.get(captainId) || ''];
      if (!row) continue;
      row.consumedMinutes += minutes;
      row.monthMinutes = (row.monthMinutes ?? 0) + (monthByCaptain.get(captainId) || 0);
      row.freeMinutes = (row.freeMinutes ?? 0) + (freeByCaptain.get(captainId) || 0);
      row.contributingCaptains += 1;
    }

    const body: GroupLinkRewardsResponse = { success: true, schemaReady: links.schemaReady, groups, captainDefaults };
    return NextResponse.json(body, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('[Admin Group Link Rewards] GET error:', err);
    return fail('Failed to load group link rewards', 500);
  }
}

export async function handlePatchGroupLinkRewardRate(req: Request, db: Db = supabaseAdmin) {
  const denied = await authorize(req);
  if (denied) return denied;
  try {
    const body = (await req.json().catch(() => null)) as { id?: unknown; hourRate?: unknown } | null;
    const id = String(body?.id || '').trim();
    if (!UUID_RE.test(id)) return fail('Valid group id UUID is required', 400, 'INVALID_ID');
    const raw = body?.hourRate;
    const hourRate = raw === null ? null : Number(raw);
    if (hourRate !== null && (!Number.isFinite(hourRate) || hourRate < 0 || hourRate > MAX_REWARD_HOUR_RATE)) {
      return fail('hourRate must be a number between 0 and 100000, or null', 400, 'INVALID_RATE');
    }
    const rounded = hourRate === null ? null : Math.round(hourRate * 1000) / 1000;
    const { data, error } = await db.from('whatsapp_group_links')
      .update({ reward_hour_rate: rounded }).eq('id', id).select('id, reward_hour_rate').maybeSingle();
    if (error) {
      if (isMissingColumn(error)) return fail('Reward rate migration is not applied yet', 503, 'SCHEMA_NOT_READY');
      throw error;
    }
    if (!data) return fail('Group link not found', 404, 'GROUP_NOT_FOUND');
    return NextResponse.json({ success: true, id: data.id, hourRate: data.reward_hour_rate == null ? null : Number(data.reward_hour_rate) }, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('[Admin Group Link Rewards] PATCH error:', err);
    return fail('Failed to update group link reward rate', 500);
  }
}

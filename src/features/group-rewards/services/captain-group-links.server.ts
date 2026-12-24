import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getVerifiedUser } from '@/shared/server/api-auth-guard';
import { fetchPaged, sumConsumedMinutes, type Db } from './group-link-rewards.server';
import type { MyGroupLinkItem, MyGroupLinksResponse } from '../types';

const NO_STORE = { 'Cache-Control': 'no-store, private' } as const;

interface LinkRow { id: string; group_code: string; group_name: string; status: string; created_at: string; disabled_at?: string | null; owner_unlinked_at?: string | null }

/**
 * "My group log": the group links an admin created for the calling captain, with the same
 * counters the admin card shows. Never returns rates, prices or payout values.
 */
export async function handleGetMyGroupLinks(req: Request, db: Db = supabaseAdmin) {
  const caller = await getVerifiedUser(req, { allowSuspended: true });
  if (!caller) return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401, headers: NO_STORE });
  const empty: MyGroupLinksResponse = { success: true, links: [] };
  if (caller.role !== 'CAPTAIN' && caller.role !== 'DRIVER') return NextResponse.json(empty, { headers: NO_STORE });

  try {
    const linksRes = await db.from('whatsapp_group_links')
      .select('id, group_code, group_name, status, created_at, disabled_at, owner_unlinked_at')
      .eq('leader_captain_id', caller.id).order('created_at', { ascending: false });
    if (linksRes.error) throw linksRes.error;
    const links = (linksRes.data || []) as LinkRow[];
    if (links.length === 0) return NextResponse.json(empty, { headers: NO_STORE });
    const ids = links.map((l) => l.id);

    const [members, trips, counters, profile] = await Promise.all([
      fetchPaged<{ group_id: string; user_id: string; user_role: string | null; joined_at: string | null }>((from, to) =>
        db.from('whatsapp_group_memberships').select('group_id, user_id, user_role, joined_at').in('group_id', ids)
          .order('user_id', { ascending: true }).range(from, to)),
      fetchPaged<{ group_id: string; captain_id: string | null; rider_id: string | null }>((from, to) =>
        db.from('whatsapp_group_trip_dedup').select('group_id, captain_id, rider_id').in('group_id', ids)
          .gt('qualified_seconds', 0).order('trip_id', { ascending: true }).range(from, to)),
      db.from('whatsapp_group_time_counters').select('group_id, qualified_trips_count').in('group_id', ids),
      db.from('profiles').select('governorate_id, district_id').eq('id', caller.id).maybeSingle(),
    ]);
    if (counters.error) throw counters.error;

    const [gov, dist] = await Promise.all([
      profile.data?.governorate_id != null ? db.from('governorates').select('name_ar').eq('id', profile.data.governorate_id).maybeSingle() : Promise.resolve({ data: null }),
      profile.data?.district_id != null ? db.from('districts').select('name_ar').eq('id', profile.data.district_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);

    const linkById = new Map(links.map((l) => [l.id, l]));
    const windows = new Map<string, { from: number; until: number }>();
    const captainGroup = new Map<string, string>();
    const counts = new Map<string, { captains: number; riders: number; activeCaptains: Set<string>; activeRiders: Set<string>; minutes: number; contributing: number }>();
    const bucket = (id: string) => {
      let b = counts.get(id);
      if (!b) { b = { captains: 0, riders: 0, activeCaptains: new Set(), activeRiders: new Set(), minutes: 0, contributing: 0 }; counts.set(id, b); }
      return b;
    };
    for (const m of members) {
      const role = String(m.user_role || '').toUpperCase();
      const b = bucket(m.group_id);
      if (role === 'CAPTAIN' || role === 'DRIVER') b.captains += 1; else if (role === 'RIDER') b.riders += 1;
      if ((role === 'CAPTAIN' || role === 'DRIVER') && m.user_id !== caller.id) {
        // Captains who joined before the leader unlinked keep counting; an admin disable stops the count.
        const link = linkById.get(m.group_id);
        const disabledAt = link?.owner_unlinked_at ? null : link?.disabled_at;
        const until = disabledAt ? Date.parse(disabledAt) : Number.POSITIVE_INFINITY;
        windows.set(m.user_id, { from: Date.parse(m.joined_at || '') || 0, until: Number.isFinite(until) ? until : Number.POSITIVE_INFINITY });
        captainGroup.set(m.user_id, m.group_id);
      }
    }
    for (const t of trips) {
      const b = bucket(t.group_id);
      if (t.captain_id) b.activeCaptains.add(t.captain_id);
      if (t.rider_id) b.activeRiders.add(t.rider_id);
    }
    for (const [captainId, minutes] of (await sumConsumedMinutes(db, windows)).entries()) {
      const b = bucket(captainGroup.get(captainId) || '');
      b.minutes += minutes; b.contributing += 1;
    }
    const tripsCount = new Map((counters.data || []).map((c) => [c.group_id, Number(c.qualified_trips_count) || 0]));

    const result: MyGroupLinkItem[] = links.map((l) => {
      const b = bucket(l.id);
      return {
        id: l.id, groupName: l.group_name, groupCode: l.group_code,
        status: String(l.status || '').toUpperCase() === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
        governorateName: String(gov.data?.name_ar || ''), districtName: String(dist.data?.name_ar || ''),
        captainsCount: b.captains, ridersCount: b.riders,
        activeCaptainsCount: b.activeCaptains.size, activeRidersCount: b.activeRiders.size,
        totalJoinedCount: b.captains + b.riders, qualifiedTripsCount: tripsCount.get(l.id) || 0,
        consumedMinutes: Math.floor(b.minutes), contributingCaptains: b.contributing, createdAt: l.created_at,
        selfUnlinked: Boolean(l.owner_unlinked_at),
      };
    });
    return NextResponse.json({ success: true, links: result } satisfies MyGroupLinksResponse, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('[My Group Links] GET error:', err);
    return NextResponse.json({ success: false, error: 'Failed to load group links' }, { status: 500, headers: NO_STORE });
  }
}

/**
 * The captain unlinks themself from one of their own group links: the link stops accepting new
 * joins (join RPCs require owner_unlinked_at IS NULL), while everyone who already joined stays a
 * member and keeps counting for this captain. A link an admin already disabled is refused:
 * stamping owner_unlinked_at on it would lift the admin's cut-off and resume the reward count.
 */
export async function handleUnlinkMyGroupLink(req: Request, db: Db = supabaseAdmin, verifyCaller: typeof getVerifiedUser = getVerifiedUser) {
  const caller = await verifyCaller(req, { allowSuspended: true });
  if (!caller) return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401, headers: NO_STORE });
  try {
    const body = (await req.json().catch(() => null)) as { id?: unknown; action?: unknown } | null;
    const id = String(body?.id || '').trim();
    if (String(body?.action || '').toUpperCase() !== 'UNLINK' || !/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ success: false, error: 'invalid_request' }, { status: 400, headers: NO_STORE });
    }
    const { data: link, error: linkErr } = await db.from('whatsapp_group_links')
      .select('id, leader_captain_id, status, owner_unlinked_at').eq('id', id).maybeSingle();
    if (linkErr) throw linkErr;
    if (!link || link.leader_captain_id !== caller.id) {
      return NextResponse.json({ success: false, error: 'group_not_found' }, { status: 404, headers: NO_STORE });
    }
    if (link.owner_unlinked_at) return NextResponse.json({ success: true, alreadyUnlinked: true }, { headers: NO_STORE });
    const alreadyDisabled = () => NextResponse.json({ success: false, error: 'link_already_disabled' }, { status: 409, headers: NO_STORE });
    if (String(link.status || '').toUpperCase() !== 'ACTIVE') return alreadyDisabled();
    const now = new Date().toISOString();
    const { data: updated, error } = await db.from('whatsapp_group_links')
      .update({ status: 'INACTIVE', owner_unlinked_at: now, updated_at: now })
      .eq('id', id).eq('leader_captain_id', caller.id).eq('status', 'ACTIVE').is('owner_unlinked_at', null)
      .select('id').maybeSingle();
    if (error) throw error;
    if (!updated) return alreadyDisabled();
    console.info('[My Group Links] captain_self_unlink:', { captainId: caller.id, groupId: id });
    return NextResponse.json({ success: true, unlinkedAt: now }, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('[My Group Links] POST unlink error:', err);
    return NextResponse.json({ success: false, error: 'Failed to unlink group link' }, { status: 500, headers: NO_STORE });
  }
}

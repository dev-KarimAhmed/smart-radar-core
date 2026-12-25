import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import {
  buildTemporalReportSummaryV211,
  resolveCalendarMonthPartNumber,
  type TemporalHistoricalMonthInput,
  type TemporalPartSnapshotRow,
} from '@/core/logic/driver-tier/rank-v2-temporal-reports';
import {
  UUID_RE,
  getCurrentUtcMonthParts,
  normalizeRankV2Tier,
  parseMonthKeyOrCurrent,
} from '@/shared/server/rank-route-utils';

export const dynamic = 'force-dynamic';

async function loadFallbackPartSnapshots(
  captainId: string,
  year: number,
  month: number,
  monthKey: string,
): Promise<TemporalPartSnapshotRow[]> {
  const map = new Map<1 | 2 | 3 | 4, TemporalPartSnapshotRow>();
  for (const partNumber of [1, 2, 3, 4] as const) {
    map.set(partNumber, {
      partNumber,
      executedTripsCount: 0,
      favoritesAddedCount: 0,
      favoritesRemovedCount: 0,
      inviteWithdrawalsCount: 0,
      captainPositiveCount: 0,
      captainNegativeCount: 0,
      vehiclePositiveCount: 0,
      vehicleNegativeCount: 0,
    });
  }

  const startIso = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0)).toISOString();
  const endIso = new Date(Date.UTC(year, month, 1, 0, 0, 0)).toISOString();

  const [ratingsRes, favsRes, verifiedFavsRes, counterRes] = await Promise.all([
    supabaseAdmin
      .from('ad_credibility_ratings')
      .select('service_verdict, vehicle_verdict, created_at')
      .eq('captain_id', captainId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .limit(500),
    supabaseAdmin
      .from('favorite_captain_events')
      .select('event_type, created_at')
      .eq('captain_id', captainId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .limit(500),
    supabaseAdmin
      .from('rider_favorite_captains')
      .select('rider_id, created_at')
      .eq('captain_id', captainId)
      .eq('is_trip_verified', true)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .limit(500),
    supabaseAdmin
      .from('captain_activity_period_counters')
      .select('executed_trips_count')
      .eq('captain_id', captainId)
      .eq('month_key', monthKey)
      .maybeSingle(),
  ]);

  if (!ratingsRes.error && Array.isArray(ratingsRes.data)) {
    for (const r of ratingsRes.data as any[]) {
      const part = resolveCalendarMonthPartNumber(new Date(r.created_at).getUTCDate());
      const bucket = map.get(part)!;
      if (r.service_verdict === 'positive') bucket.captainPositiveCount += 1;
      if (r.service_verdict === 'negative') bucket.captainNegativeCount += 1;
      if (r.vehicle_verdict === 'positive') bucket.vehiclePositiveCount += 1;
      if (r.vehicle_verdict === 'negative') bucket.vehicleNegativeCount += 1;
    }
  }

  if (!favsRes.error && Array.isArray(favsRes.data)) {
    for (const f of favsRes.data as any[]) {
      const part = resolveCalendarMonthPartNumber(new Date(f.created_at).getUTCDate());
      const bucket = map.get(part)!;
      const evt = String(f.event_type || '').toUpperCase();
      if (evt === 'ADDED') bucket.favoritesAddedCount += 1;
      if (evt === 'REMOVED') bucket.favoritesRemovedCount += 1;
    }
  }

  if (!verifiedFavsRes.error && Array.isArray(verifiedFavsRes.data)) {
    const seen = new Set<string>();
    for (const vf of verifiedFavsRes.data as any[]) {
      const rid = String(vf.rider_id || '');
      if (!rid || seen.has(rid)) continue;
      seen.add(rid);
      const b = map.get(resolveCalendarMonthPartNumber(new Date(vf.created_at).getUTCDate()))!;
      b.verifiedUniqueFavoritesCount = (b.verifiedUniqueFavoritesCount ?? 0) + 1;
    }
  }

  if (!counterRes.error && counterRes.data && typeof (counterRes.data as any).executed_trips_count === 'number') {
    const total = Math.max(0, Number((counterRes.data as any).executed_trips_count));
    const cur = getCurrentUtcMonthParts();
    const partsCount = monthKey === cur.monthKey ? resolveCalendarMonthPartNumber(cur.day) : 4;
    const base = Math.floor(total / partsCount);
    const rem = total % partsCount;
    for (let p = 1; p <= partsCount; p += 1) map.get(p as 1 | 2 | 3 | 4)!.executedTripsCount = base + (p === partsCount ? rem : 0);
  }

  return Array.from(map.values());
}

/**
 * Pillar (9) Authenticated Zero-PII Temporal Report Bridge.
 * Locked OFF by default until NEXT_PUBLIC_ENABLE_CAPTAIN_TEMPORAL_REPORTS === 'true'.
 * Enforces strict captain self-ownership (IDOR-proof); admins may inspect a valid UUID captainId.
 */
export async function GET(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`captain-temporal-report:${ip}`, 30, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
      );
    }

    const caller = await getVerifiedUser(req, { allowSuspended: false });
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }

    const roleUpper = String(caller.role || '').toUpperCase();
    const isAdmin = roleUpper === 'ADMIN' || roleUpper === 'OWNER';
    const isCaptain = roleUpper === 'CAPTAIN' || roleUpper === 'DRIVER';
    if (!isCaptain && !isAdmin) {
      return NextResponse.json({ success: false, error: 'captain_role_required' }, { status: 403 });
    }

    if (process.env.NEXT_PUBLIC_ENABLE_CAPTAIN_TEMPORAL_REPORTS !== 'true') {
      return NextResponse.json({ success: true, enabled: false, report: null });
    }

    const { searchParams } = new URL(req.url);
    const parsedMonth = parseMonthKeyOrCurrent(searchParams.get('month'));
    if (!parsedMonth) {
      return NextResponse.json({ success: false, error: 'invalid_month_format' }, { status: 400 });
    }

    const requestedCaptainId = (searchParams.get('captainId') || '').trim();
    const targetCaptainId = isAdmin && requestedCaptainId ? requestedCaptainId : caller.id;
    if (!UUID_RE.test(targetCaptainId)) {
      return NextResponse.json({ success: false, error: 'invalid_captain_id' }, { status: 400 });
    }

    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('tier')
      .eq('id', targetCaptainId)
      .maybeSingle();

    let partSnapshots: TemporalPartSnapshotRow[] = [];
    let historicalMonths: TemporalHistoricalMonthInput[] = [];
    let previousCumulativeGrowthPoints = 0;

    const { data: rpcPayload, error: rpcErr } = await supabaseAdmin.rpc('get_captain_temporal_report', {
      p_captain_id: targetCaptainId,
      p_month_key: parsedMonth.monthKey,
    });

    if (!rpcErr && rpcPayload && typeof rpcPayload === 'object') {
      const p = rpcPayload as any;
      partSnapshots = Array.isArray(p.parts) ? p.parts : [];
      historicalMonths = Array.isArray(p.historicalMonths) ? p.historicalMonths : [];
      if (typeof p.previousCumulativeGrowthPoints === 'number' && Number.isFinite(p.previousCumulativeGrowthPoints)) {
        previousCumulativeGrowthPoints = Math.max(0, p.previousCumulativeGrowthPoints);
      }
    } else {
      partSnapshots = await loadFallbackPartSnapshots(
        targetCaptainId,
        parsedMonth.year,
        parsedMonth.month,
        parsedMonth.monthKey,
      );
      const { data: closedRow } = await supabaseAdmin
        .from('captain_monthly_closed_summaries')
        .select('cumulative_growth_points_after')
        .eq('captain_id', targetCaptainId)
        .lt('month_key', parsedMonth.monthKey)
        .order('month_key', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (closedRow && typeof (closedRow as any).cumulative_growth_points_after === 'number') {
        previousCumulativeGrowthPoints = Math.max(0, Number((closedRow as any).cumulative_growth_points_after));
      }
    }

    const nowUtc = getCurrentUtcMonthParts();
    const report = buildTemporalReportSummaryV211(
      {
        captainId: targetCaptainId,
        year: parsedMonth.year,
        month: parsedMonth.month,
        currentRank: normalizeRankV2Tier((profile as any)?.tier),
        previousCumulativeGrowthPoints,
        activeMonthDayOfMonth: parsedMonth.monthKey === nowUtc.monthKey ? nowUtc.day : null,
        partSnapshots,
        historicalMonths,
      },
      { featureEnabled: true },
    );

    return NextResponse.json({ success: true, enabled: true, report });
  } catch (error) {
    console.error('[Captain Temporal Report API Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

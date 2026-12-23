import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import {
  evaluateCaptainRankWithStranglerBridge,
  resolveRankStranglerMode,
} from '@/core/logic/driver-tier/rank-v2-strangler-bridge';
import type { RankV2MonthlyPartInput } from '@/core/logic/driver-tier/rank-v2-monthly-parts';
import type { RankV2Tier } from '@/core/logic/driver-tier/rank-v2-types';
import {
  MONTH_KEY_RE,
  UUID_RE,
  getCurrentUtcMonthParts,
  normalizeRankV2Tier,
  stepDownOneRankV2,
} from '@/shared/server/rank-route-utils';

export const dynamic = 'force-dynamic';

/**
 * Bridge R-3: Live Strangler Fig Rank Evaluation Route.
 * - Defaults to LEGACY_V1_ONLY (zero mutation, zero V2.15 execution).
 * - In SHADOW_COMPARE: serves V1 live while logging non-blocking V2.15 diff
 *   to captain_rank_shadow_audit_logs.
 * - In V215_ACTIVE: evaluates V2.15-UNIFIED; if ELIGIBILITY_REVIEW is triggered,
 *   enqueues a PENDING record in captain_rank_eligibility_reviews (NEVER auto-demotes).
 */
export async function GET(req: Request) {
  try {
    const ip = getClientIp(req);
    const ipRate = consumeRateLimit(`captain-rank-eval-ip:${ip}`, 30, 60_000);
    if (!ipRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(ipRate.retryAfterSeconds) } },
      );
    }

    const caller = await getVerifiedUser(req, { allowSuspended: false });
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }

    const userRate = consumeRateLimit(`captain-rank-eval-user:${caller.id}`, 20, 60_000);
    if (!userRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(userRate.retryAfterSeconds) } },
      );
    }

    const roleUpper = String(caller.role || '').toUpperCase();
    const isAdmin = roleUpper === 'ADMIN' || roleUpper === 'OWNER';
    const isCaptain = roleUpper === 'CAPTAIN' || roleUpper === 'DRIVER';
    if (!isCaptain && !isAdmin) {
      return NextResponse.json({ success: false, error: 'captain_role_required' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const requestedCaptainId = (searchParams.get('captainId') || '').trim();
    const targetCaptainId = isAdmin && requestedCaptainId ? requestedCaptainId : caller.id;
    if (!UUID_RE.test(targetCaptainId)) {
      return NextResponse.json({ success: false, error: 'invalid_captain_id' }, { status: 400 });
    }

    const nowUtcParts = getCurrentUtcMonthParts();
    const defaultMonthKey = nowUtcParts.monthKey;
    const rawMonth = (searchParams.get('month') || defaultMonthKey).trim();
    if (!MONTH_KEY_RE.test(rawMonth)) {
      return NextResponse.json({ success: false, error: 'invalid_month_format' }, { status: 400 });
    }
    const [year, month] = rawMonth.split('-').map(Number);

    // Admins may explicitly test SHADOW_COMPARE on-demand via ?mode=SHADOW_COMPARE
    const requestedModeOverride = isAdmin && searchParams.get('mode') === 'SHADOW_COMPARE'
      ? 'SHADOW_COMPARE'
      : undefined;
    const mode = resolveRankStranglerMode(requestedModeOverride);

    const [profileRes, temporalRes, priceBurnRes] = await Promise.all([
      supabaseAdmin
        .from('profiles')
        .select('id, tier, rating, heart_count, completed_trips_count, created_at')
        .eq('id', targetCaptainId)
        .maybeSingle(),
      supabaseAdmin.rpc('get_captain_temporal_report', {
        p_captain_id: targetCaptainId,
        p_month_key: rawMonth,
      }),
      supabaseAdmin.rpc('get_captain_price_burning_month_summary', {
        p_captain_id: targetCaptainId,
        p_month_key: rawMonth,
      }),
    ]);

    if (profileRes.error || !profileRes.data) {
      return NextResponse.json({ success: false, error: 'captain_not_found' }, { status: 404 });
    }

    const profile = profileRes.data as any;
    const currentRank = normalizeRankV2Tier(profile.tier);
    const temporal = (!temporalRes.error && temporalRes.data && typeof temporalRes.data === 'object')
      ? (temporalRes.data as any)
      : { previousCumulativeGrowthPoints: 0, parts: [], historicalMonths: [] };
    const priceBurn = (!priceBurnRes.error && priceBurnRes.data && typeof priceBurnRes.data === 'object')
      ? (priceBurnRes.data as any)
      : { repeatedPriceBurningWeeksInMonth: 0, isolatedSinglePriceWarningsCount: 0 };

    const rawParts: any[] = Array.isArray(temporal.parts) ? temporal.parts : [];
    const partByNum = new Map<number, any>();
    for (const row of rawParts) partByNum.set(Number(row.partNumber), row);

    const parts: RankV2MonthlyPartInput[] = ([1, 2, 3, 4] as const).map((partNumber) => {
      const row = partByNum.get(partNumber);
      const pos = Math.max(0, Number(row?.captainPositiveCount || 0));
      const neg = Math.max(0, Number(row?.captainNegativeCount || 0));
      const verifiedFavs = typeof row?.verifiedUniqueFavoritesCount === 'number'
        ? Math.max(0, Number(row.verifiedUniqueFavoritesCount))
        : Math.max(0, Number(row?.favoritesAddedCount || 0));
      return {
        partNumber,
        uniqueFavorites: verifiedFavs,
        qualifiedExecutionTripsCount: Math.max(0, Number(row?.executedTripsCount || 0)),
        adCredibility: { compliantRatingsCount: pos, totalRatingsCount: pos + neg },
      };
    });

    const totalPos = parts.reduce((s, p) => s + p.adCredibility.compliantRatingsCount, 0);
    const totalRatings = parts.reduce((s, p) => s + p.adCredibility.totalRatingsCount, 0);
    const totalTrips = parts.reduce((s, p) => s + (p.qualifiedExecutionTripsCount ?? 0), 0);
    const totalFavs = parts.reduce((s, p) => s + p.uniqueFavorites, 0);
    const favRemoved = rawParts.reduce((s, r) => s + Math.max(0, Number(r?.favoritesRemovedCount || 0)), 0);
    const createdMs = profile.created_at ? new Date(profile.created_at).getTime() : Date.now();
    const tenureDays = Math.max(0, Math.floor((Date.now() - createdMs) / 86_400_000));
    const historyRows: any[] = Array.isArray(temporal.historicalMonths) ? temporal.historicalMonths : [];
    const prevThreeMonthsTrips = historyRows
      .filter((h) => String(h.monthKey) !== rawMonth)
      .slice(0, 3)
      .map((h) => Math.max(0, Number(h.executedTripsCount || 0)));

    const negCount = Math.max(0, totalRatings - totalPos);
    const bridgeResult = evaluateCaptainRankWithStranglerBridge(
      {
        legacyV1Input: {
          captainId: targetCaptainId,
          currentRank,
          evaluatedTripsCount: Math.max(0, Number(profile.completed_trips_count || totalTrips)),
          ratingsCount: totalRatings,
          upward: {
            uniqueRiderFavoritesCount: Math.max(0, Number(profile.heart_count || totalFavs)),
            fieldActivityAndBroadcastScore: Math.min(1, totalTrips / 40),
            positivePassengerRatingScore: Math.max(0, Math.min(1, Number(profile.rating || 0) / 5)),
          },
          downward: {
            documentedNegativeRatingScore: totalRatings > 0 ? negCount / totalRatings : 0,
            inactivityScore: totalTrips === 0 ? 1 : 0,
            favoriteRemovalScore: favRemoved > 0 ? Math.min(1, favRemoved / Math.max(1, Number(profile.heart_count || 1))) : 0,
          },
        },
        unifiedV215Input: {
          captainId: targetCaptainId,
          year,
          month,
          currentDayOfMonth: rawMonth === defaultMonthKey ? nowUtcParts.day : undefined,
          currentRank: currentRank as RankV2Tier,
          previousCumulativeGrowthPoints: Math.max(0, Number(temporal.previousCumulativeGrowthPoints || 0)),
          activeTenureDays: tenureDays,
          parts,
          verifiedUniqueFavoritesTotal: Math.max(0, Number(profile.heart_count || totalFavs)),
          realFieldTripsTotal: Math.max(0, Number(profile.completed_trips_count || totalTrips)),
          monthlyAdCredibility: { compliantRatingsCount: totalPos, totalRatingsCount: totalRatings },
          repeatedPriceBurningWeeksInMonth: Math.max(0, Number(priceBurn.repeatedPriceBurningWeeksInMonth || 0)),
          isolatedSinglePriceWarningsCount: Math.max(0, Number(priceBurn.isolatedSinglePriceWarningsCount || 0)),
          previousThreeMonthsTrips: prevThreeMonthsTrips,
          favoritesStats: {
            activeFavoritesBase: Math.max(0, Number(profile.heart_count || totalFavs)),
            totalRemovedInMonth: favRemoved,
            removedByDeletedOrInactive90d: 0,
            removedUnverifiedZeroTripReferrals: 0,
            newAddedInMonth: totalFavs,
          },
          reviewConfirmedDemotion: false,
          continuity: {
            consecutiveQualifyingMonthsPrior: prevThreeMonthsTrips.filter((t) => t > 0).length,
            previousMonthBestTwoScore: null,
            previousMonthAccumulatedPoints: null,
            cleanLastThirtyDays: Number(priceBurn.repeatedPriceBurningWeeksInMonth || 0) === 0,
            cleanLastSixtyDays: Number(priceBurn.repeatedPriceBurningWeeksInMonth || 0) === 0,
          },
        },
      },
      { mode },
    );

    if (bridgeResult.shadowDiff && (mode === 'SHADOW_COMPARE' || mode === 'V215_ACTIVE')) {
      const { error: logErr } = await supabaseAdmin.from('captain_rank_shadow_audit_logs').insert({
        captain_id: targetCaptainId,
        month_key: rawMonth,
        requested_mode: mode,
        served_engine: bridgeResult.servedEngine,
        v1_rank: bridgeResult.shadowDiff.v1Rank,
        v215_rank: bridgeResult.shadowDiff.v215Rank,
        rank_changed: bridgeResult.shadowDiff.rankChanged,
        v1_decision: bridgeResult.shadowDiff.v1Decision,
        v215_decision: bridgeResult.shadowDiff.v215Decision,
        decision_changed: bridgeResult.shadowDiff.decisionChanged,
        cumulative_growth_points: bridgeResult.shadowDiff.cumulativeLedgerPreserved,
      });
      if (logErr) console.warn('[Rank Strangler Bridge] Shadow audit log skipped:', logErr.message);
    }

    if (mode === 'V215_ACTIVE' && bridgeResult.v215Result?.decision === 'ELIGIBILITY_REVIEW') {
      const proposed = stepDownOneRankV2(currentRank);
      await supabaseAdmin.from('captain_rank_eligibility_reviews').insert({
        captain_id: targetCaptainId,
        month_key: rawMonth,
        current_rank: currentRank,
        proposed_rank: proposed,
        trigger_source: bridgeResult.v215Result.reasonCode.includes('PRICE')
          ? 'PRICE_BURNING_REPEATED'
          : bridgeResult.v215Result.reasonCode.includes('CREDIBILITY')
            ? 'CREDIBILITY_RED_GATE'
            : 'DOWNWARD_603010',
        downward_score: bridgeResult.v215Result.downward603010?.weightedDownwardScore ?? 0,
        reason_code: bridgeResult.v215Result.reasonCode,
        status: 'PENDING',
      });
    }

    return NextResponse.json({
      success: true,
      mode,
      monthKey: rawMonth,
      evaluation: bridgeResult,
    });
  } catch (error) {
    console.error('[Captain Rank Evaluate Bridge Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

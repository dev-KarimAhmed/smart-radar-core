import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import { RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS } from '@/core/logic/driver-tier/rank-v2-ad-credibility-splitter';
import {
  ELIGIBLE_RATING_TRIP_STATUSES,
  buildDetailedStarsPayload,
  isRatingWindowExpired,
  type AdComplianceVerdict,
  type CriterionVerdict,
  type VehicleRatings,
} from '@/components/dashboard/shared/rating/rating-types';

export const dynamic = 'force-dynamic';

const FORBIDDEN_KEY_SET = new Set(RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS);

function toVehicleVerdict(value: unknown): CriterionVerdict {
  if (value === 'up' || value === 'down') return value;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num >= 3 ? 'up' : 'down';
}

function toVerdict(value: unknown): AdComplianceVerdict {
  if (value === 'compliant' || value === 'non_compliant') return value;
  return null;
}

function deriveVehicleStreamVerdict(vehicle: VehicleRatings): 'positive' | 'negative' | null {
  const verdicts = [vehicle.interior, vehicle.exterior, vehicle.comfort].filter(
    (v): v is 'up' | 'down' => v === 'up' || v === 'down',
  );
  if (verdicts.length === 0) return null;
  const ups = verdicts.filter((v) => v === 'up').length;
  const downs = verdicts.length - ups;
  return ups >= downs ? 'positive' : 'negative';
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`ad-credibility-rating:${ip}`, 20, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
      );
    }

    const caller = await getVerifiedUser(req);
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }
    const userRate = consumeRateLimit(`ad-credibility-rating-user:${caller.id}`, 15, 60_000);
    if (!userRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(userRate.retryAfterSeconds) } },
      );
    }

    const rawBody = await req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object') {
      return NextResponse.json({ success: false, error: 'invalid_payload' }, { status: 400 });
    }

    const body = rawBody as Record<string, unknown>;
    const rejectedKeys = Object.keys(body)
      .map((k) => k.trim().toLowerCase())
      .filter((k) => FORBIDDEN_KEY_SET.has(k));

    if (rejectedKeys.length > 0) {
      return NextResponse.json(
        { success: false, error: 'forbidden_behavioral_rating_field', rejectedKeys },
        { status: 400 },
      );
    }

    const tripId = typeof body.tripId === 'string' ? body.tripId.trim() : '';
    const requestedCaptainId = typeof body.captainId === 'string' ? body.captainId.trim() : '';
    const adCompliance = toVerdict(body.adCompliance);
    const saveFavorite = Boolean(body.saveFavorite);
    const rawVehicle = (body.vehicle && typeof body.vehicle === 'object'
      ? body.vehicle
      : {}) as Record<string, unknown>;

    const vehicle: VehicleRatings = {
      interior: toVehicleVerdict(rawVehicle.interior),
      exterior: toVehicleVerdict(rawVehicle.exterior),
      comfort: toVehicleVerdict(rawVehicle.comfort),
    };

    if (!tripId) {
      return NextResponse.json({ success: false, error: 'trip_id_required' }, { status: 400 });
    }

    const { data: trip, error: tripErr } = await supabaseAdmin
      .from('ride_requests')
      .select('id, rider_id, accepted_captain_id, status, updated_at')
      .eq('id', tripId)
      .maybeSingle();

    if (tripErr || !trip) {
      return NextResponse.json({ success: false, error: 'trip_not_found' }, { status: 404 });
    }

    if (String(trip.rider_id) !== caller.id) {
      return NextResponse.json({ success: false, error: 'forbidden_trip_ownership' }, { status: 403 });
    }

    const captainId = String(trip.accepted_captain_id || requestedCaptainId || '').trim();
    if (!captainId || (requestedCaptainId && trip.accepted_captain_id && requestedCaptainId !== String(trip.accepted_captain_id))) {
      return NextResponse.json({ success: false, error: 'captain_mismatch' }, { status: 400 });
    }

    if (captainId === caller.id) {
      return NextResponse.json({ success: false, error: 'self_rating_forbidden' }, { status: 400 });
    }

    const normalizedStatus = String(trip.status || '').toUpperCase();
    if (normalizedStatus && !ELIGIBLE_RATING_TRIP_STATUSES.has(normalizedStatus)) {
      return NextResponse.json({ success: false, error: 'trip_not_eligible_for_rating' }, { status: 400 });
    }
    if (isRatingWindowExpired(trip.updated_at)) {
      return NextResponse.json({ success: false, error: 'rating_window_expired' }, { status: 400 });
    }

    const hasAnyVehicleVerdict = Boolean(vehicle.interior || vehicle.exterior || vehicle.comfort);
    if (!adCompliance && !hasAnyVehicleVerdict && !saveFavorite) {
      return NextResponse.json({ success: false, error: 'empty_rating_submission' }, { status: 400 });
    }

    const serviceVerdict: 'positive' | 'negative' | null =
      adCompliance === 'compliant' ? 'positive' : adCompliance === 'non_compliant' ? 'negative' : null;
    const vehicleVerdict = deriveVehicleStreamVerdict(vehicle);
    // Hard vehicle firewall: ad credibility (which feeds captain rank) derives ONLY from captain serviceVerdict.
    const adCredibilityVerdict: 'positive' | 'negative' | null = serviceVerdict;

    const detailedStarsPayload = buildDetailedStarsPayload({
      captain: { adCompliance },
      vehicle,
      isFavorite: saveFavorite,
    });

    const syncFavoriteAtomically = async (): Promise<boolean> => {
      if (!saveFavorite) return true;
      const { error: enrichedErr } = await supabaseAdmin
        .from('rider_favorite_captains')
        .upsert(
          { rider_id: caller.id, captain_id: captainId, source: 'MANUAL', is_trip_verified: true },
          { onConflict: 'rider_id,captain_id' },
        );
      if (!enrichedErr) return true;
      const { error: fallbackErr } = await supabaseAdmin
        .from('rider_favorite_captains')
        .upsert({ rider_id: caller.id, captain_id: captainId }, { onConflict: 'rider_id,captain_id' });
      if (fallbackErr) console.error('[Ad Credibility Rating API] Favorite sync failed:', fallbackErr);
      return !fallbackErr;
    };

    const writeLegacyMirrorIfAbsent = async () => {
      const { data: existingReview } = await supabaseAdmin
        .from('reviews')
        .select('id')
        .eq('trip_id', tripId)
        .eq('reviewer_id', caller.id)
        .eq('reviewee_id', captainId)
        .limit(1)
        .maybeSingle();

      if (existingReview) return { duplicate: true as const, error: null };

      const { error: insertErr } = await supabaseAdmin.from('reviews').insert({
        trip_id: tripId,
        reviewer_id: caller.id,
        reviewee_id: captainId,
        detailed_stars: detailedStarsPayload,
        comment: null,
        gave_heart: saveFavorite,
      });
      return { duplicate: false as const, error: insertErr };
    };

    // 1. Primary path: invoke additive 3-way silent split RPC when deployed on DB
    const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc('submit_captain_ad_rating', {
      p_trip_id: tripId,
      p_reviewer_id: caller.id,
      p_captain_id: captainId,
      p_service_verdict: serviceVerdict,
      p_vehicle_verdict: vehicleVerdict,
      p_ad_credibility_verdict: adCredibilityVerdict,
      p_gave_heart: saveFavorite,
    });

    if (!rpcError && rpcData) {
      const rpcObj = rpcData as Record<string, unknown>;
      if (rpcObj.status === 'duplicate') {
        return NextResponse.json({ success: false, error: 'duplicate_rating_submission' }, { status: 409 });
      }
      const mirrorRes = await writeLegacyMirrorIfAbsent();
      if (mirrorRes.error) console.error('[Ad Credibility Rating API] Legacy mirror error:', mirrorRes.error);
      const favoriteSynced = await syncFavoriteAtomically();
      return NextResponse.json({
        success: true,
        mode: 'silent_3way_dual_write',
        legacyMirrorSynced: !mirrorRes.error,
        favoriteSynced,
      });
    }

    // 2. Gradual cutover fallback (before SQL bridge migration is applied on DB):
    const mirrorResult = await writeLegacyMirrorIfAbsent();
    if (mirrorResult.duplicate) {
      return NextResponse.json({ success: false, error: 'duplicate_rating_submission' }, { status: 409 });
    }
    if (mirrorResult.error) {
      console.error('[Ad Credibility Rating API] Insert failed:', mirrorResult.error);
      return NextResponse.json({ success: false, error: 'rating_save_failed' }, { status: 500 });
    }

    const favoriteSynced = await syncFavoriteAtomically();
    return NextResponse.json({ success: true, mode: 'gradual_cutover_bridge', legacyMirrorSynced: true, favoriteSynced });
  } catch (error) {
    console.error('[Ad Credibility Rating API Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

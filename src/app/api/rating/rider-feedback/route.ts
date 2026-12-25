import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import {
  ELIGIBLE_RATING_TRIP_STATUSES,
  isRatingWindowExpired,
} from '@/components/dashboard/shared/rating/rating-types';

export const dynamic = 'force-dynamic';

const ALLOWED_RIDER_CRITERIA = new Set([
  'punctuality',
  'respect',
  'cleanliness',
  'communication',
  'cooperation',
  'payment',
]);

function sanitizeRiderStars(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const entries: [string, number][] = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim().toLowerCase();
    if (!ALLOWED_RIDER_CRITERIA.has(key)) continue;
    const num = Number(v);
    if (num === 0 || num === 1) {
      entries.push([key, num]);
    }
  }
  return Object.fromEntries(entries);
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`rider-feedback-rating:${ip}`, 20, 60_000);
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
    const userRate = consumeRateLimit(`rider-feedback-rating-user:${caller.id}`, 15, 60_000);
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
    const tripId = typeof body.tripId === 'string' ? body.tripId.trim() : '';
    const requestedRiderId = typeof body.riderId === 'string' ? body.riderId.trim() : '';
    const saveFavorite = Boolean(body.saveFavorite);
    const rawComment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 500) : '';
    const riderStars = sanitizeRiderStars(body.riderStars);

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

    if (String(trip.accepted_captain_id || '') !== caller.id) {
      return NextResponse.json({ success: false, error: 'forbidden_trip_ownership' }, { status: 403 });
    }

    const riderId = String(trip.rider_id || requestedRiderId || '').trim();
    if (!riderId || (requestedRiderId && trip.rider_id && requestedRiderId !== String(trip.rider_id))) {
      return NextResponse.json({ success: false, error: 'rider_mismatch' }, { status: 400 });
    }

    if (riderId === caller.id) {
      return NextResponse.json({ success: false, error: 'self_rating_forbidden' }, { status: 400 });
    }

    const normalizedStatus = String(trip.status || '').toUpperCase();
    if (normalizedStatus && !ELIGIBLE_RATING_TRIP_STATUSES.has(normalizedStatus)) {
      return NextResponse.json({ success: false, error: 'trip_not_eligible_for_rating' }, { status: 400 });
    }
    if (isRatingWindowExpired(trip.updated_at)) {
      return NextResponse.json({ success: false, error: 'rating_window_expired' }, { status: 400 });
    }

    const { data: existingReview } = await supabaseAdmin
      .from('reviews')
      .select('id')
      .eq('trip_id', tripId)
      .eq('reviewer_id', caller.id)
      .eq('reviewee_id', riderId)
      .limit(1)
      .maybeSingle();

    if (existingReview) {
      return NextResponse.json({ success: false, error: 'duplicate_rating_submission' }, { status: 409 });
    }

    const { error: insertErr } = await supabaseAdmin.from('reviews').insert({
      trip_id: tripId,
      reviewer_id: caller.id,
      reviewee_id: riderId,
      detailed_stars: { rider: riderStars },
      comment: rawComment || null,
      gave_heart: saveFavorite,
    });

    if (insertErr) {
      console.error('[Rider Feedback API] Insert failed:', insertErr);
      return NextResponse.json({ success: false, error: 'rating_save_failed' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Rider Feedback API Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

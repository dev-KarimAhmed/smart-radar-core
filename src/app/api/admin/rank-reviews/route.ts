import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { consumeRateLimit } from '@/shared/server/api-auth-guard';
import type { RankV2Tier } from '@/core/logic/driver-tier/rank-v2-types';
import {
  UUID_RE,
  normalizeRankV2Tier,
  stepDownOneRankV2,
} from '@/shared/server/rank-route-utils';

export const dynamic = 'force-dynamic';

/**
 * Bridge R-2: Mandatory Human Eligibility Review Queue API.
 * Enforces constitutional rule: NO demotion ever executes automatically;
 * only an authenticated admin may confirm a strictly 1-step demotion
 * (preserving 100% of cumulative growth points) or dismiss to maintain rank.
 */
export async function GET(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) {
    return NextResponse.json({ success: false, error: 'admin_privileges_required' }, { status: 401 });
  }

  const rate = consumeRateLimit(`admin-rank-reviews-get:${admin.id}`, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'rate_limit_exceeded' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
    );
  }

  const { searchParams } = new URL(req.url);
  const statusFilter = String(searchParams.get('status') || 'PENDING').toUpperCase();
  const limit = Math.min(200, Math.max(1, Number(searchParams.get('limit') || 50)));

  let query = supabaseAdmin
    .from('captain_rank_eligibility_reviews')
    .select(
      'id, captain_id, month_key, current_rank, proposed_rank, trigger_source, downward_score, reason_code, status, reviewed_by_admin_id, review_notes, reviewed_at, created_at',
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (statusFilter !== 'ALL' && ['PENDING', 'CONFIRMED_ONE_STEP_DEMOTE', 'DISMISSED_MAINTAIN'].includes(statusFilter)) {
    query = query.eq('status', statusFilter);
  }

  const { data, error } = await query;
  if (error) {
    console.error('[Admin Rank Reviews GET Error]:', error);
    return NextResponse.json({ success: false, error: 'rank_reviews_query_failed' }, { status: 500 });
  }

  return NextResponse.json({ success: true, reviews: data ?? [] });
}

export async function POST(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) {
    return NextResponse.json({ success: false, error: 'admin_privileges_required' }, { status: 401 });
  }

  const rate = consumeRateLimit(`admin-rank-reviews-post:${admin.id}`, 30, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'rate_limit_exceeded' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
    );
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ success: false, error: 'invalid_payload' }, { status: 400 });
  }

  const reviewId = typeof (body as any).reviewId === 'string' ? (body as any).reviewId.trim() : '';
  const decision = String((body as any).decision || '').trim().toUpperCase();
  const notes = typeof (body as any).notes === 'string' ? (body as any).notes.trim().slice(0, 400) : '';

  if (!UUID_RE.test(reviewId)) {
    return NextResponse.json({ success: false, error: 'invalid_review_id' }, { status: 400 });
  }
  if (decision !== 'CONFIRM_ONE_STEP_DEMOTE' && decision !== 'DISMISS_MAINTAIN') {
    return NextResponse.json({ success: false, error: 'invalid_review_decision' }, { status: 400 });
  }

  const { data: review, error: loadErr } = await supabaseAdmin
    .from('captain_rank_eligibility_reviews')
    .select('id, captain_id, current_rank, proposed_rank, trigger_source, status')
    .eq('id', reviewId)
    .maybeSingle();

  if (loadErr || !review) {
    return NextResponse.json({ success: false, error: 'review_not_found' }, { status: 404 });
  }
  if (review.status !== 'PENDING') {
    return NextResponse.json({ success: false, error: 'review_already_resolved' }, { status: 409 });
  }

  const safeCurrentRank = normalizeRankV2Tier(review.current_rank);
  const strictOneStepDown = stepDownOneRankV2(safeCurrentRank);

  let appliedRank: RankV2Tier = safeCurrentRank;
  if (decision === 'CONFIRM_ONE_STEP_DEMOTE' && strictOneStepDown !== safeCurrentRank) {
    const { error: tierErr } = await supabaseAdmin.rpc('admin_set_captain_tier_atomic', {
      p_target_user_id: review.captain_id,
      p_new_tier: strictOneStepDown,
      p_reason: `HUMAN_ELIGIBILITY_REVIEW_CONFIRMED:${review.trigger_source}`,
      p_admin_actor_id: admin.id,
    });
    if (tierErr) {
      console.error('[Admin Rank Reviews] atomic demotion failed:', tierErr);
      return NextResponse.json({ success: false, error: 'atomic_demotion_failed' }, { status: 503 });
    }
    appliedRank = strictOneStepDown;
  }

  const resolvedStatus = decision === 'CONFIRM_ONE_STEP_DEMOTE' ? 'CONFIRMED_ONE_STEP_DEMOTE' : 'DISMISSED_MAINTAIN';
  const { error: updateErr } = await supabaseAdmin
    .from('captain_rank_eligibility_reviews')
    .update({
      status: resolvedStatus,
      reviewed_by_admin_id: admin.id,
      review_notes: notes || null,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', reviewId)
    .eq('status', 'PENDING');

  if (updateErr) {
    console.error('[Admin Rank Reviews] status update failed:', updateErr);
    return NextResponse.json({ success: false, error: 'review_update_failed' }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    reviewId,
    status: resolvedStatus,
    previousRank: safeCurrentRank,
    appliedRank,
    cumulativePointsPreserved: true,
  });
}

// Turns a request body into one admin function call. Anything unexpected is refused, so a bad
// number can never be read as "not set" (NULL closes the feature).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIERS = ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND'];

export interface LinksAdminCall {
  fn: string;
  args: Record<string, unknown>;
}

class Invalid extends Error {}

/** Empty means "not set"; otherwise a whole number that is zero or more. */
function count(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new Invalid();
  return n;
}

/** Empty means "not set"; otherwise a star rating from 1 to 5. */
function stars(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 5) throw new Invalid();
  return n;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Invalid();
  return value;
}

const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 300) : '');

export function parseLinksAdminAction(body: unknown, actorId: string): LinksAdminCall | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  try {
    switch (b.action) {
      case 'config':
        return { fn: 'links_admin_set_config', args: {
          p_actor: actorId, p_quota_period_days: count(b.quotaPeriodDays), p_daily_cap: count(b.dailyCap),
          p_hourly_cap: count(b.hourlyCap), p_dedupe_hours: count(b.dedupeHours) } };
      case 'policy':
        if (!TIERS.includes(String(b.tier))) return null;
        return { fn: 'links_admin_set_rank_policy', args: {
          p_actor: actorId, p_tier: b.tier, p_can_join: typeof b.canJoin === 'boolean' ? b.canJoin : null,
          p_min_members: count(b.minMembers), p_max_members: count(b.maxMembers),
          p_publish_quota: count(b.publishQuota), p_participation_quota: count(b.participationQuota) } };
      case 'campaign':
        if (!['APPROVED', 'REJECTED', 'PAUSED'].includes(String(b.status))) return null;
        return { fn: 'links_admin_review_campaign', args: {
          p_actor: actorId, p_campaign_id: id(b.campaignId), p_status: b.status, p_reason: text(b.reason),
          p_max_deliveries: count(b.maxDeliveries), p_governorate_id: count(b.governorateId),
          p_district_id: count(b.districtId) } };
      case 'nucleus':
        if (typeof b.frozen !== 'boolean') return null;
        return { fn: 'links_admin_set_nucleus_frozen', args: {
          p_actor: actorId, p_nucleus_id: id(b.nucleusId), p_frozen: b.frozen, p_reason: text(b.reason) } };
      case 'formula':
        return { fn: 'links_admin_set_rank_formula', args: {
          p_actor: actorId, p_period_days: count(b.periodDays), p_min_reviews: count(b.minReviews),
          p_min_opportunities: count(b.minOpportunities), p_favorites_target: count(b.favoritesTarget),
          p_positive_min: stars(b.positiveMin), p_negative_max: stars(b.negativeMax), p_shield_days: count(b.shieldDays) } };
      case 'thresholds':
        if (!TIERS.includes(String(b.tier))) return null;
        return { fn: 'links_admin_set_rank_thresholds', args: {
          p_actor: actorId, p_tier: b.tier, p_promote: count(b.promoteScore), p_demote: count(b.demoteScore) } };
      case 'evaluate':
        return { fn: 'links_admin_run_rank_evaluation', args: { p_actor: actorId } };
      case 'decideRank':
        if (typeof b.approve !== 'boolean') return null;
        return { fn: 'links_admin_decide_rank_review', args: {
          p_actor: actorId, p_review_id: id(b.reviewId), p_approve: b.approve, p_note: text(b.note) } };
      default:
        return null;
    }
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}

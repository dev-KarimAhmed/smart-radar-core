export type CaptainTier = 'DIAMOND' | 'PLATINUM' | 'GOLD' | 'SILVER' | 'BRONZE';

/**
 * The offer band, as two separate numbers per rank.
 *
 *   RANK_INCREASE_FACTOR  what the rank GRANTS, shown to the captain as their range.
 *   warnFactorForTier()   where the WARNING starts: max(rank allowance, 15%).
 *
 * Nothing here is a wall. Above the warning line the offer is accepted and flagged; the only
 * hard rule is the floor, which submit_ride_offer still refuses below.
 *
 * Mirror of public.offer_band_for_rank. The server is the authority — these values are the
 * fallback used before the quote arrives, so drift here can only mis-draw the panel, never
 * mis-price an offer. offer-band.test.ts pins both sets.
 *
 * Two rule sets exist, and the database and this flag must be switched together:
 *   default       supabase/migrations/20261223100000_rank_order_bronze_below_silver.sql
 *   client rules  supabase/optional/client_offer_rules.sql, split out of
 *                 20261222070000_restructuring_price_burning_gate_and_shadow_bridge.sql.
 *                 They also refuse offers 15% under the market, drop the 3-minute delay and
 *                 exempt TAXI. Not released until the owner approves them.
 */
export const CLIENT_OFFER_RULES_ENABLED = process.env.NEXT_PUBLIC_CLIENT_OFFER_RULES === 'true';

const DEFAULT_RANK_INCREASE: Record<CaptainTier, number> = {
  DIAMOND: 0.25,
  PLATINUM: 0.2,
  GOLD: 0.1,
  SILVER: 0.05,
  BRONZE: 0,
};

export const CLIENT_RANK_INCREASE: Record<CaptainTier, number> = {
  DIAMOND: 0.25,
  PLATINUM: 0.2,
  GOLD: 0.15,
  SILVER: 0.1,
  BRONZE: 0,
};

export const RANK_INCREASE_FACTOR = CLIENT_OFFER_RULES_ENABLED ? CLIENT_RANK_INCREASE : DEFAULT_RANK_INCREASE;

/** The general no-warning line every rank gets, whatever their own allowance. */
export const STANDARD_PREMIUM_FACTOR = 0.15;

/** Hard rule: no rank may undercut the market average by more than this. */
export const MARKET_FLOOR_FACTOR = 0.15;

export function rankIncreaseFactorForTier(tier: CaptainTier) {
  return RANK_INCREASE_FACTOR[tier] ?? 0;
}

/**
 * Where the amber warning starts. DIAMOND (25%) and PLATINUM (20%) own allowances clear
 * the 15% line, so they reach their granted ceiling un-warned.
 */
export function warnFactorForTier(tier: CaptainTier) {
  return Math.max(STANDARD_PREMIUM_FACTOR, rankIncreaseFactorForTier(tier));
}

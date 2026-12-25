import {
  RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP,
  RANK_V2_ORDER,
  RANK_V2_UPWARD_WEIGHTS,
  type RankV2SurplusCarryoverPolicy,
  type RankV2Tier,
} from './rank-v2-types';
import {
  RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE,
  RANK_V2_WEEKLY_FAVORITES_TARGET,
  RANK_V2_WEEKLY_TRIPS_TARGET,
  type RankV2MonthlyGovernanceConfig,
} from './rank-v2-weekly-monthly';
import {
  RANK_V2_PRICE_BURNING_DEMOTE_WEEKS,
  RANK_V2_PRICE_BURNING_FREEZE_WEEKS,
  RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS,
} from './rank-v2-downward-matrix';
import {
  RANK_V210_DOWNWARD_WEIGHTS,
  type RankV210DownwardConfig,
} from './rank-v2-downward-603010';
import {
  BRONZE_MIN_REAL_FIELD_TRIPS,
  BRONZE_MIN_STABLE_QUALIFIED_RIDERS,
  TIER_PROGRESSION_V25_INVARIANTS,
  type BronzeActivationConfig,
} from './rank-v2-tier-progression-gates';
import { QUALIFIED_TRIP_MODE } from './rank-v2-qualified-referral';

/** Single canonical reference version approved by High Command (Decisions 1..6). */
export const RANK_V215_ENGINE_VERSION = 'V2.15-UNIFIED' as const;

export const RANK_V215_AD_CREDIBILITY_RED_THRESHOLD = 0.6 as const;
export const RANK_V215_BRONZE_MIN_AD_CREDIBILITY = 0.65 as const;
export const PRICE_BURNING_AMBER_MIN_RATIO = 0.1 as const;
export const PRICE_BURNING_CRIMSON_MIN_RATIO = 0.15 as const;
export const PRICE_BURNING_MIN_AMBER_OFFERS_PER_REPEATED_WEEK = 2 as const;
export const PRICE_BURNING_EXEMPT_PRICING_MODES = Object.freeze(['TAXI'] as const);
export const PRICE_BURNING_DETECTION_AUTHORITY = 'SERVER_ONLY' as const;

export interface RankV215ApprovedTierPromotionRule {
  readonly rank: Exclude<RankV2Tier, 'BRONZE'>;
  readonly deferredUntilSpreadLink: boolean;
  readonly minMonthlyAverageScore: number | null;
  readonly minCumulativeGrowthPoints: number | null;
  readonly targetVerifiedFavorites: number | null;
  readonly minVerifiedFavoritesFloor: number | null;
  readonly minBayesianAdCredibility: number | null;
  readonly requiredConsecutiveMonths: number;
  readonly allowPositiveGrowthSecondMonth: boolean;
  readonly requiredCleanDays: 0 | 30 | 60;
  readonly requireCleanSixtyDays: boolean;
}

export interface RankV215UnifiedGovernanceConfig {
  readonly version: typeof RANK_V215_ENGINE_VERSION;
  readonly bronzeConfig: Readonly<BronzeActivationConfig>;
  readonly monthlyConfig: Readonly<RankV2MonthlyGovernanceConfig>;
  readonly tierPromotionRules: Readonly<Record<Exclude<RankV2Tier, 'BRONZE'>, RankV215ApprovedTierPromotionRule>>;
  readonly surplusCarryoverPolicy: Readonly<
    RankV2SurplusCarryoverPolicy & {
      readonly mode: 'OPTION_B_FULL_CUMULATIVE_WITH_CONTINUITY';
      readonly allowCarryoverToHigherTier: true;
      readonly carryoverRetentionRatio: 1;
    }
  >;
  readonly downward603010Config: Readonly<RankV210DownwardConfig>;
  readonly cleanlinessGateConfig: Readonly<{
    readonly adCredibilityRedThreshold: typeof RANK_V215_AD_CREDIBILITY_RED_THRESHOLD;
    readonly minVerifiedRatingsForRedGate: typeof RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS;
    readonly priceBurningFreezeWeeks: typeof RANK_V2_PRICE_BURNING_FREEZE_WEEKS;
    readonly priceBurningDemoteWeeks: typeof RANK_V2_PRICE_BURNING_DEMOTE_WEEKS;
    readonly priceBurningAmberMinRatio: typeof PRICE_BURNING_AMBER_MIN_RATIO;
    readonly priceBurningCrimsonMinRatio: typeof PRICE_BURNING_CRIMSON_MIN_RATIO;
    readonly priceBurningMinAmberOffersPerRepeatedWeek: typeof PRICE_BURNING_MIN_AMBER_OFFERS_PER_REPEATED_WEEK;
    readonly priceBurningExemptPricingModes: typeof PRICE_BURNING_EXEMPT_PRICING_MODES;
    readonly priceBurningDetectionAuthority: typeof PRICE_BURNING_DETECTION_AUTHORITY;
  }>;
}

/** Constitutional invariants locked by High Command approval (V2.15-UNIFIED). */
export const RANK_V215_CONSTITUTIONAL_INVARIANTS = Object.freeze({
  version: RANK_V215_ENGINE_VERSION,
  rankOrder: RANK_V2_ORDER,
  upwardWeights: RANK_V2_UPWARD_WEIGHTS,
  combinedFavoritesActivityCap: RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP,
  weeklyFavoritesTarget: RANK_V2_WEEKLY_FAVORITES_TARGET,
  weeklyTripsTarget: RANK_V2_WEEKLY_TRIPS_TARGET,
  favoriteToTripsEquivalence: RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE,
  downwardWeights: RANK_V210_DOWNWARD_WEIGHTS,
  soleDownwardEngine: 'V2.10-DOWNWARD-603010' as const,
  qualifiedTripMode: QUALIFIED_TRIP_MODE,
  adViewCountsAsFieldActivity: false as const,
  bronzeMinStableQualifiedRiders: BRONZE_MIN_STABLE_QUALIFIED_RIDERS,
  bronzeMinRealFieldTrips: BRONZE_MIN_REAL_FIELD_TRIPS,
  dummyCaptainLinksCountForBronze: TIER_PROGRESSION_V25_INVARIANTS.dummyCaptainLinksCountForBronze,
  captainRecruitmentMode: TIER_PROGRESSION_V25_INVARIANTS.captainRecruitmentMode,
  captainRecruitmentMandatory: false as const,
  diamondSpreadLinkGate: TIER_PROGRESSION_V25_INVARIANTS.diamondSpreadLinkGate,
  peerToPeerNameVisibility: TIER_PROGRESSION_V25_INVARIANTS.peerToPeerNameVisibility,
  inviterViewMaskingRequired: TIER_PROGRESSION_V25_INVARIANTS.inviterViewMaskingRequired,
  phoneExposedToReferrals: TIER_PROGRESSION_V25_INVARIANTS.phoneExposedToReferrals,
  adNucleusEliminated: TIER_PROGRESSION_V25_INVARIANTS.adNucleusEliminated,
  vehicleExcludedFromCaptainRank: true as const,
  surplusMode: 'OPTION_B_FULL_CUMULATIVE_WITH_CONTINUITY' as const,
});

/** Single Source of Truth (SSOT) numeric thresholds approved by High Command (Decisions 1..6). */
export const RANK_V215_APPROVED_CONFIG: RankV215UnifiedGovernanceConfig = Object.freeze({
  version: RANK_V215_ENGINE_VERSION,
  bronzeConfig: Object.freeze({
    minBronzeAdCredibility: RANK_V215_BRONZE_MIN_AD_CREDIBILITY,
  }),
  monthlyConfig: Object.freeze({
    tierThresholds: Object.freeze({
      SILVER: Object.freeze({ minMonthlyAverageScore: 55, minCumulativeGrowthPoints: 300 }),
      GOLD: Object.freeze({ minMonthlyAverageScore: 68, minCumulativeGrowthPoints: 900 }),
      PLATINUM: Object.freeze({ minMonthlyAverageScore: 78, minCumulativeGrowthPoints: 1800 }),
      DIAMOND: Object.freeze({ minMonthlyAverageScore: 78, minCumulativeGrowthPoints: 1800 }),
    }),
  }),
  tierPromotionRules: Object.freeze({
    SILVER: Object.freeze({
      rank: 'SILVER' as const, deferredUntilSpreadLink: false,
      minMonthlyAverageScore: 55, minCumulativeGrowthPoints: 300,
      targetVerifiedFavorites: 15, minVerifiedFavoritesFloor: 8, minBayesianAdCredibility: 0.72,
      requiredConsecutiveMonths: 2, allowPositiveGrowthSecondMonth: true, requiredCleanDays: 0 as const, requireCleanSixtyDays: false,
    }),
    GOLD: Object.freeze({
      rank: 'GOLD' as const, deferredUntilSpreadLink: false,
      minMonthlyAverageScore: 68, minCumulativeGrowthPoints: 900,
      targetVerifiedFavorites: 35, minVerifiedFavoritesFloor: 20, minBayesianAdCredibility: 0.78,
      requiredConsecutiveMonths: 2, allowPositiveGrowthSecondMonth: false, requiredCleanDays: 0 as const, requireCleanSixtyDays: false,
    }),
    PLATINUM: Object.freeze({
      rank: 'PLATINUM' as const, deferredUntilSpreadLink: false,
      minMonthlyAverageScore: 78, minCumulativeGrowthPoints: 1800,
      targetVerifiedFavorites: 65, minVerifiedFavoritesFloor: 40, minBayesianAdCredibility: 0.84,
      requiredConsecutiveMonths: 1, allowPositiveGrowthSecondMonth: false, requiredCleanDays: 30 as const, requireCleanSixtyDays: false,
    }),
    DIAMOND: Object.freeze({
      rank: 'DIAMOND' as const, deferredUntilSpreadLink: false,
      minMonthlyAverageScore: 78, minCumulativeGrowthPoints: 1800,
      targetVerifiedFavorites: 65, minVerifiedFavoritesFloor: 40, minBayesianAdCredibility: 0.84,
      requiredConsecutiveMonths: 2, allowPositiveGrowthSecondMonth: false, requiredCleanDays: 60 as const, requireCleanSixtyDays: true,
    }),
  }),
  surplusCarryoverPolicy: Object.freeze({
    mode: 'OPTION_B_FULL_CUMULATIVE_WITH_CONTINUITY' as const,
    allowCarryoverToHigherTier: true as const,
    carryoverRetentionRatio: 1 as const,
  }),
  downward603010Config: Object.freeze({
    verifiedNegativeRatioThreshold: 0.25,
    inactivityDropTriggerRatio: 0.5,
    freezeScoreThreshold: 30,
    reviewScoreThreshold: 60,
    demotionScoreThreshold: 70,
    minVerifiedRatingsCount: RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS,
    requireReviewConfirmationForDemotion: true,
  }),
  cleanlinessGateConfig: Object.freeze({
    adCredibilityRedThreshold: RANK_V215_AD_CREDIBILITY_RED_THRESHOLD,
    minVerifiedRatingsForRedGate: RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS,
    priceBurningFreezeWeeks: RANK_V2_PRICE_BURNING_FREEZE_WEEKS,
    priceBurningDemoteWeeks: RANK_V2_PRICE_BURNING_DEMOTE_WEEKS,
    priceBurningAmberMinRatio: PRICE_BURNING_AMBER_MIN_RATIO,
    priceBurningCrimsonMinRatio: PRICE_BURNING_CRIMSON_MIN_RATIO,
    priceBurningMinAmberOffersPerRepeatedWeek: PRICE_BURNING_MIN_AMBER_OFFERS_PER_REPEATED_WEEK,
    priceBurningExemptPricingModes: PRICE_BURNING_EXEMPT_PRICING_MODES,
    priceBurningDetectionAuthority: PRICE_BURNING_DETECTION_AUTHORITY,
  }),
});

export type PriceBurningOfferBandV226 = 'EXEMPT_TAXI' | 'NORMAL' | 'AMBER_WARNING' | 'CRIMSON_BLOCK';

/** Pure server-authoritative offer price deviation classifier (Section 44 SSOT). */
export function classifyOfferPriceDeviationV226(params: {
  offeredPrice: number;
  marketReferenceFare: number;
  pricingMode?: string | null;
}): { status: PriceBurningOfferBandV226; deviationRatio: number; serverAuthoritativeOnly: true; shouldDelayNormalOffer: false } {
  const mode = String(params.pricingMode ?? 'FREE').trim().toUpperCase();
  if ((PRICE_BURNING_EXEMPT_PRICING_MODES as readonly string[]).includes(mode)) {
    return { status: 'EXEMPT_TAXI', deviationRatio: 0, serverAuthoritativeOnly: true, shouldDelayNormalOffer: false };
  }
  const ref = Number.isFinite(params.marketReferenceFare) ? params.marketReferenceFare : 0;
  const offer = Number.isFinite(params.offeredPrice) ? params.offeredPrice : 0;
  if (ref <= 0 || offer <= 0) {
    return { status: 'NORMAL', deviationRatio: 0, serverAuthoritativeOnly: true, shouldDelayNormalOffer: false };
  }
  const deviationRatio = Math.max(0, Math.round(((ref - offer) / ref) * 10000) / 10000);
  if (deviationRatio >= PRICE_BURNING_CRIMSON_MIN_RATIO) {
    return { status: 'CRIMSON_BLOCK', deviationRatio, serverAuthoritativeOnly: true, shouldDelayNormalOffer: false };
  }
  if (deviationRatio >= PRICE_BURNING_AMBER_MIN_RATIO) {
    return { status: 'AMBER_WARNING', deviationRatio, serverAuthoritativeOnly: true, shouldDelayNormalOffer: false };
  }
  return { status: 'NORMAL', deviationRatio, serverAuthoritativeOnly: true, shouldDelayNormalOffer: false };
}

/** Aggregates weekly-part AMBER_WARNING counts into repeated weeks (>=2 amber offers/part = 1 repeated week). */
export function countRepeatedPriceBurningWeeksV226(weeklyPartAmberCounts: readonly number[]): {
  repeatedWeeksCount: number;
  isolatedSingleWarningsCount: number;
  totalAmberOffersCount: number;
  minAmberOffersPerRepeatedWeek: typeof PRICE_BURNING_MIN_AMBER_OFFERS_PER_REPEATED_WEEK;
} {
  let repeatedWeeksCount = 0;
  let isolatedSingleWarningsCount = 0;
  let totalAmberOffersCount = 0;
  for (const raw of weeklyPartAmberCounts) {
    const count = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    totalAmberOffersCount += count;
    if (count >= PRICE_BURNING_MIN_AMBER_OFFERS_PER_REPEATED_WEEK) repeatedWeeksCount += 1;
    else if (count === 1) isolatedSingleWarningsCount += 1;
  }
  return {
    repeatedWeeksCount,
    isolatedSingleWarningsCount,
    totalAmberOffersCount,
    minAmberOffersPerRepeatedWeek: PRICE_BURNING_MIN_AMBER_OFFERS_PER_REPEATED_WEEK,
  };
}

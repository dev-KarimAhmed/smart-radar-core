/** Self-contained 5-tier rank hierarchy for V2 (zero import from legacy engine). */
export type RankV2Tier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM' | 'DIAMOND';

export const RANK_V2_ORDER: readonly RankV2Tier[] = Object.freeze([
  'BRONZE',
  'SILVER',
  'GOLD',
  'PLATINUM',
  'DIAMOND',
]);

/** Locked constitutional upward weights: 40% unique favorites + 40% field activity + 20% captain ad credibility. */
export const RANK_V2_UPWARD_WEIGHTS = Object.freeze({
  favorites: 40,
  fieldActivity: 40,
  adCredibility: 20,
} as const);

/** Locked mutual compensation cap between unique favorites and field activity. */
export const RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP = 80 as const;

/** Feature flag locked OFF by default until Operations Director activation. */
export const RANK_ENGINE_V2_DEFAULT_ENABLED = false as const;

export type RankV2DownwardAction =
  | 'NONE'
  | 'PROMOTION_FREEZE'
  | 'ELIGIBILITY_REVIEW'
  | 'DEMOTE';

export type RankV2DownwardReasonCode =
  | 'DOWNWARD_POLICY_PENDING_APPROVAL'
  | 'SUBJECTIVE_IMPRESSION_NO_AUTO_DEMOTION'
  | 'CLEAN_RECORD'
  | 'ELIGIBILITY_REVIEW_REQUIRED_BEFORE_DEMOTION'
  | 'CONFIRMED_ACTUAL_DEMOTION'
  | 'ELIGIBILITY_REVIEW_TRIGGERED'
  | 'PROMOTION_FREEZE_TRIGGERED'
  | 'BELOW_ACTION_THRESHOLDS';

export type RankV2Decision =
  | 'ENGINE_DISABLED'
  | 'CONFIG_PENDING_APPROVAL'
  | 'PROMOTE'
  | 'MAINTAIN'
  | 'PROMOTION_FREEZE'
  | 'ELIGIBILITY_REVIEW'
  | 'DEMOTE';

export interface RankV2BilingualMessage {
  ar: string;
  en: string;
}

/**
 * Separated captain evaluation metrics (travels with captain only).
 * Explicitly distinguishes verified violations from subjective negative impressions.
 */
export interface RankV2CaptainEvaluationInput {
  /** Normalized 0..1 captain ad-credibility score (feeds the 20% upward axis). */
  adCredibilityScore: number;
  /** Verified administrative/compliance violations count. */
  verifiedViolationsCount: number;
  /** Subjective rider negative impressions without verified violation (never auto-demotes alone). */
  subjectiveNegativeImpressionsCount: number;
  /** Repeated price-burning violations against admin-approved market policy (region/service agnostic). */
  priceBurningViolationsCount: number;
  /** Whether human/administrative eligibility review has finalized a demotion decision. */
  reviewConfirmedDemotion?: boolean;
}

/**
 * Separated vehicle evaluation metrics (travels with vehicle entity only).
 * Strictly excluded from captain upward/downward rank eligibility calculations.
 */
export interface RankV2VehicleEvaluationInput {
  vehicleId: string;
  /** Normalized 0..1 vehicle condition score; stored independently of captain rank. */
  vehicleConditionScore: number;
}

/**
 * Permanent cumulative achievement ledger (never reset on promotion or demotion).
 * Tracks exact deductions so compensated surplus is never double-counted.
 */
export interface RankV2AchievementLedger {
  uniqueFavoritesTotal: number;
  completedTripsTotal: number;
  deductedFavoritesForCompensation: number;
  deductedTripsForCompensation: number;
  nonCarryoverFavoritesSurplus: number;
  nonCarryoverTripsSurplus: number;
  processedEntryIds: string[];
}

export interface RankV2AchievementDelta {
  entryId: string;
  uniqueFavoritesAdded: number;
  /** Qualified field trips (AGREED_EXECUTION_OR_COMPLETED; ad-views/ad-watches are strictly excluded). */
  completedTripsAdded: number;
}

export interface RankV2TierRequirement {
  /** Admin-approved required unique favorites for target rank (null = pending approval). */
  requiredUniqueFavorites: number | null;
  /** Admin-approved required completed trips for target rank (null = pending approval). */
  requiredCompletedTrips: number | null;
  /** Admin-approved minimum composite upward score 0..100 (null = pending approval). */
  minCompositeScore: number | null;
}

export interface RankV2SurplusCarryoverPolicy {
  /** Whether remaining post-deduction surplus rolls over to higher-tier criteria (null = pending approval). */
  allowCarryoverToHigherTier: boolean | null;
  /** Optional retention ratio 0..1 approved by Operations Director (null = pending approval). */
  carryoverRetentionRatio: number | null;
}

export interface RankV2DownwardPolicy {
  /** Verified violations threshold triggering PROMOTION_FREEZE (null = pending). */
  freezeTriggerViolations: number | null;
  /** Verified violations threshold triggering ELIGIBILITY_REVIEW (null = pending). */
  reviewTriggerViolations: number | null;
  /** Verified violations threshold eligible for DEMOTE after review (null = pending). */
  demotionTriggerViolations: number | null;
  /** Repeated price-burning threshold triggering PROMOTION_FREEZE (null = pending). */
  priceBurningFreezeThreshold: number | null;
  /** Repeated price-burning threshold triggering ELIGIBILITY_REVIEW (null = pending). */
  priceBurningReviewThreshold: number | null;
  /** Repeated price-burning threshold eligible for DEMOTE after review (null = pending). */
  priceBurningDemotionThreshold: number | null;
  /** Whether actual demotion requires confirmed administrative review. */
  requireReviewConfirmationForDemotion: boolean;
}

/**
 * Config-driven governance matrix. All pending business numbers default to null
 * so the engine never invents unapproved thresholds.
 */
export interface RankV2GovernanceConfig {
  tierRequirements: Record<Exclude<RankV2Tier, 'BRONZE'>, RankV2TierRequirement>;
  surplusCarryoverPolicy: RankV2SurplusCarryoverPolicy;
  downwardPolicy: RankV2DownwardPolicy;
}

export interface RankV2UpwardBreakdown {
  targetRank: Exclude<RankV2Tier, 'BRONZE'>;
  availableFavorites: number;
  availableCompletedTrips: number;
  favoritesDirectScore: number;
  fieldActivityDirectScore: number;
  compensationFavoritesToActivityScore: number;
  compensationActivityToFavoritesScore: number;
  combinedFavoritesAndActivityScore: number;
  adCredibilityScore: number;
  totalUpwardScore: number;
  deductedFavoritesUnits: number;
  deductedTripsUnits: number;
  remainingFavoritesSurplusUnits: number;
  remainingTripsSurplusUnits: number;
  retainedFavoritesSurplusUnits: number;
  retainedTripsSurplusUnits: number;
  vehicleExcludedFromCaptainRank: true;
}

export interface RankV2DownwardEvaluation {
  action: RankV2DownwardAction;
  configPending: boolean;
  triggeredByPriceBurning: boolean;
  triggeredByVerifiedViolations: boolean;
  subjectiveNegativeBlockedAutoDemotion: boolean;
  reasonCode: RankV2DownwardReasonCode;
  explanation: RankV2BilingualMessage;
}

export interface RankV2EvaluationInput {
  captainId: string;
  currentRank: RankV2Tier;
  ledger: RankV2AchievementLedger;
  captainEvaluation: RankV2CaptainEvaluationInput;
  /** Isolated vehicle record; preserved for audit visibility and never mixed into captain rank. */
  vehicleEvaluation?: RankV2VehicleEvaluationInput | null;
}

export interface RankV2EvaluationOptions {
  /** Defaults to RANK_ENGINE_V2_DEFAULT_ENABLED (false). */
  featureEnabled?: boolean;
}

export interface RankV2EvaluationResult {
  engineVersion: 'V2';
  featureEnabled: boolean;
  captainId: string;
  currentRank: RankV2Tier;
  nextRank: RankV2Tier;
  decision: RankV2Decision;
  downwardAction: RankV2DownwardAction;
  upwardBreakdown: RankV2UpwardBreakdown | null;
  downwardEvaluation: RankV2DownwardEvaluation | null;
  updatedLedger: RankV2AchievementLedger;
  vehicleEvaluationIsolated: RankV2VehicleEvaluationInput | null;
  explanation: RankV2BilingualMessage;
}

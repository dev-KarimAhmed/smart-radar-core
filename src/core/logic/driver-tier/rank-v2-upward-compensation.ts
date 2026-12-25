import {
  RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP,
  RANK_V2_UPWARD_WEIGHTS,
  type RankV2AchievementDelta,
  type RankV2AchievementLedger,
  type RankV2CaptainEvaluationInput,
  type RankV2SurplusCarryoverPolicy,
  type RankV2Tier,
  type RankV2TierRequirement,
  type RankV2UpwardBreakdown,
} from './rank-v2-types';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

export function createEmptyAchievementLedger(): RankV2AchievementLedger {
  return {
    uniqueFavoritesTotal: 0,
    completedTripsTotal: 0,
    deductedFavoritesForCompensation: 0,
    deductedTripsForCompensation: 0,
    nonCarryoverFavoritesSurplus: 0,
    nonCarryoverTripsSurplus: 0,
    processedEntryIds: [],
  };
}

/**
 * Applies an achievement increment idempotently.
 * Cumulative totals never decrease and duplicate entryIds are rejected.
 */
export function applyAchievementDelta(
  ledger: RankV2AchievementLedger,
  delta: RankV2AchievementDelta,
): RankV2AchievementLedger {
  if (!delta.entryId || ledger.processedEntryIds.includes(delta.entryId)) {
    return {
      ...ledger,
      processedEntryIds: [...ledger.processedEntryIds],
    };
  }

  const favAdded = Math.max(0, Number.isFinite(delta.uniqueFavoritesAdded) ? delta.uniqueFavoritesAdded : 0);
  const tripsAdded = Math.max(0, Number.isFinite(delta.completedTripsAdded) ? delta.completedTripsAdded : 0);

  return {
    ...ledger,
    uniqueFavoritesTotal: round4(ledger.uniqueFavoritesTotal + favAdded),
    completedTripsTotal: round4(ledger.completedTripsTotal + tripsAdded),
    processedEntryIds: [...ledger.processedEntryIds, delta.entryId],
  };
}

export function isTierRequirementApproved(req: RankV2TierRequirement): boolean {
  return (
    typeof req.requiredUniqueFavorites === 'number' &&
    req.requiredUniqueFavorites > 0 &&
    typeof req.requiredCompletedTrips === 'number' &&
    req.requiredCompletedTrips > 0 &&
    typeof req.minCompositeScore === 'number' &&
    req.minCompositeScore >= 0 &&
    req.minCompositeScore <= 100
  );
}

export function isCarryoverPolicyApproved(policy: RankV2SurplusCarryoverPolicy): boolean {
  if (typeof policy.allowCarryoverToHigherTier !== 'boolean') return false;
  if (!policy.allowCarryoverToHigherTier) return true;
  return (
    typeof policy.carryoverRetentionRatio === 'number' &&
    policy.carryoverRetentionRatio >= 0 &&
    policy.carryoverRetentionRatio <= 1
  );
}

/**
 * Pure 40/40/20 upward calculation with 80% mutual compensation cap and source surplus deduction.
 * - Field activity uses qualified field trips (AGREED_EXECUTION_OR_COMPLETED; ad-views excluded).
 * - Captain ad credibility uses captainEvaluation.adCredibilityScore only (vehicle is excluded).
 */
export function calculateRankV2UpwardBreakdown(params: {
  targetRank: Exclude<RankV2Tier, 'BRONZE'>;
  ledger: RankV2AchievementLedger;
  captainEvaluation: RankV2CaptainEvaluationInput;
  requirement: RankV2TierRequirement;
  carryoverPolicy?: RankV2SurplusCarryoverPolicy;
}): RankV2UpwardBreakdown | null {
  const { targetRank, ledger, captainEvaluation, requirement, carryoverPolicy } = params;
  if (!isTierRequirementApproved(requirement)) {
    return null;
  }

  const favReq = requirement.requiredUniqueFavorites as number;
  const tripsReq = requirement.requiredCompletedTrips as number;

  const availableFavorites = Math.max(
    0,
    round4(
      ledger.uniqueFavoritesTotal -
        ledger.deductedFavoritesForCompensation -
        ledger.nonCarryoverFavoritesSurplus,
    ),
  );
  const availableCompletedTrips = Math.max(
    0,
    round4(
      ledger.completedTripsTotal -
        ledger.deductedTripsForCompensation -
        ledger.nonCarryoverTripsSurplus,
    ),
  );

  const favRatio = availableFavorites / favReq;
  const tripsRatio = availableCompletedTrips / tripsReq;

  const favoritesDirectScore = Math.min(1, favRatio) * RANK_V2_UPWARD_WEIGHTS.favorites;
  const fieldActivityDirectScore = Math.min(1, tripsRatio) * RANK_V2_UPWARD_WEIGHTS.fieldActivity;

  const favSurplusPts = Math.max(0, favRatio - 1) * RANK_V2_UPWARD_WEIGHTS.favorites;
  const tripsSurplusPts = Math.max(0, tripsRatio - 1) * RANK_V2_UPWARD_WEIGHTS.fieldActivity;

  const tripsDeficitPts = RANK_V2_UPWARD_WEIGHTS.fieldActivity - fieldActivityDirectScore;
  const favDeficitPts = RANK_V2_UPWARD_WEIGHTS.favorites - favoritesDirectScore;

  const compFavToActPts = Math.min(favSurplusPts, tripsDeficitPts);
  const compActToFavPts = Math.min(tripsSurplusPts, favDeficitPts);

  const deductedFavoritesUnits = round4((compFavToActPts / RANK_V2_UPWARD_WEIGHTS.favorites) * favReq);
  const deductedTripsUnits = round4((compActToFavPts / RANK_V2_UPWARD_WEIGHTS.fieldActivity) * tripsReq);

  const remainingFavoritesSurplusUnits = Math.max(
    0,
    round4(availableFavorites - favReq - deductedFavoritesUnits),
  );
  const remainingTripsSurplusUnits = Math.max(
    0,
    round4(availableCompletedTrips - tripsReq - deductedTripsUnits),
  );

  const combinedFavoritesAndActivityScore = Math.min(
    RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP,
    favoritesDirectScore + fieldActivityDirectScore + compFavToActPts + compActToFavPts,
  );

  const adCredibilityScore = clamp(captainEvaluation.adCredibilityScore, 0, 1) * RANK_V2_UPWARD_WEIGHTS.adCredibility;
  const totalUpwardScore = round2(combinedFavoritesAndActivityScore + adCredibilityScore);

  const retentionRatio =
    carryoverPolicy?.allowCarryoverToHigherTier && typeof carryoverPolicy.carryoverRetentionRatio === 'number'
      ? clamp(carryoverPolicy.carryoverRetentionRatio, 0, 1)
      : 0;
  const retainedFavoritesSurplusUnits = round4(remainingFavoritesSurplusUnits * retentionRatio);
  const retainedTripsSurplusUnits = round4(remainingTripsSurplusUnits * retentionRatio);

  return {
    targetRank,
    availableFavorites,
    availableCompletedTrips,
    favoritesDirectScore: round2(favoritesDirectScore),
    fieldActivityDirectScore: round2(fieldActivityDirectScore),
    compensationFavoritesToActivityScore: round2(compFavToActPts),
    compensationActivityToFavoritesScore: round2(compActToFavPts),
    combinedFavoritesAndActivityScore: round2(combinedFavoritesAndActivityScore),
    adCredibilityScore: round2(adCredibilityScore),
    totalUpwardScore,
    deductedFavoritesUnits,
    deductedTripsUnits,
    remainingFavoritesSurplusUnits,
    remainingTripsSurplusUnits,
    retainedFavoritesSurplusUnits,
    retainedTripsSurplusUnits,
    vehicleExcludedFromCaptainRank: true,
  };
}

/**
 * Commits compensation deductions and applies carryover retention via non-carryover surplus
 * deduction without ever resetting cumulative totals or storing unread dead fields.
 */
export function commitCompensationAndCarryover(
  ledger: RankV2AchievementLedger,
  breakdown: RankV2UpwardBreakdown,
  policy: RankV2SurplusCarryoverPolicy,
): RankV2AchievementLedger {
  const ratio =
    policy.allowCarryoverToHigherTier && typeof policy.carryoverRetentionRatio === 'number'
      ? clamp(policy.carryoverRetentionRatio, 0, 1)
      : 0;

  const retainedFavSurplus = round4(breakdown.remainingFavoritesSurplusUnits * ratio);
  const retainedTripsSurplus = round4(breakdown.remainingTripsSurplusUnits * ratio);
  const unretainedFavSurplus = round4(breakdown.remainingFavoritesSurplusUnits - retainedFavSurplus);
  const unretainedTripsSurplus = round4(breakdown.remainingTripsSurplusUnits - retainedTripsSurplus);

  return {
    uniqueFavoritesTotal: ledger.uniqueFavoritesTotal,
    completedTripsTotal: ledger.completedTripsTotal,
    deductedFavoritesForCompensation: round4(
      ledger.deductedFavoritesForCompensation + breakdown.deductedFavoritesUnits,
    ),
    deductedTripsForCompensation: round4(
      ledger.deductedTripsForCompensation + breakdown.deductedTripsUnits,
    ),
    nonCarryoverFavoritesSurplus: round4(ledger.nonCarryoverFavoritesSurplus + unretainedFavSurplus),
    nonCarryoverTripsSurplus: round4(ledger.nonCarryoverTripsSurplus + unretainedTripsSurplus),
    processedEntryIds: [...ledger.processedEntryIds],
  };
}

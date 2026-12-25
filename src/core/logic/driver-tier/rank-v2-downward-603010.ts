import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  type RankV2BilingualMessage,
  type RankV2EvaluationOptions,
  type RankV2Tier,
  type RankV2VehicleEvaluationInput,
} from './rank-v2-types';
import {
  RANK_V2_FAVORITES_NET_LOSS_MIN_FLOOR,
  RANK_V2_FAVORITES_NET_LOSS_RATIO,
  RANK_V2_FIRST_MONTH_GRACE_DAYS,
  RANK_V2_INACTIVE_RIDER_EXCLUSION_DAYS,
  RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS,
  calculateThreeMonthPersonalMedian,
  stepDownOneRank,
} from './rank-v2-downward-matrix';

export const RANK_V210_ENGINE_VERSION = 'V2.10-DOWNWARD-603010' as const;

/** Constitutional Pillar (5) downward weights: 60% verified negative + 30% inactivity + 10% favorites removal = 100%. */
export const RANK_V210_DOWNWARD_WEIGHTS = Object.freeze({
  verifiedNegativeRating: 0.6,
  inactivity: 0.3,
  favoritesRemoval: 0.1,
} as const);

export type RankV210DownwardAction =
  | 'ENGINE_DISABLED'
  | 'CONFIG_PENDING_APPROVAL'
  | 'NONE'
  | 'PROMOTION_FREEZE'
  | 'ELIGIBILITY_REVIEW'
  | 'ONE_STEP_DEMOTE';

export interface RankV210DownwardConfig {
  verifiedNegativeRatioThreshold: number | null;
  inactivityDropTriggerRatio: number | null;
  freezeScoreThreshold: number | null;
  reviewScoreThreshold: number | null;
  demotionScoreThreshold: number | null;
  minVerifiedRatingsCount?: number;
  requireReviewConfirmationForDemotion?: boolean;
}

export interface RankV210FavoritesRemovalInput {
  activeFavoritesBase: number;
  totalRemovedInMonth: number;
  removedByDeletedOrInactive90d: number;
  removedUnverifiedZeroTripReferrals?: number;
  newAddedInMonth: number;
}

export interface RankV210DownwardInput {
  captainId: string;
  monthKey: string;
  currentRank: RankV2Tier;
  cumulativeGrowthPoints: number;
  activeTenureDays: number;
  verifiedRatingsCount: number;
  verifiedNegativeRatingsCount: number;
  currentMonthlyTrips: number;
  previousThreeMonthsTrips: readonly number[];
  announcedRegionalSlowdownActive?: boolean;
  favoritesStats: RankV210FavoritesRemovalInput;
  reviewConfirmedDemotion?: boolean;
  /** Isolated vehicle record for audit visibility ONLY; strictly excluded from captain downward score. */
  vehicleEvaluation?: RankV2VehicleEvaluationInput | null;
}

export interface RankV210DownwardResult {
  engineVersion: typeof RANK_V210_ENGINE_VERSION;
  featureEnabled: boolean;
  captainId: string;
  monthKey: string;
  currentRank: RankV2Tier;
  nextRank: RankV2Tier;
  cumulativeGrowthPointsPreserved: number;
  action: RankV210DownwardAction;
  verifiedNegativeAxis: {
    weight: 0.6;
    status: 'CLEAR' | 'INSUFFICIENT_RATINGS_SHIELD' | 'CONFIG_PENDING_APPROVAL' | 'TRIGGERED';
    verifiedRatingsCount: number;
    verifiedNegativeCount: number;
    negativeRatio: number;
    triggered: boolean;
  };
  inactivityAxis: {
    weight: 0.3;
    status: 'CLEAR' | 'FIRST_MONTH_GRACE' | 'REGIONAL_SLOWDOWN_SHIELD' | 'CONFIG_PENDING_APPROVAL' | 'TRIGGERED';
    personalThreeMonthMedian: number | null;
    dropRatio: number;
    triggered: boolean;
  };
  favoritesRemovalAxis: {
    weight: 0.1;
    inactiveExclusionDays: typeof RANK_V2_INACTIVE_RIDER_EXCLUSION_DAYS;
    effectiveRemoved: number;
    netLoss: number;
    dynamicThreshold: number;
    triggered: boolean;
  };
  weightedDownwardScore: number;
  vehicleEvaluationIsolated: RankV2VehicleEvaluationInput | null;
  vehicleExcludedFromCaptainRank: true;
  reasonCode: string;
  explanation: RankV2BilingualMessage;
}

const round2 = (v: number): number => Number(v.toFixed(2));
const round4 = (v: number): number => Number(v.toFixed(4));
const safeNonNegInt = (v: number | undefined): number => Math.max(0, Math.floor(Number.isFinite(v) ? (v as number) : 0));

export function createPendingDownward603010Config(): RankV210DownwardConfig {
  return {
    verifiedNegativeRatioThreshold: null,
    inactivityDropTriggerRatio: null,
    freezeScoreThreshold: null,
    reviewScoreThreshold: null,
    demotionScoreThreshold: null,
    minVerifiedRatingsCount: RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS,
    requireReviewConfirmationForDemotion: true,
  };
}

export function evaluateCaptainDownwardWeightsV210(
  input: RankV210DownwardInput,
  config: RankV210DownwardConfig,
  options?: RankV2EvaluationOptions,
): RankV210DownwardResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const preservedGrowth = round2(Math.max(0, Number.isFinite(input.cumulativeGrowthPoints) ? input.cumulativeGrowthPoints : 0));
  const isolatedVehicle = input.vehicleEvaluation ? { ...input.vehicleEvaluation } : null;

  // Axis 1 (60%): Verified Negative Rating (captain-only; vehicle is strictly excluded)
  const minRatings = Math.max(1, safeNonNegInt(config.minVerifiedRatingsCount ?? RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS));
  const totalVerified = safeNonNegInt(input.verifiedRatingsCount);
  const negativeVerified = Math.min(totalVerified, safeNonNegInt(input.verifiedNegativeRatingsCount));
  const negativeRatio = totalVerified > 0 ? round4(negativeVerified / totalVerified) : 0;
  const negStatus = totalVerified < minRatings
    ? ('INSUFFICIENT_RATINGS_SHIELD' as const)
    : typeof config.verifiedNegativeRatioThreshold !== 'number'
      ? ('CONFIG_PENDING_APPROVAL' as const)
      : negativeRatio >= config.verifiedNegativeRatioThreshold
        ? ('TRIGGERED' as const)
        : ('CLEAR' as const);

  // Axis 2 (30%): Inactivity against 3-month personal median (immune to 72h purge via period counters)
  const personalMedian = calculateThreeMonthPersonalMedian(input.previousThreeMonthsTrips);
  const currentTrips = safeNonNegInt(input.currentMonthlyTrips);
  const dropRatio = personalMedian !== null && personalMedian > 0
    ? round4(Math.max(0, (personalMedian - currentTrips) / personalMedian))
    : 0;
  const inactivityStatus = input.activeTenureDays < RANK_V2_FIRST_MONTH_GRACE_DAYS
    ? ('FIRST_MONTH_GRACE' as const)
    : input.announcedRegionalSlowdownActive === true
      ? ('REGIONAL_SLOWDOWN_SHIELD' as const)
      : typeof config.inactivityDropTriggerRatio !== 'number'
        ? ('CONFIG_PENDING_APPROVAL' as const)
        : personalMedian !== null && dropRatio >= config.inactivityDropTriggerRatio
          ? ('TRIGGERED' as const)
          : ('CLEAR' as const);

  // Axis 3 (10%): Favorites Removal (excludes >90d inactive/deleted & zero-trip referral favorites)
  const activeBase = safeNonNegInt(input.favoritesStats.activeFavoritesBase);
  const excludedRemovals =
    safeNonNegInt(input.favoritesStats.removedByDeletedOrInactive90d) +
    safeNonNegInt(input.favoritesStats.removedUnverifiedZeroTripReferrals);
  const effectiveRemoved = Math.max(0, safeNonNegInt(input.favoritesStats.totalRemovedInMonth) - excludedRemovals);
  const netLoss = Math.max(0, effectiveRemoved - safeNonNegInt(input.favoritesStats.newAddedInMonth));
  const dynamicThreshold = Math.max(RANK_V2_FAVORITES_NET_LOSS_MIN_FLOOR, Math.ceil(activeBase * RANK_V2_FAVORITES_NET_LOSS_RATIO));
  const favoritesTriggered = netLoss >= dynamicThreshold;

  const weightedDownwardScore = round2(
    ((negStatus === 'TRIGGERED' ? RANK_V210_DOWNWARD_WEIGHTS.verifiedNegativeRating : 0) +
      (inactivityStatus === 'TRIGGERED' ? RANK_V210_DOWNWARD_WEIGHTS.inactivity : 0) +
      (favoritesTriggered ? RANK_V210_DOWNWARD_WEIGHTS.favoritesRemoval : 0)) * 100,
  );

  const common = {
    engineVersion: RANK_V210_ENGINE_VERSION, captainId: input.captainId, monthKey: input.monthKey,
    currentRank: input.currentRank, cumulativeGrowthPointsPreserved: preservedGrowth,
    verifiedNegativeAxis: { weight: 0.6 as const, status: negStatus, verifiedRatingsCount: totalVerified, verifiedNegativeCount: negativeVerified, negativeRatio, triggered: negStatus === 'TRIGGERED' },
    inactivityAxis: { weight: 0.3 as const, status: inactivityStatus, personalThreeMonthMedian: personalMedian, dropRatio, triggered: inactivityStatus === 'TRIGGERED' },
    favoritesRemovalAxis: { weight: 0.1 as const, inactiveExclusionDays: RANK_V2_INACTIVE_RIDER_EXCLUSION_DAYS, effectiveRemoved, netLoss, dynamicThreshold, triggered: favoritesTriggered },
    weightedDownwardScore, vehicleEvaluationIsolated: isolatedVehicle, vehicleExcludedFromCaptainRank: true as const,
  };

  if (!featureEnabled) {
    return { ...common, featureEnabled: false, nextRank: input.currentRank, action: 'ENGINE_DISABLED', reasonCode: 'ENGINE_DISABLED', explanation: { ar: 'محرك أوزان التراجع المعزول (V2.10 — 60/30/10) معطّل افتراضياً لحين أمر التفعيل.', en: 'Isolated downward weights engine (V2.10 — 60/30/10) is disabled by default pending activation.' } };
  }

  const configIncomplete =
    negStatus === 'CONFIG_PENDING_APPROVAL' ||
    inactivityStatus === 'CONFIG_PENDING_APPROVAL' ||
    typeof config.freezeScoreThreshold !== 'number' ||
    typeof config.reviewScoreThreshold !== 'number' ||
    typeof config.demotionScoreThreshold !== 'number';
  if (configIncomplete) {
    return { ...common, featureEnabled: true, nextRank: input.currentRank, action: 'CONFIG_PENDING_APPROVAL', reasonCode: 'DOWNWARD_603010_CONFIG_PENDING', explanation: { ar: 'عتبات مصفوفة التراجع (60/30/10) بانتظار اعتماد مدير العمليات في الإعدادات.', en: 'Downward matrix (60/30/10) thresholds are pending Operations Director approval.' } };
  }

  if (weightedDownwardScore >= (config.demotionScoreThreshold as number)) {
    const requireReview = config.requireReviewConfirmationForDemotion !== false;
    if (requireReview && !input.reviewConfirmedDemotion) {
      return { ...common, featureEnabled: true, nextRank: input.currentRank, action: 'ELIGIBILITY_REVIEW', reasonCode: 'REVIEW_REQUIRED_BEFORE_DEMOTION', explanation: { ar: 'تم تحويل الحساب لمراجعة التأهيل قبل الهبوط الفعلي مع حفظ كامل الرصيد التراكمي.', en: 'Referred to eligibility review prior to actual demotion while preserving cumulative growth.' } };
    }
    return { ...common, featureEnabled: true, nextRank: stepDownOneRank(input.currentRank), action: 'ONE_STEP_DEMOTE', reasonCode: 'WEIGHTED_603010_ONE_STEP_DEMOTE', explanation: { ar: 'استيفاء شرط مصفوفة التراجع المعتمدة (60/30/10): هبوط درجة واحدة فقط مع حفظ كامل الرصيد التراكمي.', en: 'Resolved downward matrix (60/30/10) threshold met: one-step demotion with cumulative growth preserved.' } };
  }

  if (weightedDownwardScore >= (config.reviewScoreThreshold as number)) {
    return { ...common, featureEnabled: true, nextRank: input.currentRank, action: 'ELIGIBILITY_REVIEW', reasonCode: 'WEIGHTED_603010_ELIGIBILITY_REVIEW', explanation: { ar: 'تفعيل مراجعة التأهيل بناءً على أوزان التراجع (60/30/10) دون هبوط فوري.', en: 'Eligibility review triggered under downward weights (60/30/10) without immediate demotion.' } };
  }

  if (weightedDownwardScore >= (config.freezeScoreThreshold as number)) {
    return { ...common, featureEnabled: true, nextRank: input.currentRank, action: 'PROMOTION_FREEZE', reasonCode: 'WEIGHTED_603010_PROMOTION_FREEZE', explanation: { ar: 'تجميد مؤقت للترقية فقط وفق أوزان التراجع (60/30/10) مع الإبقاء على الرتبة الحالية.', en: 'Temporary promotion freeze under downward weights (60/30/10) while maintaining current rank.' } };
  }

  return { ...common, featureEnabled: true, nextRank: input.currentRank, action: 'NONE', reasonCode: 'CLEAN_603010_RECORD', explanation: { ar: 'السجل مستقر ضمن مصفوفة التراجع (60/30/10) ولا توجد موجبات تجميد أو هبوط.', en: 'Record is stable under downward weights (60/30/10) with no freeze or demotion triggers.' } };
}

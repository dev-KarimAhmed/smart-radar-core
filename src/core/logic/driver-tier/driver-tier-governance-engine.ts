import {
  CaptainRankTier,
  DriverTierEvaluationInput,
  DriverTierEvaluationResult,
  RankTierCapability,
  TierGovernanceConfig,
} from './driver-tier-types';
import {
  MIN_EVALUATION_RATINGS_THRESHOLD,
  SAFETY_SHIELD_DURATION_DAYS,
  resolveDownwardTransition,
} from './driver-tier-safety-shield';

/** Unified Single Source of Truth rank ladder: BRONZE < SILVER < GOLD < PLATINUM < DIAMOND */
export const RANK_ORDER: CaptainRankTier[] = ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND'];

/** Unified Single Source of Truth rank weights for offer sorting, favorites sorting, and governance. */
export const RANK_WEIGHTS: Readonly<Record<CaptainRankTier, number>> = Object.freeze({
  BRONZE: 1,
  SILVER: 2,
  GOLD: 3,
  PLATINUM: 4,
  DIAMOND: 5,
});

export function normalizeTierRank(rank: unknown): CaptainRankTier {
  const normalized = String(rank || '').toUpperCase().trim();
  if (normalized.includes('DIAMOND') || normalized.includes('ماس')) return 'DIAMOND';
  if (normalized.includes('PLATINUM') || normalized.includes('بلات')) return 'PLATINUM';
  if (normalized.includes('GOLD') || normalized.includes('ذهب')) return 'GOLD';
  if (normalized.includes('SILVER') || normalized.includes('فض')) return 'SILVER';
  return 'BRONZE';
}

export function getCaptainRankWeight(rank: unknown): number {
  return RANK_WEIGHTS[normalizeTierRank(rank)];
}

export const TIER_CAPABILITIES: Record<CaptainRankTier, RankTierCapability> = {
  BRONZE: {
    rank: 'BRONZE',
    rankWeight: 1,
    nameAr: 'البرونزي',
    nameEn: 'Bronze',
    selfPublishSeatsCap: 4,
    adCapacityMin: 5,
    adCapacityMax: 10,
    dispatchPrioritySeconds: 0,
    radarRangeKm: 1.5,
    geographicScope: 'basic',
    slideDurationMode: 'UNIFIED',
    groupParticipationMode: 'shared_groups_and_audiences',
    createsAutomaticFinancialEntitlement: false,
  },
  SILVER: {
    rank: 'SILVER',
    rankWeight: 2,
    nameAr: 'الفضي',
    nameEn: 'Silver',
    selfPublishSeatsCap: 4,
    adCapacityMin: 10,
    adCapacityMax: 15,
    dispatchPrioritySeconds: 1.0,
    radarRangeKm: 1.5,
    geographicScope: 'district_and_adjacent',
    slideDurationMode: 'UNIFIED',
    groupParticipationMode: 'shared_groups_and_audiences',
    createsAutomaticFinancialEntitlement: false,
  },
  GOLD: {
    rank: 'GOLD',
    rankWeight: 3,
    nameAr: 'الذهبي',
    nameEn: 'Gold',
    selfPublishSeatsCap: 4,
    adCapacityMin: 10,
    adCapacityMax: 15,
    dispatchPrioritySeconds: 1.0,
    radarRangeKm: 2.0,
    geographicScope: 'governorate_and_adjacent',
    slideDurationMode: 'UNIFIED',
    groupParticipationMode: 'centrally_organized_groups',
    cabinScreensEnabled: true,
    createsAutomaticFinancialEntitlement: false,
  },
  PLATINUM: {
    rank: 'PLATINUM',
    rankWeight: 4,
    nameAr: 'البلاتيني',
    nameEn: 'Platinum',
    selfPublishSeatsCap: 4,
    adCapacityMin: 10,
    adCapacityMax: 20,
    dispatchPrioritySeconds: 2.5,
    radarRangeKm: 2.5,
    geographicScope: 'governorate_and_adjacent',
    slideDurationMode: 'UNIFIED',
    groupParticipationMode: 'centrally_organized_groups',
    cabinScreensEnabled: true,
    createsAutomaticFinancialEntitlement: false,
  },
  DIAMOND: {
    rank: 'DIAMOND',
    rankWeight: 5,
    nameAr: 'الماسي',
    nameEn: 'Diamond',
    selfPublishSeatsCap: 4,
    adCapacityMin: 20,
    adCapacityMax: 50,
    isFlexibleCapacity: true,
    dispatchPrioritySeconds: 3.5,
    radarRangeKm: 4.0,
    geographicScope: 'nationwide',
    slideDurationMode: 'UNIFIED',
    groupParticipationMode: 'centrally_organized_groups',
    cabinScreensEnabled: true,
    createsAutomaticFinancialEntitlement: false,
  },
};

export const UPWARD_TARGET_FAVORITES: Record<CaptainRankTier, number> = {
  BRONZE: 0,
  SILVER: 5,
  GOLD: 20,
  PLATINUM: 50,
  DIAMOND: 100,
};

/**
 * Default baseline governance config for hybrid evaluation (overridable via Admin Config in DB).
 * Note: Production rank assignment currently executes in Postgres (`public.calculate_sovereign_rank`);
 * hybrid evaluation runs strictly from Admin-approved `TierGovernanceConfig` without unapproved constants.
 */
export const DEFAULT_TIER_GOVERNANCE_CONFIG: TierGovernanceConfig = {
  minEvaluationRatingsThreshold: MIN_EVALUATION_RATINGS_THRESHOLD,
  minEvaluatedTripsThreshold: 5,
  safetyShieldDurationDays: SAFETY_SHIELD_DURATION_DAYS,
  upwardWeights: { favorites: 0.4, activity: 0.35, rating: 0.25 },
  downwardWeights: { negativeRating: 0.6, inactivity: 0.3, favoriteRemoval: 0.1 },
  upwardTargetFavorites: UPWARD_TARGET_FAVORITES,
  upwardScoreThresholds: { SILVER: 30, GOLD: 50, PLATINUM: 70, DIAMOND: 85 },
  downwardBreachScore: 40,
  promotionMaxDownwardScore: 30,
};

function mergeGovernanceConfig(override?: Partial<TierGovernanceConfig>): TierGovernanceConfig {
  if (!override) return DEFAULT_TIER_GOVERNANCE_CONFIG;
  return {
    ...DEFAULT_TIER_GOVERNANCE_CONFIG,
    ...override,
    upwardWeights: { ...DEFAULT_TIER_GOVERNANCE_CONFIG.upwardWeights, ...override.upwardWeights },
    downwardWeights: { ...DEFAULT_TIER_GOVERNANCE_CONFIG.downwardWeights, ...override.downwardWeights },
    upwardTargetFavorites: { ...DEFAULT_TIER_GOVERNANCE_CONFIG.upwardTargetFavorites, ...override.upwardTargetFavorites },
    upwardScoreThresholds: { ...DEFAULT_TIER_GOVERNANCE_CONFIG.upwardScoreThresholds, ...override.upwardScoreThresholds },
  };
}

export function calculateUpwardScore(
  input: DriverTierEvaluationInput,
  configOverride?: Partial<TierGovernanceConfig>,
): number {
  const cfg = mergeGovernanceConfig(configOverride);
  const { uniqueRiderFavoritesCount, fieldActivityAndBroadcastScore, positivePassengerRatingScore } = input.upward;
  const favTarget = Math.max(1, cfg.upwardTargetFavorites.DIAMOND);
  const favNorm = Math.min(1.0, Math.max(0, uniqueRiderFavoritesCount / favTarget));
  const activityNorm = Math.min(1.0, Math.max(0, fieldActivityAndBroadcastScore));
  const ratingNorm = Math.min(1.0, Math.max(0, positivePassengerRatingScore));

  const composite =
    favNorm * cfg.upwardWeights.favorites +
    activityNorm * cfg.upwardWeights.activity +
    ratingNorm * cfg.upwardWeights.rating;
  return Number((composite * 100).toFixed(2));
}

export function calculateDownwardScore(
  input: DriverTierEvaluationInput,
  configOverride?: Partial<TierGovernanceConfig>,
): number {
  const cfg = mergeGovernanceConfig(configOverride);
  const { documentedNegativeRatingScore, inactivityScore, favoriteRemovalScore } = input.downward;
  const negNorm = Math.min(1.0, Math.max(0, documentedNegativeRatingScore));
  const inactNorm = Math.min(1.0, Math.max(0, inactivityScore));
  const favRemNorm = Math.min(1.0, Math.max(0, favoriteRemovalScore));

  const composite =
    negNorm * cfg.downwardWeights.negativeRating +
    inactNorm * cfg.downwardWeights.inactivity +
    favRemNorm * cfg.downwardWeights.favoriteRemoval;
  return Number((composite * 100).toFixed(2));
}

export function evaluateDriverTier(
  input: DriverTierEvaluationInput,
  configOverride?: Partial<TierGovernanceConfig>,
): DriverTierEvaluationResult {
  const cfg = mergeGovernanceConfig(configOverride);
  const nowMs = input.currentTimeMs ?? Date.now();
  const upwardScore = calculateUpwardScore(input, cfg);
  const downwardScore = calculateDownwardScore(input, cfg);

  const isDataSufficient =
    input.ratingsCount >= cfg.minEvaluationRatingsThreshold ||
    input.evaluatedTripsCount >= cfg.minEvaluatedTripsThreshold;

  if (!isDataSufficient) {
    return {
      captainId: input.captainId,
      currentRank: input.currentRank,
      evaluatedRank: input.currentRank,
      decision: 'INSUFFICIENT_DATA',
      isDataSufficient: false,
      upwardScore,
      downwardScore,
      safetyShield: input.activeShield || null,
      capabilities: TIER_CAPABILITIES[input.currentRank],
      explanation: {
        ar: 'بيانات التقييم غير كافية حالياً لاتخاذ قرار تأهيل، يتم الإبقاء على الرتبة الحالية.',
        en: 'Insufficient evaluation data to alter tier; current rank maintained.',
      },
    };
  }

  let candidateRank: CaptainRankTier = 'BRONZE';
  const favs = input.upward.uniqueRiderFavoritesCount;

  if (upwardScore >= cfg.upwardScoreThresholds.DIAMOND && favs >= cfg.upwardTargetFavorites.DIAMOND) candidateRank = 'DIAMOND';
  else if (upwardScore >= cfg.upwardScoreThresholds.PLATINUM && favs >= cfg.upwardTargetFavorites.PLATINUM) candidateRank = 'PLATINUM';
  else if (upwardScore >= cfg.upwardScoreThresholds.GOLD && favs >= cfg.upwardTargetFavorites.GOLD) candidateRank = 'GOLD';
  else if (upwardScore >= cfg.upwardScoreThresholds.SILVER && favs >= cfg.upwardTargetFavorites.SILVER) candidateRank = 'SILVER';

  const currentIndex = RANK_ORDER.indexOf(input.currentRank);
  const candidateIndex = RANK_ORDER.indexOf(candidateRank);

  if (candidateIndex > currentIndex && downwardScore < cfg.promotionMaxDownwardScore) {
    return {
      captainId: input.captainId,
      currentRank: input.currentRank,
      evaluatedRank: candidateRank,
      decision: 'PROMOTE',
      isDataSufficient: true,
      upwardScore,
      downwardScore,
      safetyShield: null,
      capabilities: TIER_CAPABILITIES[candidateRank],
      explanation: {
        ar: `ترقية مستحقة إلى رتبة ${TIER_CAPABILITIES[candidateRank].nameAr}.`,
        en: `Promotion granted to ${TIER_CAPABILITIES[candidateRank].nameEn}.`,
      },
    };
  }

  if (downwardScore >= cfg.downwardBreachScore || candidateIndex < currentIndex) {
    const targetRank =
      candidateIndex < currentIndex ? candidateRank : currentIndex > 0 ? RANK_ORDER[currentIndex - 1] : 'BRONZE';
    const transition = resolveDownwardTransition({
      currentRank: input.currentRank,
      targetRank,
      activeShield: input.activeShield,
      nowMs,
      safetyShieldDurationDays: cfg.safetyShieldDurationDays,
    });

    return {
      captainId: input.captainId,
      currentRank: input.currentRank,
      evaluatedRank: transition.effectiveRank,
      decision: transition.decision,
      isDataSufficient: true,
      upwardScore,
      downwardScore,
      safetyShield: transition.safetyShield,
      capabilities: TIER_CAPABILITIES[transition.effectiveRank],
      explanation: {
        ar: `مؤشرات التراجع نشطة؛ تم تفعيل درع الأمان (${cfg.safetyShieldDurationDays} أيام) والمراجعة البشرية لمنع الهبوط الفوري.`,
        en: `Downward metrics active; ${cfg.safetyShieldDurationDays}-day safety shield and human review enabled.`,
      },
    };
  }

  return {
    captainId: input.captainId,
    currentRank: input.currentRank,
    evaluatedRank: input.currentRank,
    decision: 'MAINTAIN',
    isDataSufficient: true,
    upwardScore,
    downwardScore,
    safetyShield: null,
    capabilities: TIER_CAPABILITIES[input.currentRank],
    explanation: {
      ar: 'الحفاظ على الرتبة الحالية مع استقرار مؤشرات الأداء.',
      en: 'Current rank maintained with stable performance metrics.',
    },
  };
}

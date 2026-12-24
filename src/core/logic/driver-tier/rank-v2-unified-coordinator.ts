import {
  RANK_ENGINE_V2_DEFAULT_ENABLED, RANK_V2_ORDER,
  type RankV2BilingualMessage, type RankV2EvaluationOptions, type RankV2Tier, type RankV2VehicleEvaluationInput,
} from './rank-v2-types';
import { calculateBayesianAdCredibilityScore, type RankV2AdCredibilityInput } from './rank-v2-weekly-monthly';
import {
  RANK_V2_MONTH_START_NEUTRAL_MAX_DAY, evaluateCaptainMonthlyPartsRankV2,
  type RankV2MonthlyPartInput, type RankV2MonthlyPartsEvaluationResult,
} from './rank-v2-monthly-parts';
import { stepDownOneRank } from './rank-v2-downward-matrix';
import {
  evaluateCaptainDownwardWeightsV210, type RankV210DownwardResult, type RankV210FavoritesRemovalInput,
} from './rank-v2-downward-603010';
import {
  evaluateBronzeActivationGate, evaluateTierPromotionCleanlinessGate, formatCaptainReferralVisibility,
  type BronzeActivationResult,
} from './rank-v2-tier-progression-gates';
import { RANK_V2_APPROVED_TIER_MATRIX, type RankV2ApprovedTierSpec } from './rank-v2-tier-matrix';
import {
  RANK_V215_APPROVED_CONFIG, RANK_V215_ENGINE_VERSION, type RankV215UnifiedGovernanceConfig,
} from './rank-v2-unified-config';

export type RankV215UnifiedDecision =
  | 'ENGINE_DISABLED' | 'BRONZE_PENDING' | 'BRONZE_ACTIVATED' | 'MONTH_START_NEUTRAL'
  | 'PROMOTION_FREEZE' | 'ELIGIBILITY_REVIEW' | 'ONE_STEP_DEMOTE'
  | 'DIAMOND_DEFERRED_UNTIL_SPREAD_LINK' | 'PROMOTE' | 'MAINTAIN';

export interface RankV215ContinuityHistory {
  readonly consecutiveQualifyingMonthsPrior: number;
  readonly previousMonthBestTwoScore: number | null;
  readonly previousMonthAccumulatedPoints: number | null;
  readonly cleanLastThirtyDays?: boolean;
  readonly cleanLastSixtyDays: boolean;
}

export interface RankV215UnifiedEvaluationInput {
  readonly captainId: string; readonly year: number; readonly month: number; readonly currentDayOfMonth?: number;
  readonly currentRank: RankV2Tier | 'UNRANKED'; readonly previousCumulativeGrowthPoints: number; readonly activeTenureDays: number;
  readonly parts: readonly RankV2MonthlyPartInput[]; readonly verifiedUniqueFavoritesTotal: number; readonly realFieldTripsTotal: number;
  readonly unverifiedCaptainLinksCount?: number; readonly monthlyAdCredibility: RankV2AdCredibilityInput;
  readonly repeatedPriceBurningWeeksInMonth: number; readonly isolatedSinglePriceWarningsCount?: number;
  readonly previousThreeMonthsTrips: readonly number[]; readonly announcedRegionalSlowdownActive?: boolean;
  readonly favoritesStats: RankV210FavoritesRemovalInput; readonly reviewConfirmedDemotion?: boolean;
  readonly continuity: RankV215ContinuityHistory; readonly vehicleEvaluation?: RankV2VehicleEvaluationInput | null;
}

export interface RankV215UnifiedEvaluationResult {
  readonly engineVersion: typeof RANK_V215_ENGINE_VERSION; readonly featureEnabled: boolean;
  readonly captainId: string; readonly monthKey: string;
  readonly currentRank: RankV2Tier | 'UNRANKED'; readonly nextRank: RankV2Tier | 'UNRANKED';
  readonly decision: RankV215UnifiedDecision; readonly reasonCode: string; readonly downwardSignalsBlocked: boolean;
  readonly cumulativeGrowthPoints: number; readonly surplusCarryoverMode: 'OPTION_B_FULL_CUMULATIVE_WITH_CONTINUITY';
  readonly captainRecruitmentMandatory: false; readonly peerToPeerNameVisibility: 'HIDDEN_ZERO_PEER_VISIBILITY';
  readonly vehicleExcludedFromCaptainRank: true; readonly vehicleEvaluationIsolated: RankV2VehicleEvaluationInput | null;
  readonly bronzeGate: BronzeActivationResult | null; readonly upwardParts: RankV2MonthlyPartsEvaluationResult | null;
  readonly downward603010: RankV210DownwardResult | null; readonly tierEntitlement: RankV2ApprovedTierSpec | null;
  readonly explanation: RankV2BilingualMessage;
}

export { formatCaptainReferralVisibility };

const round2 = (v: number): number => Number(v.toFixed(2));
const safeNonNeg = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);

function getNextTargetRank(currentRank: RankV2Tier): Exclude<RankV2Tier, 'BRONZE'> | null {
  const idx = RANK_V2_ORDER.indexOf(currentRank);
  if (idx < 0 || idx >= RANK_V2_ORDER.length - 1) return null;
  const next = RANK_V2_ORDER[idx + 1];
  return next === 'BRONZE' ? null : next;
}

/**
 * Unified canonical Rank Engine V2.15 coordinator (isolated, Flag OFF by default).
 * Pipeline: Flag Gate -> Bronze Gate -> Days 1-7 Neutral Shield -> Independent Cleanliness Gates
 * (Price Burning + Ad Credibility Red Gate) -> Sole Downward Matrix (V2.10 60/30/10) ->
 * Upward 4-Part Best 2 of 4 + Option B 100% Cumulative Ledger + Continuity Gate.
 */
export function evaluateCaptainUnifiedRankV215(
  input: RankV215UnifiedEvaluationInput,
  options?: RankV2EvaluationOptions,
  config: RankV215UnifiedGovernanceConfig = RANK_V215_APPROVED_CONFIG,
): RankV215UnifiedEvaluationResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const monthKey = `${Math.floor(input.year)}-${String(Math.min(12, Math.max(1, Math.floor(input.month)))).padStart(2, '0')}`;
  const baseCumulative = round2(safeNonNeg(input.previousCumulativeGrowthPoints));
  const isolatedVehicle = input.vehicleEvaluation ? { ...input.vehicleEvaluation } : null;

  const reply = (
    p: Pick<RankV215UnifiedEvaluationResult, 'nextRank' | 'decision' | 'reasonCode' | 'downwardSignalsBlocked' | 'cumulativeGrowthPoints' | 'explanation'> & {
      bronzeGate?: BronzeActivationResult | null;
      upwardParts?: RankV2MonthlyPartsEvaluationResult | null;
      downward603010?: RankV210DownwardResult | null;
    },
  ): RankV215UnifiedEvaluationResult => ({
    engineVersion: RANK_V215_ENGINE_VERSION, featureEnabled, captainId: input.captainId, monthKey,
    currentRank: input.currentRank, nextRank: p.nextRank, decision: p.decision, reasonCode: p.reasonCode,
    downwardSignalsBlocked: p.downwardSignalsBlocked, cumulativeGrowthPoints: round2(p.cumulativeGrowthPoints),
    surplusCarryoverMode: 'OPTION_B_FULL_CUMULATIVE_WITH_CONTINUITY', captainRecruitmentMandatory: false,
    peerToPeerNameVisibility: 'HIDDEN_ZERO_PEER_VISIBILITY', vehicleExcludedFromCaptainRank: true,
    vehicleEvaluationIsolated: isolatedVehicle, bronzeGate: p.bronzeGate ?? null,
    upwardParts: p.upwardParts ?? null, downward603010: p.downward603010 ?? null,
    tierEntitlement: p.nextRank === 'UNRANKED' ? null : RANK_V2_APPROVED_TIER_MATRIX[p.nextRank],
    explanation: p.explanation,
  });

  if (!featureEnabled) {
    return reply({
      nextRank: input.currentRank, decision: 'ENGINE_DISABLED', reasonCode: 'ENGINE_DISABLED',
      downwardSignalsBlocked: true, cumulativeGrowthPoints: baseCumulative,
      explanation: { ar: 'المنسّق الموحّد لمحرك الرتب (V2.15-UNIFIED) معزول ومقفل افتراضياً لحين أمر التفعيل.', en: 'Unified Rank Engine coordinator (V2.15-UNIFIED) is isolated and disabled by default pending activation.' },
    });
  }

  // Stage 0: Bronze activation gate (>=5 verified riders + >=1 real trip + Bayesian credibility; dummy captain links ignored).
  if (input.currentRank === 'UNRANKED') {
    const bronzeGate = evaluateBronzeActivationGate(
      {
        captainAtomicId: input.captainId, qualifiedStableRidersCount: input.verifiedUniqueFavoritesTotal,
        realFieldTripsCount: input.realFieldTripsTotal, adCredibility: input.monthlyAdCredibility,
        unverifiedCaptainLinksCount: input.unverifiedCaptainLinksCount,
      },
      config.bronzeConfig,
      { featureEnabled: true },
    );
    return reply({
      nextRank: bronzeGate.bronzeActivated ? 'BRONZE' : 'UNRANKED',
      decision: bronzeGate.bronzeActivated ? 'BRONZE_ACTIVATED' : 'BRONZE_PENDING',
      reasonCode: bronzeGate.status, downwardSignalsBlocked: true, cumulativeGrowthPoints: baseCumulative,
      bronzeGate, explanation: bronzeGate.explanation,
    });
  }

  const upwardParts = evaluateCaptainMonthlyPartsRankV2(
    {
      captainId: input.captainId, year: input.year, month: input.month, currentDayOfMonth: input.currentDayOfMonth,
      currentRank: input.currentRank, previousCumulativeGrowthPoints: baseCumulative, parts: input.parts,
      vehicleEvaluation: input.vehicleEvaluation,
    },
    config.monthlyConfig,
    { featureEnabled: true },
  );

  // Stage 1: Month-start neutral shield (days 1..7) blocks all downward signals.
  if (typeof input.currentDayOfMonth === 'number' && input.currentDayOfMonth >= 1 && input.currentDayOfMonth <= RANK_V2_MONTH_START_NEUTRAL_MAX_DAY) {
    return reply({
      nextRank: input.currentRank, decision: 'MONTH_START_NEUTRAL', reasonCode: 'MONTH_START_NEUTRAL_DAYS_1_7',
      downwardSignalsBlocked: true, cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints,
      upwardParts, explanation: upwardParts.explanation,
    });
  }

  // Stage 2: Cleanliness gates (Price Burning with mandatory human review + Bayesian Ad Credibility Red Gate).
  const repeatedWeeks = Math.floor(safeNonNeg(input.repeatedPriceBurningWeeksInMonth));
  if (repeatedWeeks >= config.cleanlinessGateConfig.priceBurningDemoteWeeks) {
    const confirmed = Boolean(input.reviewConfirmedDemotion);
    return reply({
      nextRank: confirmed ? stepDownOneRank(input.currentRank) : input.currentRank,
      decision: confirmed ? 'ONE_STEP_DEMOTE' : 'ELIGIBILITY_REVIEW',
      reasonCode: confirmed ? 'PRICE_BURNING_2_WEEKS_DEMOTE' : 'PRICE_BURNING_2_WEEKS_REVIEW_REQUIRED',
      downwardSignalsBlocked: false, cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints, upwardParts,
      explanation: confirmed
        ? { ar: 'تكرار حرق السعر في أسبوعين خلال نفس الشهر وتأكيد المراجعة البشرية: هبوط درجة واحدة مع حفظ كامل الرصيد التراكمي.', en: 'Price burning repeated across 2 weeks in the same month with confirmed human review: one-step demotion with full cumulative growth preserved.' }
        : { ar: 'تكرار حرق السعر في أسبوعين خلال نفس الشهر: إحالة لمراجعة التأهيل البشرية وتبليغ الكابتن عبر التقرير الأسبوعي قبل أي هبوط مع حفظ الرصيد التراكمي.', en: 'Price burning repeated across 2 weeks in the same month: referred to mandatory human eligibility review via the weekly report prior to any demotion, with cumulative growth preserved.' },
    });
  }
  if (repeatedWeeks >= config.cleanlinessGateConfig.priceBurningFreezeWeeks) {
    return reply({
      nextRank: input.currentRank, decision: 'PROMOTION_FREEZE', reasonCode: 'PRICE_BURNING_1_WEEK_FREEZE',
      downwardSignalsBlocked: false, cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints, upwardParts,
      explanation: { ar: 'تكرار حرق السعر خلال أسبوع واحد في الشهر: تجميد الترقية لنهاية الشهر عبر التقرير الأسبوعي مع حفظ الرتبة والرصيد التراكمي.', en: 'Price burning repeated in 1 week of the month: promotion frozen through month-end via the weekly report while preserving rank and cumulative growth.' },
    });
  }

  const bayesian = calculateBayesianAdCredibilityScore(input.monthlyAdCredibility);
  const totalRatings = Math.floor(safeNonNeg(input.monthlyAdCredibility.totalRatingsCount));
  if (totalRatings >= config.cleanlinessGateConfig.minVerifiedRatingsForRedGate && bayesian.normalized < config.cleanlinessGateConfig.adCredibilityRedThreshold) {
    return reply({
      nextRank: input.currentRank, decision: 'ELIGIBILITY_REVIEW', reasonCode: 'AD_CREDIBILITY_RED_GATE',
      downwardSignalsBlocked: false, cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints, upwardParts,
      explanation: { ar: 'بوابة مصداقية الإعلان الحمراء: هبوط مؤشر بيز دون 0.60 بعد 5 تقييمات موثّقة يستوجب مراجعة التأهيل.', en: 'Ad credibility red gate: Bayesian score below 0.60 with at least 5 verified ratings requires eligibility review.' },
    });
  }

  // Stage 3: Sole constitutional downward engine (V2.10 — 60/30/10, vehicle strictly 0%).
  const currentMonthlyTrips = upwardParts.partBreakdowns.reduce((sum, p) => sum + p.rawQualifiedTrips, 0);
  const compliantCount = Math.min(totalRatings, Math.floor(safeNonNeg(input.monthlyAdCredibility.compliantRatingsCount)));
  const downward603010 = evaluateCaptainDownwardWeightsV210(
    {
      captainId: input.captainId, monthKey, currentRank: input.currentRank,
      cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints, activeTenureDays: input.activeTenureDays,
      verifiedRatingsCount: totalRatings, verifiedNegativeRatingsCount: Math.max(0, totalRatings - compliantCount),
      currentMonthlyTrips, previousThreeMonthsTrips: input.previousThreeMonthsTrips,
      announcedRegionalSlowdownActive: input.announcedRegionalSlowdownActive,
      favoritesStats: input.favoritesStats, reviewConfirmedDemotion: input.reviewConfirmedDemotion,
      vehicleEvaluation: input.vehicleEvaluation,
    },
    config.downward603010Config,
    { featureEnabled: true },
  );

  if (downward603010.action === 'ONE_STEP_DEMOTE' || downward603010.action === 'ELIGIBILITY_REVIEW' || downward603010.action === 'PROMOTION_FREEZE') {
    return reply({
      nextRank: downward603010.nextRank, decision: downward603010.action, reasonCode: downward603010.reasonCode,
      downwardSignalsBlocked: false, cumulativeGrowthPoints: downward603010.cumulativeGrowthPointsPreserved,
      upwardParts, downward603010, explanation: downward603010.explanation,
    });
  }

  // Stage 4: Upward promotion (Best 2 of 4 + Option B 100% cumulative + Favorites floor + Credibility + Continuity).
  const targetRank = getNextTargetRank(input.currentRank);
  if (!targetRank) {
    return reply({
      nextRank: input.currentRank, decision: 'MAINTAIN', reasonCode: 'TOP_RANK_MAINTAINED',
      downwardSignalsBlocked: false, cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints,
      upwardParts, downward603010, explanation: upwardParts.explanation,
    });
  }

  evaluateTierPromotionCleanlinessGate(
    { targetRank, repeatedPriceBurningWeeksInMonth: repeatedWeeks, isolatedSinglePriceWarningsCount: input.isolatedSinglePriceWarningsCount },
    { featureEnabled: true },
  );

  const rule = config.tierPromotionRules[targetRank];
  const scoreOk = upwardParts.monthlyBestTwoAverageScore >= (rule.minMonthlyAverageScore as number);
  const cumulativeOk = upwardParts.cumulativeGrowthPoints >= (rule.minCumulativeGrowthPoints as number);
  const favoritesFloorOk = safeNonNeg(input.verifiedUniqueFavoritesTotal) >= (rule.minVerifiedFavoritesFloor as number);
  const credibilityOk = totalRatings < config.cleanlinessGateConfig.minVerifiedRatingsForRedGate || bayesian.normalized >= (rule.minBayesianAdCredibility as number);
  const positiveGrowthVsPrior = input.continuity.previousMonthBestTwoScore !== null && upwardParts.monthlyBestTwoAverageScore > input.continuity.previousMonthBestTwoScore;
  const consecutiveOk = input.continuity.consecutiveQualifyingMonthsPrior + 1 >= rule.requiredConsecutiveMonths;
  const cleanDaysOk = rule.requiredCleanDays === 60
    ? input.continuity.cleanLastSixtyDays
    : rule.requiredCleanDays === 30
      ? (input.continuity.cleanLastThirtyDays ?? input.continuity.cleanLastSixtyDays)
      : true;
  const continuityOk = (consecutiveOk || (rule.allowPositiveGrowthSecondMonth && positiveGrowthVsPrior)) && cleanDaysOk;
  const promoted = scoreOk && cumulativeOk && favoritesFloorOk && credibilityOk && continuityOk;

  return reply({
    nextRank: promoted ? targetRank : input.currentRank, decision: promoted ? 'PROMOTE' : 'MAINTAIN',
    reasonCode: promoted ? `UNIFIED_V215_PROMOTED_TO_${targetRank}` : 'UNIFIED_V215_THRESHOLDS_OR_CONTINUITY_NOT_MET',
    downwardSignalsBlocked: false, cumulativeGrowthPoints: upwardParts.cumulativeGrowthPoints, upwardParts, downward603010,
    explanation: promoted
      ? { ar: `ترقية مستحقة إلى رتبة ${RANK_V2_APPROVED_TIER_MATRIX[targetRank].displayName.ar} وفق المرجعية الموحدة (V2.15) وبمسار التميز الميداني دون اشتراط تجنيد كباتن.`, en: `Eligible promotion to ${RANK_V2_APPROVED_TIER_MATRIX[targetRank].displayName.en} under V2.15-UNIFIED via field excellence without mandatory captain recruitment.` }
      : { ar: 'الإبقاء على الرتبة الحالية مع حفظ 100% من الرصيد التراكمي (خيار ب) لحين استيفاء العتبات أو شرط الاستمرارية والسجل النظيف.', en: 'Current rank maintained with 100% cumulative growth preserved (Option B) until numeric thresholds, continuity, and clean-record requirements are met.' },
  });
}

import {
  RANK_ENGINE_V2_DEFAULT_ENABLED, RANK_V2_ORDER,
  type RankV2BilingualMessage, type RankV2EvaluationOptions, type RankV2Tier, type RankV2VehicleEvaluationInput,
} from './rank-v2-types';
import {
  RANK_V2_WEEKLY_TRIPS_TARGET, calculateBayesianAdCredibilityScore, type RankV2AdCredibilityInput,
} from './rank-v2-weekly-monthly';
import { RANK_V2_MONTH_START_NEUTRAL_MAX_DAY } from './rank-v2-monthly-parts';

/**
 * @deprecated Legacy V2.2 40/40/20 downward matrix superseded by `rank-v2-unified-coordinator.ts`
 * + `rank-v2-downward-603010.ts` (V2.15/V2.18 — human review mandatory). Kept for shared constants under Law 99.
 */
export const RANK_V2_DOWNWARD_MATRIX_WEIGHTS = Object.freeze({ priceBurning: 0.4, activityDrop: 0.4, favoritesNetLoss: 0.2 });
export const RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS = 5 as const;
export const RANK_V2_FIRST_MONTH_GRACE_DAYS = 30 as const;
export const RANK_V2_FAVORITES_NET_LOSS_MIN_FLOOR = 8 as const;
export const RANK_V2_FAVORITES_NET_LOSS_RATIO = 0.1 as const;
export const RANK_V2_INACTIVE_RIDER_EXCLUSION_DAYS = 90 as const;
export const RANK_V2_PRICE_BURNING_FREEZE_WEEKS = 1 as const;
export const RANK_V2_PRICE_BURNING_DEMOTE_WEEKS = 2 as const;

export type RankV2DownwardMatrixAction =
  | 'ENGINE_DISABLED' | 'CONFIG_PENDING_APPROVAL' | 'NONE' | 'PROMOTION_FREEZE' | 'ELIGIBILITY_REVIEW' | 'ONE_STEP_DEMOTE';

export interface RankV2DownwardMatrixConfig {
  adCredibilityRedThreshold: number | null;
  activityDropTriggerRatio: number | null;
  minVerifiedRatingsForTopGate?: number;
  weightedDemotionScoreThreshold?: number | null;
}

export interface RankV2FavoritesRemovalInput {
  activeFavoritesBase: number;
  totalRemovedInMonth: number;
  removedByDeletedOrInactive90d: number;
  newAddedInMonth: number;
}

export interface RankV2DownwardMatrixInput {
  captainId: string;
  monthKey: string;
  currentRank: RankV2Tier;
  cumulativeGrowthPoints: number;
  currentDayOfMonth?: number;
  activeTenureDays: number;
  adCredibility: RankV2AdCredibilityInput;
  repeatedPriceBurningWeeksInMonth: number;
  currentMonthlyBestTwoActivity: number;
  previousThreeMonthsActivity: readonly number[];
  currentWeeklyQualifiedTrips: number;
  announcedRegionalSlowdownActive?: boolean;
  favoritesStats: RankV2FavoritesRemovalInput;
  vehicleEvaluation?: RankV2VehicleEvaluationInput | null;
}

export interface RankV2DownwardMatrixResult {
  engineVersion: 'V2.2-DOWNWARD-MATRIX';
  featureEnabled: boolean;
  captainId: string;
  monthKey: string;
  currentRank: RankV2Tier;
  nextRank: RankV2Tier;
  cumulativeGrowthPointsPreserved: number;
  action: RankV2DownwardMatrixAction;
  topGate: { status: 'CLEAR' | 'INSUFFICIENT_RATINGS_SHIELD' | 'CONFIG_PENDING_APPROVAL' | 'ELIGIBILITY_REVIEW'; bayesianNormalized: number; totalRatingsCount: number; minRequiredRatings: number };
  priceBurningAxis: { weight: 0.4; repeatedWeeksInMonth: number; stepAction: 'NONE' | 'PROMOTION_FREEZE' | 'ONE_STEP_DEMOTE'; triggered: boolean };
  activityDropAxis: { weight: 0.4; status: 'CLEAR' | 'FIRST_MONTH_GRACE' | 'MONTH_START_NEUTRAL' | 'NUMERIC_THRESHOLD_MET' | 'CONFIG_PENDING_APPROVAL' | 'TRIGGERED'; personalThreeMonthMedian: number | null; dropRatio: number; triggered: boolean };
  favoritesNetLossAxis: { weight: 0.2; effectiveRemoved: number; netLoss: number; dynamicThreshold: number; triggered: boolean };
  weightedRiskScore: number;
  excusesExcludedFromEvaluation: true;
  numericOnlyOutput: true;
  vehicleEvaluationIsolated: RankV2VehicleEvaluationInput | null;
  vehicleExcludedFromCaptainRank: true;
  reasonCode: string;
  explanation: RankV2BilingualMessage;
}

const round2 = (v: number): number => Number(v.toFixed(2));
const round4 = (v: number): number => Number(v.toFixed(4));

export function createPendingDownwardMatrixConfig(): RankV2DownwardMatrixConfig {
  return { adCredibilityRedThreshold: null, activityDropTriggerRatio: null, minVerifiedRatingsForTopGate: RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS, weightedDemotionScoreThreshold: null };
}

export function stepDownOneRank(currentRank: RankV2Tier): RankV2Tier {
  const idx = RANK_V2_ORDER.indexOf(currentRank);
  return idx <= 0 ? 'BRONZE' : RANK_V2_ORDER[idx - 1];
}

export function calculateThreeMonthPersonalMedian(previousMonths: readonly number[]): number | null {
  const clean = previousMonths.filter((v) => Number.isFinite(v) && v >= 0).slice(-3).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return round2(clean[0]);
  if (clean.length === 2) return round2((clean[0] + clean[1]) / 2);
  return round2(clean[1]);
}

export function evaluateCaptainDownwardMatrixV22(
  input: RankV2DownwardMatrixInput,
  config: RankV2DownwardMatrixConfig,
  options?: RankV2EvaluationOptions,
): RankV2DownwardMatrixResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const preservedGrowth = round2(Math.max(0, Number.isFinite(input.cumulativeGrowthPoints) ? input.cumulativeGrowthPoints : 0));
  const isolatedVehicle = input.vehicleEvaluation ? { ...input.vehicleEvaluation } : null;
  const minRatings = Math.max(1, Math.floor(config.minVerifiedRatingsForTopGate ?? RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS));

  const credibility = calculateBayesianAdCredibilityScore(input.adCredibility);
  const totalRatings = Math.max(0, Math.floor(Number.isFinite(input.adCredibility.totalRatingsCount) ? input.adCredibility.totalRatingsCount : 0));
  const topGateStatus = totalRatings < minRatings
    ? ('INSUFFICIENT_RATINGS_SHIELD' as const)
    : typeof config.adCredibilityRedThreshold !== 'number'
      ? ('CONFIG_PENDING_APPROVAL' as const)
      : credibility.normalized < config.adCredibilityRedThreshold
        ? ('ELIGIBILITY_REVIEW' as const)
        : ('CLEAR' as const);

  const repeatedWeeks = Math.max(0, Math.floor(Number.isFinite(input.repeatedPriceBurningWeeksInMonth) ? input.repeatedPriceBurningWeeksInMonth : 0));
  const priceStepAction = repeatedWeeks >= RANK_V2_PRICE_BURNING_DEMOTE_WEEKS
    ? ('ONE_STEP_DEMOTE' as const)
    : repeatedWeeks >= RANK_V2_PRICE_BURNING_FREEZE_WEEKS
      ? ('PROMOTION_FREEZE' as const)
      : ('NONE' as const);

  const numericThresholdMet =
    input.currentWeeklyQualifiedTrips >= RANK_V2_WEEKLY_TRIPS_TARGET || input.announcedRegionalSlowdownActive === true;

  const personalMedian = calculateThreeMonthPersonalMedian(input.previousThreeMonthsActivity);
  const currentAct = Math.max(0, Number.isFinite(input.currentMonthlyBestTwoActivity) ? input.currentMonthlyBestTwoActivity : 0);
  const dropRatio = personalMedian !== null && personalMedian > 0 ? round4(Math.max(0, (personalMedian - currentAct) / personalMedian)) : 0;
  const isMonthStart = typeof input.currentDayOfMonth === 'number' && input.currentDayOfMonth >= 1 && input.currentDayOfMonth <= RANK_V2_MONTH_START_NEUTRAL_MAX_DAY;
  const activityStatus = input.activeTenureDays < RANK_V2_FIRST_MONTH_GRACE_DAYS
    ? ('FIRST_MONTH_GRACE' as const)
    : isMonthStart
      ? ('MONTH_START_NEUTRAL' as const)
      : numericThresholdMet
        ? ('NUMERIC_THRESHOLD_MET' as const)
        : typeof config.activityDropTriggerRatio !== 'number'
          ? ('CONFIG_PENDING_APPROVAL' as const)
          : personalMedian !== null && dropRatio >= config.activityDropTriggerRatio
            ? ('TRIGGERED' as const)
            : ('CLEAR' as const);

  const activeBase = Math.max(0, Math.floor(Number.isFinite(input.favoritesStats.activeFavoritesBase) ? input.favoritesStats.activeFavoritesBase : 0));
  const effectiveRemoved = Math.max(0, Math.floor(input.favoritesStats.totalRemovedInMonth || 0) - Math.floor(input.favoritesStats.removedByDeletedOrInactive90d || 0));
  const netLoss = Math.max(0, effectiveRemoved - Math.max(0, Math.floor(input.favoritesStats.newAddedInMonth || 0)));
  const dynamicThreshold = Math.max(RANK_V2_FAVORITES_NET_LOSS_MIN_FLOOR, Math.ceil(activeBase * RANK_V2_FAVORITES_NET_LOSS_RATIO));
  const favoritesTriggered = netLoss >= dynamicThreshold;

  const weightedRiskScore = round2(
    ((priceStepAction !== 'NONE' ? RANK_V2_DOWNWARD_MATRIX_WEIGHTS.priceBurning : 0) +
      (activityStatus === 'TRIGGERED' ? RANK_V2_DOWNWARD_MATRIX_WEIGHTS.activityDrop : 0) +
      (favoritesTriggered ? RANK_V2_DOWNWARD_MATRIX_WEIGHTS.favoritesNetLoss : 0)) * 100,
  );

  const common = {
    engineVersion: 'V2.2-DOWNWARD-MATRIX' as const, captainId: input.captainId, monthKey: input.monthKey,
    currentRank: input.currentRank, cumulativeGrowthPointsPreserved: preservedGrowth,
    topGate: { status: topGateStatus, bayesianNormalized: credibility.normalized, totalRatingsCount: totalRatings, minRequiredRatings: minRatings },
    priceBurningAxis: { weight: 0.4 as const, repeatedWeeksInMonth: repeatedWeeks, stepAction: priceStepAction, triggered: priceStepAction !== 'NONE' },
    activityDropAxis: { weight: 0.4 as const, status: activityStatus, personalThreeMonthMedian: personalMedian, dropRatio, triggered: activityStatus === 'TRIGGERED' },
    favoritesNetLossAxis: { weight: 0.2 as const, effectiveRemoved, netLoss, dynamicThreshold, triggered: favoritesTriggered },
    weightedRiskScore, excusesExcludedFromEvaluation: true as const, numericOnlyOutput: true as const,
    vehicleEvaluationIsolated: isolatedVehicle, vehicleExcludedFromCaptainRank: true as const,
  };

  if (!featureEnabled) {
    return {
      ...common, featureEnabled: false, nextRank: input.currentRank, action: 'ENGINE_DISABLED', reasonCode: 'ENGINE_DISABLED',
      explanation: { ar: 'مصفوفة التراجع الدستورية (V2.2) معطّلة افتراضياً لحين أمر التفعيل الرسمي.', en: 'Constitutional downward matrix (V2.2) is disabled by default pending official activation.' },
    };
  }
  if (topGateStatus === 'ELIGIBILITY_REVIEW') {
    return {
      ...common, featureEnabled: true, nextRank: input.currentRank, action: 'ELIGIBILITY_REVIEW', reasonCode: 'AD_CREDIBILITY_TOP_GATE',
      explanation: { ar: 'البوابة العليا لمصداقية الإعلان: تم التحويل لمراجعة التأهيل حمايةً لجودة المنصة.', en: 'Ad credibility top gate: referred to eligibility review to protect platform trust.' },
    };
  }
  if (priceStepAction === 'ONE_STEP_DEMOTE') {
    return {
      ...common, featureEnabled: true, nextRank: stepDownOneRank(input.currentRank), action: 'ONE_STEP_DEMOTE', reasonCode: 'PRICE_BURNING_MONTH_2_DEMOTE',
      explanation: { ar: 'تكرار حرق السعر خلال أسبوعين في نفس الشهر: هبوط درجة واحدة فقط مع حفظ كامل رصيدك التراكمي.', en: 'Price-burning repeated across 2 weeks in the same month: one-step demotion applied with cumulative achievements preserved.' },
    };
  }
  if (priceStepAction === 'PROMOTION_FREEZE') {
    return {
      ...common, featureEnabled: true, nextRank: input.currentRank, action: 'PROMOTION_FREEZE', reasonCode: 'PRICE_BURNING_WEEK_1_FREEZE',
      explanation: { ar: 'تنبيه تكرار حرق السعر خلال الأسبوع: تم تجميد الترقية لنهاية الشهر مع حفظ رتبتك الحالية.', en: 'Weekly price-burning repetition notice: promotion frozen for the remainder of the month while preserving your current rank.' },
    };
  }
  if (topGateStatus === 'CONFIG_PENDING_APPROVAL' || activityStatus === 'CONFIG_PENDING_APPROVAL') {
    return {
      ...common, featureEnabled: true, nextRank: input.currentRank, action: 'CONFIG_PENDING_APPROVAL', reasonCode: 'DOWNWARD_THRESHOLDS_PENDING_APPROVAL',
      explanation: { ar: 'عتبات البوابة العليا وانخفاض النشاط بانتظار اعتماد مدير العمليات في الإعدادات.', en: 'Top gate and activity drop thresholds are pending Operations Director approval.' },
    };
  }
  if (typeof config.weightedDemotionScoreThreshold === 'number' && weightedRiskScore >= config.weightedDemotionScoreThreshold) {
    return {
      ...common, featureEnabled: true, nextRank: stepDownOneRank(input.currentRank), action: 'ONE_STEP_DEMOTE', reasonCode: 'WEIGHTED_MATRIX_ONE_STEP_DEMOTE',
      explanation: { ar: 'تحقق شرط مصفوفة التراجع الموزونة (40/40/20): هبوط درجة واحدة فقط مع حفظ الرصيد التراكمي.', en: 'Weighted downward matrix (40/40/20) threshold met: one-step demotion with cumulative growth preserved.' },
    };
  }
  if (activityStatus === 'TRIGGERED' || favoritesTriggered) {
    return {
      ...common, featureEnabled: true, nextRank: input.currentRank, action: 'PROMOTION_FREEZE',
      reasonCode: favoritesTriggered ? 'FAVORITES_NET_LOSS_TRIGGERED' : 'ACTIVITY_DROP_FREEZE',
      explanation: favoritesTriggered
        ? { ar: 'رصد صافي مسح متكرر من المفضلة دون نمو تعويضي (بعد استبعاد الحسابات غير النشطة لأكثر من 90 يوماً).', en: 'Net favorites removal threshold reached without offsetting growth (excluding accounts inactive for over 90 days).' }
        : { ar: 'انخفاض ملحوظ عن متوسط نشاطك الشخصي لآخر 3 أشهر: تجميد الترقية مؤقتاً دون هبوط فوري.', en: 'Noticeable drop below your 3-month personal median activity: temporary promotion freeze without immediate demotion.' },
    };
  }

  return {
    ...common, featureEnabled: true, nextRank: input.currentRank, action: 'NONE',
    reasonCode: 'CLEAN_DOWNWARD_RECORD',
    explanation: {
      ar: 'السجل الرقمي مستقر ولا توجد موجبات تجميد أو مراجعة أو هبوط.',
      en: 'Numeric record is stable with no freeze, review, or demotion triggers.',
    },
  };
}

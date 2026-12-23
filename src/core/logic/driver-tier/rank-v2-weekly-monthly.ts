import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP,
  RANK_V2_ORDER,
  RANK_V2_UPWARD_WEIGHTS,
  type RankV2BilingualMessage,
  type RankV2EvaluationOptions,
  type RankV2Tier,
  type RankV2VehicleEvaluationInput,
} from './rank-v2-types';

/** Locked symmetric weekly constants: 5 favorites = 40% (8%/fav), 40 agreed execution trips = 40% (1%/trip). */
export const RANK_V2_WEEKLY_FAVORITES_TARGET = 5 as const;
export const RANK_V2_WEEKLY_TRIPS_TARGET = 40 as const;
export const RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE = 8 as const;
export const RANK_V2_AD_CREDIBILITY_PRIOR_MEAN = 0.8 as const;
export const RANK_V2_AD_CREDIBILITY_PRIOR_WEIGHT = 3 as const;
export const RANK_V2_MAX_ANNOUNCED_SLOWDOWN_RELIEF = 0.3 as const;

export const RANK_V2_QUALIFYING_EXECUTION_STATUSES: readonly string[] = Object.freeze([
  'ACCEPTED', 'ARRIVED', 'STARTED', 'TRIP_ACTIVE', 'ACTIVE', 'IN_PROGRESS', 'COMPLETED',
]);

export interface RankV2TripActivityRecord {
  tripId: string;
  status: string;
  enteredAgreementAndExecution?: boolean;
  eventType?: 'trip' | 'ad_view' | 'ad_watch';
}

export interface RankV2AdCredibilityInput { compliantRatingsCount: number; totalRatingsCount: number }
export interface RankV2AnnouncedSlowdownRelief { active: boolean; reliefRatio: number; regionLabel?: string }

export interface RankV2WeeklyPerformanceInput {
  weekKey: string;
  uniqueWeeklyFavorites: number;
  qualifiedExecutionTripsCount?: number;
  tripRecords?: readonly RankV2TripActivityRecord[];
  adCredibility: RankV2AdCredibilityInput;
  announcedSlowdownRelief?: RankV2AnnouncedSlowdownRelief | null;
}

export interface RankV2WeeklyBreakdown {
  weekKey: string;
  uniqueWeeklyFavorites: number;
  qualifiedExecutionTrips: number;
  effectiveTripsTarget: number;
  slowdownReliefAppliedRatio: number;
  favoritesRawPoints: number;
  fieldActivityRawPoints: number;
  combinedFavoritesAndActivityScore: number;
  saturationAutoCompensated: boolean;
  adCredibilityNormalized: number;
  adCredibilityScore: number;
  weeklyTotalScore: number;
  vehicleExcludedFromCaptainRank: true;
  excusesOrJustificationsExposed?: false;
  numericStatusCode?: 'NUMERIC_GROWTH_RECORDED';
  statusNote: RankV2BilingualMessage;
}

export interface RankV2MonthlyTierThreshold {
  minMonthlyAverageScore: number | null;
  minCumulativeGrowthPoints: number | null;
}

export interface RankV2MonthlyGovernanceConfig {
  tierThresholds: Record<Exclude<RankV2Tier, 'BRONZE'>, RankV2MonthlyTierThreshold>;
}

export interface RankV2MonthlyEvaluationInput {
  captainId: string;
  monthKey: string;
  currentRank: RankV2Tier;
  previousCumulativeGrowthPoints: number;
  weeks: readonly RankV2WeeklyPerformanceInput[];
  vehicleEvaluation?: RankV2VehicleEvaluationInput | null;
}

export interface RankV2MonthlyEvaluationResult {
  engineVersion: 'V2.1-WEEKLY-MONTHLY';
  featureEnabled: boolean;
  captainId: string;
  monthKey: string;
  currentRank: RankV2Tier;
  nextRank: RankV2Tier;
  decision: 'ENGINE_DISABLED' | 'CONFIG_PENDING_APPROVAL' | 'PROMOTE' | 'MAINTAIN';
  weeklyBreakdowns: RankV2WeeklyBreakdown[];
  monthlyAccumulatedPoints: number;
  monthlyAverageScore: number;
  cumulativeGrowthPoints: number;
  vehicleEvaluationIsolated: RankV2VehicleEvaluationInput | null;
  explanation: RankV2BilingualMessage;
}

const round2 = (v: number): number => Number(v.toFixed(2));
const round4 = (v: number): number => Number(v.toFixed(4));
const clamp = (v: number, min: number, max: number): number => (!Number.isFinite(v) ? min : Math.min(max, Math.max(min, v)));

/** Field Activity counts agreed trips that entered execution (whether completed or not); ads stay excluded. */
export function isTripQualifiedForFieldActivity(record: RankV2TripActivityRecord): boolean {
  if (!record || !record.tripId || !record.tripId.trim()) return false;
  if (record.eventType === 'ad_view' || record.eventType === 'ad_watch') return false;
  if (record.enteredAgreementAndExecution === true) return true;
  return RANK_V2_QUALIFYING_EXECUTION_STATUSES.includes(String(record.status || '').toUpperCase().trim());
}

export function countQualifiedWeeklyFieldTrips(records: readonly RankV2TripActivityRecord[]): number {
  const seen = new Set<string>();
  for (const r of records) {
    if (isTripQualifiedForFieldActivity(r)) seen.add(r.tripId.trim());
  }
  return seen.size;
}

export function calculateBayesianAdCredibilityScore(input: RankV2AdCredibilityInput): { normalized: number; weightedScore: number } {
  const total = Math.max(0, Math.floor(Number.isFinite(input.totalRatingsCount) ? input.totalRatingsCount : 0));
  const compliant = clamp(Math.floor(Number.isFinite(input.compliantRatingsCount) ? input.compliantRatingsCount : 0), 0, total);
  const priorSum = RANK_V2_AD_CREDIBILITY_PRIOR_MEAN * RANK_V2_AD_CREDIBILITY_PRIOR_WEIGHT;
  const normalized = (compliant + priorSum) / (total + RANK_V2_AD_CREDIBILITY_PRIOR_WEIGHT);
  return { normalized: round4(normalized), weightedScore: round2(normalized * RANK_V2_UPWARD_WEIGHTS.adCredibility) };
}

export function calculateRankV2WeeklyBreakdown(input: RankV2WeeklyPerformanceInput): RankV2WeeklyBreakdown {
  const uniqueWeeklyFavorites = Math.max(0, Math.floor(Number.isFinite(input.uniqueWeeklyFavorites) ? input.uniqueWeeklyFavorites : 0));
  const qualifiedExecutionTrips = Array.isArray(input.tripRecords)
    ? countQualifiedWeeklyFieldTrips(input.tripRecords)
    : Math.max(0, Math.floor(Number.isFinite(input.qualifiedExecutionTripsCount) ? input.qualifiedExecutionTripsCount! : 0));

  const reliefRatio =
    input.announcedSlowdownRelief?.active === true
      ? clamp(input.announcedSlowdownRelief.reliefRatio, 0, RANK_V2_MAX_ANNOUNCED_SLOWDOWN_RELIEF)
      : 0;
  const effectiveTripsTarget = round2(RANK_V2_WEEKLY_TRIPS_TARGET * (1 - reliefRatio));
  const favoritesRawPoints = round2(uniqueWeeklyFavorites * RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE);
  const fieldActivityRawPoints = round2(qualifiedExecutionTrips * (RANK_V2_UPWARD_WEIGHTS.fieldActivity / effectiveTripsTarget));
  const combinedFavoritesAndActivityScore = round2(Math.min(RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP, favoritesRawPoints + fieldActivityRawPoints));
  const saturationAutoCompensated =
    uniqueWeeklyFavorites < RANK_V2_WEEKLY_FAVORITES_TARGET && fieldActivityRawPoints > RANK_V2_UPWARD_WEIGHTS.fieldActivity;
  const credibility = calculateBayesianAdCredibilityScore(input.adCredibility);

  const statusNote: RankV2BilingualMessage = {
    ar: 'تم احتساب النمو رقمياً فقط دون إظهار أعذار أو مبررات.',
    en: 'Growth calculated numerically only with no excuses or justifications exposed.',
  };

  return {
    weekKey: input.weekKey,
    uniqueWeeklyFavorites,
    qualifiedExecutionTrips,
    effectiveTripsTarget,
    slowdownReliefAppliedRatio: round2(reliefRatio),
    favoritesRawPoints,
    fieldActivityRawPoints,
    combinedFavoritesAndActivityScore,
    saturationAutoCompensated,
    adCredibilityNormalized: credibility.normalized,
    adCredibilityScore: credibility.weightedScore,
    weeklyTotalScore: round2(combinedFavoritesAndActivityScore + credibility.weightedScore),
    vehicleExcludedFromCaptainRank: true,
    excusesOrJustificationsExposed: false,
    numericStatusCode: 'NUMERIC_GROWTH_RECORDED',
    statusNote,
  };
}

export function createPendingMonthlyRankV2Config(): RankV2MonthlyGovernanceConfig {
  return {
    tierThresholds: {
      SILVER: { minMonthlyAverageScore: null, minCumulativeGrowthPoints: null },
      GOLD: { minMonthlyAverageScore: null, minCumulativeGrowthPoints: null },
      PLATINUM: { minMonthlyAverageScore: null, minCumulativeGrowthPoints: null },
      DIAMOND: { minMonthlyAverageScore: null, minCumulativeGrowthPoints: null },
    },
  };
}

export function evaluateCaptainMonthlyRankV2(
  input: RankV2MonthlyEvaluationInput,
  config: RankV2MonthlyGovernanceConfig,
  options?: RankV2EvaluationOptions,
): RankV2MonthlyEvaluationResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const baseCumulative = Math.max(0, Number.isFinite(input.previousCumulativeGrowthPoints) ? input.previousCumulativeGrowthPoints : 0);
  const isolatedVehicle = input.vehicleEvaluation ? { ...input.vehicleEvaluation } : null;
  const base = { engineVersion: 'V2.1-WEEKLY-MONTHLY' as const, captainId: input.captainId, monthKey: input.monthKey, currentRank: input.currentRank, vehicleEvaluationIsolated: isolatedVehicle };

  if (!featureEnabled) {
    return {
      ...base, featureEnabled: false, nextRank: input.currentRank, decision: 'ENGINE_DISABLED',
      weeklyBreakdowns: [], monthlyAccumulatedPoints: 0, monthlyAverageScore: 0, cumulativeGrowthPoints: round2(baseCumulative),
      explanation: { ar: 'محرك الرتب الأسبوعي/الشهري (V2.1) معطّل افتراضياً لحين صدور أمر التفعيل الرسمي.', en: 'Weekly/Monthly Rank Engine (V2.1) is disabled by default pending official activation.' },
    };
  }

  const seenWeeks = new Set<string>();
  const weeklyBreakdowns: RankV2WeeklyBreakdown[] = [];
  for (const w of input.weeks) {
    const key = w.weekKey.trim();
    if (!key || seenWeeks.has(key)) continue;
    seenWeeks.add(key);
    weeklyBreakdowns.push(calculateRankV2WeeklyBreakdown({ ...w, weekKey: key }));
  }

  const monthlyAccumulatedPoints = round2(weeklyBreakdowns.reduce((sum, w) => sum + w.weeklyTotalScore, 0));
  const monthlyAverageScore = weeklyBreakdowns.length > 0 ? round2(monthlyAccumulatedPoints / weeklyBreakdowns.length) : 0;
  const cumulativeGrowthPoints = round2(baseCumulative + monthlyAccumulatedPoints);
  const idx = RANK_V2_ORDER.indexOf(input.currentRank);
  const targetRank = idx >= 0 && idx < RANK_V2_ORDER.length - 1 ? RANK_V2_ORDER[idx + 1] : null;
  const metrics = { featureEnabled: true, weeklyBreakdowns, monthlyAccumulatedPoints, monthlyAverageScore, cumulativeGrowthPoints };

  if (!targetRank || targetRank === 'BRONZE') {
    return {
      ...base, ...metrics, nextRank: input.currentRank, decision: 'MAINTAIN',
      explanation: { ar: 'الكابتن في أعلى رتبة معتمدة (الماسية) مع حفظ رصيد النمو التراكمي الشهري.', en: 'Captain holds the highest approved rank (DIAMOND) with cumulative monthly growth preserved.' },
    };
  }

  const threshold = config.tierThresholds[targetRank];
  if (typeof threshold.minMonthlyAverageScore !== 'number' || typeof threshold.minCumulativeGrowthPoints !== 'number') {
    return {
      ...base, ...metrics, nextRank: input.currentRank, decision: 'CONFIG_PENDING_APPROVAL',
      explanation: { ar: 'عتبة الرتبة الشهرية الثابتة بانتظار اعتماد أرقامها من مدير العمليات.', en: 'Fixed monthly rank threshold is pending Operations Director numeric approval.' },
    };
  }

  const promoted = monthlyAverageScore >= threshold.minMonthlyAverageScore && cumulativeGrowthPoints >= threshold.minCumulativeGrowthPoints;
  return {
    ...base, ...metrics, nextRank: promoted ? targetRank : input.currentRank, decision: promoted ? 'PROMOTE' : 'MAINTAIN',
    explanation: promoted
      ? { ar: `ترقية شهرية مستحقة إلى رتبة ${targetRank} وفق العتبة الثابتة مع حفظ كامل رصيد النمو التراكمي.`, en: `Eligible monthly promotion to ${targetRank} under fixed threshold with full cumulative growth preserved.` }
      : { ar: 'الإبقاء على الرتبة الحالية لحين بلوغ العتبة الشهرية الثابتة المعتمدة.', en: 'Current rank maintained until the approved fixed monthly threshold is reached.' },
  };
}

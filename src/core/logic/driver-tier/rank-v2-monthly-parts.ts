import {
  RANK_ENGINE_V2_DEFAULT_ENABLED, RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP, RANK_V2_ORDER, RANK_V2_UPWARD_WEIGHTS,
  type RankV2BilingualMessage, type RankV2EvaluationOptions, type RankV2Tier, type RankV2VehicleEvaluationInput,
} from './rank-v2-types';
import {
  RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE, RANK_V2_MAX_ANNOUNCED_SLOWDOWN_RELIEF,
  RANK_V2_WEEKLY_FAVORITES_TARGET, RANK_V2_WEEKLY_TRIPS_TARGET,
  calculateBayesianAdCredibilityScore, countQualifiedWeeklyFieldTrips,
  type RankV2AdCredibilityInput, type RankV2AnnouncedSlowdownRelief,
  type RankV2MonthlyGovernanceConfig, type RankV2TripActivityRecord, type RankV2WeeklyBreakdown,
} from './rank-v2-weekly-monthly';

export const RANK_V2_MONTHLY_PARTS_COUNT = 4 as const;
export const RANK_V2_BEST_PARTS_COUNT = 2 as const;
export const RANK_V2_STANDARD_PART_DAYS = 7 as const;
export const RANK_V2_MONTH_START_NEUTRAL_MAX_DAY = 7 as const;
export const RANK_V2_PART4_NORMALIZATION_SCOPE = 'TRIPS_ONLY_FAVORITES_UNNORMALIZED' as const;

export type RankV2MonthlyPartNumber = 1 | 2 | 3 | 4;

export interface RankV2MonthlyPartWindow {
  partNumber: RankV2MonthlyPartNumber;
  startDay: number;
  endDay: number;
  daysInPart: number;
  normalizationFactor: number;
}

export interface RankV2MonthlyPartInput {
  partNumber: RankV2MonthlyPartNumber;
  uniqueFavorites: number;
  qualifiedExecutionTripsCount?: number;
  tripRecords?: readonly RankV2TripActivityRecord[];
  adCredibility: RankV2AdCredibilityInput;
  announcedSlowdownRelief?: RankV2AnnouncedSlowdownRelief | null;
}

export interface RankV2MonthlyPartBreakdown {
  partNumber: RankV2MonthlyPartNumber;
  window: RankV2MonthlyPartWindow;
  rawQualifiedTrips: number;
  normalizedQualifiedTrips: number;
  weeklyBreakdown: RankV2WeeklyBreakdown;
  includedInBestTwo: boolean;
}

export interface RankV2MonthlyPartsEvaluationInput {
  captainId: string;
  year: number;
  month: number;
  currentDayOfMonth?: number;
  currentRank: RankV2Tier;
  previousCumulativeGrowthPoints: number;
  parts: readonly RankV2MonthlyPartInput[];
  vehicleEvaluation?: RankV2VehicleEvaluationInput | null;
}

export interface RankV2MonthlyPartsEvaluationResult {
  engineVersion: 'V2.2-MONTHLY-PARTS';
  featureEnabled: boolean;
  captainId: string;
  monthKey: string;
  cyclePhase: 'ENGINE_DISABLED' | 'MONTH_START_NEUTRAL' | 'ACTIVE_CYCLE';
  downwardSignalsBlocked: boolean;
  projectedPart1WeeklyTrips: number | null;
  partBreakdowns: RankV2MonthlyPartBreakdown[];
  bestTwoPartNumbers: RankV2MonthlyPartNumber[];
  monthlyBestTwoAverageScore: number;
  monthlyAccumulatedPoints: number;
  cumulativeGrowthPoints: number;
  currentRank: RankV2Tier;
  nextRank: RankV2Tier;
  decision: 'ENGINE_DISABLED' | 'MONTH_START_NEUTRAL' | 'CONFIG_PENDING_APPROVAL' | 'PROMOTE' | 'MAINTAIN';
  vehicleEvaluationIsolated: RankV2VehicleEvaluationInput | null;
  explanation: RankV2BilingualMessage;
}

const round2 = (v: number): number => Number(v.toFixed(2));
const round4 = (v: number): number => Number(v.toFixed(4));
const clamp = (v: number, min: number, max: number): number => (!Number.isFinite(v) ? min : Math.min(max, Math.max(min, v)));

export function getDaysInCalendarMonth(year: number, month: number): number {
  const safeYear = Math.max(2000, Math.floor(Number.isFinite(year) ? year : 2026));
  const safeMonth = clamp(Math.floor(Number.isFinite(month) ? month : 1), 1, 12);
  return new Date(Date.UTC(safeYear, safeMonth, 0)).getUTCDate();
}

export function buildFixedFourMonthPartWindows(
  year: number,
  month: number,
): [RankV2MonthlyPartWindow, RankV2MonthlyPartWindow, RankV2MonthlyPartWindow, RankV2MonthlyPartWindow] {
  const daysInMonth = getDaysInCalendarMonth(year, month);
  const part4Days = Math.max(RANK_V2_STANDARD_PART_DAYS, daysInMonth - 21);
  return [
    { partNumber: 1, startDay: 1, endDay: 7, daysInPart: 7, normalizationFactor: 1 },
    { partNumber: 2, startDay: 8, endDay: 14, daysInPart: 7, normalizationFactor: 1 },
    { partNumber: 3, startDay: 15, endDay: 21, daysInPart: 7, normalizationFactor: 1 },
    { partNumber: 4, startDay: 22, endDay: daysInMonth, daysInPart: part4Days, normalizationFactor: round4(RANK_V2_STANDARD_PART_DAYS / part4Days) },
  ];
}

export function normalizePartTripsToSevenDayScale(rawTrips: number, window: RankV2MonthlyPartWindow): number {
  const safeTrips = Math.max(0, Number.isFinite(rawTrips) ? rawTrips : 0);
  if (window.daysInPart <= RANK_V2_STANDARD_PART_DAYS) return round2(safeTrips);
  return round2((safeTrips * RANK_V2_STANDARD_PART_DAYS) / window.daysInPart);
}

function resolveRawPartTrips(part?: RankV2MonthlyPartInput): number {
  if (!part) return 0;
  if (Array.isArray(part.tripRecords)) return countQualifiedWeeklyFieldTrips(part.tripRecords);
  return Math.max(0, Math.floor(Number.isFinite(part.qualifiedExecutionTripsCount) ? part.qualifiedExecutionTripsCount! : 0));
}

export function calculateRankV2MonthlyPartBreakdown(
  monthKey: string,
  window: RankV2MonthlyPartWindow,
  part?: RankV2MonthlyPartInput,
): RankV2MonthlyPartBreakdown {
  const rawQualifiedTrips = resolveRawPartTrips(part);
  const uniqueFavorites = Math.max(0, Math.floor(Number.isFinite(part?.uniqueFavorites) ? part!.uniqueFavorites : 0));
  const totalRatings = Math.max(0, Math.floor(Number.isFinite(part?.adCredibility.totalRatingsCount) ? part!.adCredibility.totalRatingsCount : 0));
  const normalizedQualifiedTrips = normalizePartTripsToSevenDayScale(rawQualifiedTrips, window);
  const reliefRatio = part?.announcedSlowdownRelief?.active === true
    ? clamp(part.announcedSlowdownRelief.reliefRatio, 0, RANK_V2_MAX_ANNOUNCED_SLOWDOWN_RELIEF)
    : 0;
  const effectiveTripsTarget = round2(RANK_V2_WEEKLY_TRIPS_TARGET * (1 - reliefRatio));
  const hasAnyPartActivity = rawQualifiedTrips > 0 || uniqueFavorites > 0 || totalRatings > 0;
  const favoritesRawPoints = round2(uniqueFavorites * RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE);
  const fieldActivityRawPoints = round2(normalizedQualifiedTrips * (RANK_V2_UPWARD_WEIGHTS.fieldActivity / effectiveTripsTarget));
  const combinedFavoritesAndActivityScore = round2(
    Math.min(RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP, favoritesRawPoints + fieldActivityRawPoints),
  );
  const saturationAutoCompensated =
    uniqueFavorites < RANK_V2_WEEKLY_FAVORITES_TARGET && fieldActivityRawPoints > RANK_V2_UPWARD_WEIGHTS.fieldActivity;
  const credibility = hasAnyPartActivity
    ? calculateBayesianAdCredibilityScore(part?.adCredibility ?? { compliantRatingsCount: 0, totalRatingsCount: 0 })
    : { normalized: 0, weightedScore: 0 };
  const statusNote: RankV2BilingualMessage = window.partNumber === 4 && window.daysInPart > RANK_V2_STANDARD_PART_DAYS
    ? { ar: `تم تطبيع الجزء الرابع (${window.daysInPart} أيام) إلى مقياس 7 أيام لإزالة تحيّز طول الشهر.`, en: `Part 4 (${window.daysInPart} days) normalized to a 7-day scale to remove month-length bias.` }
    : { ar: `احتساب الجزء ${window.partNumber} من الشهر (الأيام ${window.startDay}-${window.endDay}) وفق المعادلة المتماثلة.`, en: `Part ${window.partNumber} of month (days ${window.startDay}-${window.endDay}) calculated under symmetric weighting.` };

  return {
    partNumber: window.partNumber, window, rawQualifiedTrips, normalizedQualifiedTrips, includedInBestTwo: false,
    weeklyBreakdown: {
      weekKey: `${monthKey}-P${window.partNumber}`, uniqueWeeklyFavorites: uniqueFavorites,
      qualifiedExecutionTrips: normalizedQualifiedTrips, effectiveTripsTarget, slowdownReliefAppliedRatio: round2(reliefRatio),
      favoritesRawPoints, fieldActivityRawPoints, combinedFavoritesAndActivityScore, saturationAutoCompensated,
      adCredibilityNormalized: credibility.normalized, adCredibilityScore: credibility.weightedScore,
      weeklyTotalScore: hasAnyPartActivity ? round2(combinedFavoritesAndActivityScore + credibility.weightedScore) : 0,
      vehicleExcludedFromCaptainRank: true, statusNote,
    },
  };
}

export function evaluateCaptainMonthlyPartsRankV2(
  input: RankV2MonthlyPartsEvaluationInput,
  config: RankV2MonthlyGovernanceConfig,
  options?: RankV2EvaluationOptions,
): RankV2MonthlyPartsEvaluationResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const monthKey = `${Math.floor(input.year)}-${String(clamp(Math.floor(input.month), 1, 12)).padStart(2, '0')}`;
  const baseCumulative = Math.max(0, Number.isFinite(input.previousCumulativeGrowthPoints) ? input.previousCumulativeGrowthPoints : 0);
  const isolatedVehicle = input.vehicleEvaluation ? { ...input.vehicleEvaluation } : null;
  const base = { engineVersion: 'V2.2-MONTHLY-PARTS' as const, captainId: input.captainId, monthKey, currentRank: input.currentRank, vehicleEvaluationIsolated: isolatedVehicle };

  if (!featureEnabled) {
    return {
      ...base, featureEnabled: false, cyclePhase: 'ENGINE_DISABLED', downwardSignalsBlocked: true,
      projectedPart1WeeklyTrips: null, partBreakdowns: [], bestTwoPartNumbers: [],
      monthlyBestTwoAverageScore: 0, monthlyAccumulatedPoints: 0, cumulativeGrowthPoints: round2(baseCumulative),
      nextRank: input.currentRank, decision: 'ENGINE_DISABLED',
      explanation: { ar: 'محرك التقسيم الشهري الرباعي (V2.2) معطّل افتراضياً لحين أمر التفعيل الرسمي.', en: '4-part monthly rank engine (V2.2) is disabled by default pending official activation.' },
    };
  }

  const partMap = new Map<RankV2MonthlyPartNumber, RankV2MonthlyPartInput>();
  for (const p of input.parts) if (!partMap.has(p.partNumber)) partMap.set(p.partNumber, p);

  if (typeof input.currentDayOfMonth === 'number' && input.currentDayOfMonth >= 1 && input.currentDayOfMonth <= RANK_V2_MONTH_START_NEUTRAL_MAX_DAY) {
    const elapsedDays = Math.max(1, Math.floor(input.currentDayOfMonth));
    return {
      ...base, featureEnabled: true, cyclePhase: 'MONTH_START_NEUTRAL', downwardSignalsBlocked: true,
      projectedPart1WeeklyTrips: round2((resolveRawPartTrips(partMap.get(1)) * RANK_V2_STANDARD_PART_DAYS) / elapsedDays),
      partBreakdowns: [], bestTwoPartNumbers: [], monthlyBestTwoAverageScore: 0, monthlyAccumulatedPoints: 0,
      cumulativeGrowthPoints: round2(baseCumulative), nextRank: input.currentRank, decision: 'MONTH_START_NEUTRAL',
      explanation: { ar: 'بداية دورة شهرية جديدة — جاري التجميع (محايد).', en: 'New monthly cycle started — accumulating (neutral).' },
    };
  }

  const breakdowns = buildFixedFourMonthPartWindows(input.year, input.month).map((w) => calculateRankV2MonthlyPartBreakdown(monthKey, w, partMap.get(w.partNumber)));
  const ranked = [...breakdowns].sort((a, b) =>
    b.weeklyBreakdown.weeklyTotalScore !== a.weeklyBreakdown.weeklyTotalScore
      ? b.weeklyBreakdown.weeklyTotalScore - a.weeklyBreakdown.weeklyTotalScore
      : a.partNumber - b.partNumber,
  );
  const bestTwo = ranked.slice(0, RANK_V2_BEST_PARTS_COUNT);
  const bestTwoSet = new Set<RankV2MonthlyPartNumber>(bestTwo.map((p) => p.partNumber));
  const partBreakdowns = breakdowns.map((p) => ({ ...p, includedInBestTwo: bestTwoSet.has(p.partNumber) }));
  const monthlyBestTwoAverageScore = round2(bestTwo.reduce((s, p) => s + p.weeklyBreakdown.weeklyTotalScore, 0) / RANK_V2_BEST_PARTS_COUNT);
  const monthlyAccumulatedPoints = round2(partBreakdowns.reduce((s, p) => s + p.weeklyBreakdown.weeklyTotalScore, 0));
  const cumulativeGrowthPoints = round2(baseCumulative + monthlyAccumulatedPoints);
  const idx = RANK_V2_ORDER.indexOf(input.currentRank);
  const targetRank = idx >= 0 && idx < RANK_V2_ORDER.length - 1 ? RANK_V2_ORDER[idx + 1] : null;
  const shared = {
    ...base, featureEnabled: true, cyclePhase: 'ACTIVE_CYCLE' as const, downwardSignalsBlocked: false,
    projectedPart1WeeklyTrips: null, partBreakdowns, bestTwoPartNumbers: bestTwo.map((p) => p.partNumber),
    monthlyBestTwoAverageScore, monthlyAccumulatedPoints, cumulativeGrowthPoints,
  };

  if (!targetRank || targetRank === 'BRONZE') {
    return {
      ...shared, nextRank: input.currentRank, decision: 'MAINTAIN',
      explanation: { ar: 'الكابتن في أعلى رتبة معتمدة (الماسية) مع احتساب Best 2 of 4 وحفظ النمو التراكمي.', en: 'Captain holds the highest approved rank (DIAMOND) under Best 2 of 4 with cumulative growth preserved.' },
    };
  }

  const threshold = config.tierThresholds[targetRank];
  if (typeof threshold.minMonthlyAverageScore !== 'number' || typeof threshold.minCumulativeGrowthPoints !== 'number') {
    return {
      ...shared, nextRank: input.currentRank, decision: 'CONFIG_PENDING_APPROVAL',
      explanation: { ar: 'عتبات الترقية الشهرية بانتظار اعتماد مدير العمليات (Best 2 of 4 جاهز ومحسوب).', en: 'Monthly promotion thresholds pending Operations Director approval (Best 2 of 4 calculated).' },
    };
  }

  const promoted = monthlyBestTwoAverageScore >= threshold.minMonthlyAverageScore && cumulativeGrowthPoints >= threshold.minCumulativeGrowthPoints;
  return {
    ...shared, nextRank: promoted ? targetRank : input.currentRank, decision: promoted ? 'PROMOTE' : 'MAINTAIN',
    explanation: promoted
      ? { ar: `ترقية شهرية مستحقة إلى رتبة ${targetRank} وفق متوسط أفضل جزأين من 4 (Best 2 of 4).`, en: `Eligible monthly promotion to ${targetRank} under Best 2 of 4 average.` }
      : { ar: 'الإبقاء على الرتبة الحالية وفق متوسط أفضل جزأين من 4 مع حفظ كامل الرصيد التراكمي.', en: 'Current rank maintained under Best 2 of 4 average with full cumulative growth preserved.' },
  };
}

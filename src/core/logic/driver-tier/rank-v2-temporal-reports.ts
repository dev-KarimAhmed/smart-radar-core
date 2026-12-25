import {
  RANK_ENGINE_V2_DEFAULT_ENABLED, type RankV2BilingualMessage, type RankV2EvaluationOptions, type RankV2Tier,
} from './rank-v2-types';
import {
  RANK_V2_BEST_PARTS_COUNT, RANK_V2_MONTH_START_NEUTRAL_MAX_DAY,
  buildFixedFourMonthPartWindows, calculateRankV2MonthlyPartBreakdown,
  type RankV2MonthlyPartNumber, type RankV2MonthlyPartWindow,
} from './rank-v2-monthly-parts';
import { calculateBayesianAdCredibilityScore } from './rank-v2-weekly-monthly';

export const RANK_V211_ENGINE_VERSION = 'V2.11-TEMPORAL-REPORTS' as const;
export const TEMPORAL_REPORT_V211_DEFAULT_ENABLED = RANK_ENGINE_V2_DEFAULT_ENABLED;
export const TEMPORAL_REPORT_HISTORICAL_ARCHIVE_MAX_MONTHS = 6 as const;

export interface TemporalPartSnapshotRow {
  partNumber: RankV2MonthlyPartNumber;
  executedTripsCount: number;
  favoritesAddedCount: number;
  verifiedUniqueFavoritesCount?: number;
  favoritesRemovedCount: number;
  inviteWithdrawalsCount?: number;
  captainPositiveCount: number;
  captainNegativeCount: number;
  vehiclePositiveCount: number;
  vehicleNegativeCount: number;
}

export interface TemporalHistoricalMonthInput {
  monthKey: string;
  executedTripsCount: number;
  favoritesNetDelta: number;
  inviteWithdrawalsCount?: number;
  captainPositiveCount: number;
  captainNegativeCount: number;
  vehicleNegativeCount: number;
}

export type TemporalGovernanceDecisionV218 = 'NONE' | 'PROMOTION_FREEZE' | 'ELIGIBILITY_REVIEW' | 'ONE_STEP_DEMOTE';

export interface TemporalReportInputV211 {
  captainId: string;
  year: number;
  month: number;
  currentRank: RankV2Tier;
  previousCumulativeGrowthPoints: number;
  activeMonthDayOfMonth?: number | null;
  partSnapshots: readonly TemporalPartSnapshotRow[];
  historicalMonths?: readonly TemporalHistoricalMonthInput[];
  governanceDecision?: TemporalGovernanceDecisionV218 | null;
}

export interface TemporalPartViewV211 {
  partNumber: RankV2MonthlyPartNumber;
  window: RankV2MonthlyPartWindow;
  rawExecutedTrips: number;
  normalizedExecutedTrips: number;
  favoritesAdded: number;
  favoritesRemoved: number;
  favoritesNetDelta: number;
  inviteWithdrawals: number;
  captainPositiveCount: number;
  captainNegativeCount: number;
  vehiclePositiveCount: number;
  vehicleNegativeCount: number;
  partScore: number;
  includedInBestTwo: boolean;
}

export interface TemporalFiveIndicatorsV211 {
  fieldActivity: { rawTrips: number; normalizedTrips: number; activePartsCount: number };
  favoritesMovement: { added: number; removed: number; netDelta: number; inviteWithdrawals: number };
  adCredibility: {
    positiveCount: number; verifiedNegativeCount: number; totalCount: number;
    bayesianNormalized: number; weightedScore: number;
  };
  isolatedVehicleTrack: {
    positiveCount: number; negativeCount: number; totalCount: number;
    positiveRatio: number | null; excludedFromCaptainRank: true;
  };
  rankTrajectory: {
    currentRank: RankV2Tier; bestTwoPartNumbers: RankV2MonthlyPartNumber[];
    bestTwoAverageScore: number; monthlyAccumulatedPoints: number;
    cumulativeGrowthPoints: number; monthStartNeutralActive: boolean;
  };
}

export interface TemporalReportResultV211 {
  engineVersion: typeof RANK_V211_ENGINE_VERSION;
  featureEnabled: boolean;
  captainId: string;
  monthKey: string;
  cyclePhase: 'ENGINE_DISABLED' | 'MONTH_START_NEUTRAL' | 'ACTIVE_CYCLE';
  downwardSignalsHidden: boolean;
  zeroPiiGuaranteed: true;
  vehicleExcludedFromCaptainRank: true;
  parts: TemporalPartViewV211[];
  indicators: TemporalFiveIndicatorsV211;
  historicalMonths: Array<{
    monthKey: string; executedTripsCount: number; favoritesNetDelta: number; inviteWithdrawalsCount: number;
    credibilityPositiveRatio: number | null; isolatedVehicleNegativeCount: number;
  }>;
  governanceStatus?: { decision: TemporalGovernanceDecisionV218; requiresHumanReview: boolean };
  notice: RankV2BilingualMessage;
}

const round2 = (v: number): number => Number(v.toFixed(2));
const round4 = (v: number): number => Number(v.toFixed(4));
const nonNegInt = (v: number | undefined): number => Math.max(0, Math.floor(Number.isFinite(v) ? (v as number) : 0));

/** Maps calendar day 1..31 to fixed 4-part monthly index (1: 1-7, 2: 8-14, 3: 15-21, 4: 22-end). */
export function resolveCalendarMonthPartNumber(dayOfMonth: number): RankV2MonthlyPartNumber {
  const safeDay = Math.max(1, Math.min(31, Math.floor(Number.isFinite(dayOfMonth) ? dayOfMonth : 1)));
  if (safeDay <= 7) return 1;
  if (safeDay <= 14) return 2;
  if (safeDay <= 21) return 3;
  return 4;
}

export function buildTemporalReportSummaryV211(
  input: TemporalReportInputV211,
  options?: RankV2EvaluationOptions,
): TemporalReportResultV211 {
  const featureEnabled = options?.featureEnabled ?? TEMPORAL_REPORT_V211_DEFAULT_ENABLED;
  const safeYear = Math.max(2000, Math.floor(Number.isFinite(input.year) ? input.year : 2026));
  const safeMonth = Math.max(1, Math.min(12, Math.floor(Number.isFinite(input.month) ? input.month : 1)));
  const monthKey = `${safeYear}-${String(safeMonth).padStart(2, '0')}`;
  const baseCumulative = round2(Math.max(0, Number.isFinite(input.previousCumulativeGrowthPoints) ? input.previousCumulativeGrowthPoints : 0));

  if (!featureEnabled) {
    return {
      engineVersion: RANK_V211_ENGINE_VERSION, featureEnabled: false, captainId: input.captainId, monthKey,
      cyclePhase: 'ENGINE_DISABLED', downwardSignalsHidden: true, zeroPiiGuaranteed: true, vehicleExcludedFromCaptainRank: true,
      parts: [], historicalMonths: [],
      indicators: {
        fieldActivity: { rawTrips: 0, normalizedTrips: 0, activePartsCount: 0 },
        favoritesMovement: { added: 0, removed: 0, netDelta: 0, inviteWithdrawals: 0 },
        adCredibility: { positiveCount: 0, verifiedNegativeCount: 0, totalCount: 0, bayesianNormalized: 0, weightedScore: 0 },
        isolatedVehicleTrack: { positiveCount: 0, negativeCount: 0, totalCount: 0, positiveRatio: null, excludedFromCaptainRank: true },
        rankTrajectory: { currentRank: input.currentRank, bestTwoPartNumbers: [], bestTwoAverageScore: 0, monthlyAccumulatedPoints: 0, cumulativeGrowthPoints: baseCumulative, monthStartNeutralActive: false },
      },
      notice: {
        ar: 'محرك العرض الزمني للتقارير (V2.11) معطّل افتراضياً لحين صدور أمر التفعيل الرسمي.',
        en: 'Temporal reports engine (V2.11) is disabled by default pending official activation.',
      },
    };
  }

  const snapshotMap = new Map<RankV2MonthlyPartNumber, TemporalPartSnapshotRow>();
  for (const row of input.partSnapshots) {
    if (row.partNumber >= 1 && row.partNumber <= 4 && !snapshotMap.has(row.partNumber)) snapshotMap.set(row.partNumber, row);
  }

  const monthStartNeutralActive =
    typeof input.activeMonthDayOfMonth === 'number' &&
    input.activeMonthDayOfMonth >= 1 &&
    input.activeMonthDayOfMonth <= RANK_V2_MONTH_START_NEUTRAL_MAX_DAY;

  const rawParts: TemporalPartViewV211[] = buildFixedFourMonthPartWindows(safeYear, safeMonth).map((window) => {
    const snap = snapshotMap.get(window.partNumber);
    const trips = nonNegInt(snap?.executedTripsCount);
    const favAdded = nonNegInt(snap?.favoritesAddedCount);
    const favRemoved = nonNegInt(snap?.favoritesRemovedCount);
    const inviteWithdrawals = nonNegInt(snap?.inviteWithdrawalsCount);
    const capPos = nonNegInt(snap?.captainPositiveCount);
    const capNeg = nonNegInt(snap?.captainNegativeCount);
    const vehPos = nonNegInt(snap?.vehiclePositiveCount);
    const vehNeg = nonNegInt(snap?.vehicleNegativeCount);

    const verifiedUniqueFavs =
      typeof snap?.verifiedUniqueFavoritesCount === 'number'
        ? nonNegInt(snap.verifiedUniqueFavoritesCount)
        : favAdded;

    // Pillar (4) Firewall: vehicle ratings NEVER enter captain part score calculation.
    const breakdown = calculateRankV2MonthlyPartBreakdown(monthKey, window, {
      partNumber: window.partNumber,
      uniqueFavorites: verifiedUniqueFavs,
      qualifiedExecutionTripsCount: trips,
      adCredibility: { compliantRatingsCount: capPos, totalRatingsCount: capPos + capNeg },
    });

    return {
      partNumber: window.partNumber, window, rawExecutedTrips: trips,
      normalizedExecutedTrips: breakdown.normalizedQualifiedTrips,
      favoritesAdded: favAdded, favoritesRemoved: favRemoved, favoritesNetDelta: favAdded - favRemoved,
      inviteWithdrawals, captainPositiveCount: capPos, captainNegativeCount: capNeg,
      vehiclePositiveCount: vehPos, vehicleNegativeCount: vehNeg,
      partScore: breakdown.weeklyBreakdown.weeklyTotalScore, includedInBestTwo: false,
    };
  });

  const ranked = [...rawParts].sort((a, b) => (b.partScore !== a.partScore ? b.partScore - a.partScore : a.partNumber - b.partNumber));
  const bestTwo = ranked.slice(0, RANK_V2_BEST_PARTS_COUNT);
  const bestTwoSet = new Set<RankV2MonthlyPartNumber>(bestTwo.map((p) => p.partNumber));
  const parts = rawParts.map((p) => ({ ...p, includedInBestTwo: !monthStartNeutralActive && bestTwoSet.has(p.partNumber) }));

  const rawTrips = parts.reduce((s, p) => s + p.rawExecutedTrips, 0);
  const normalizedTrips = round2(parts.reduce((s, p) => s + p.normalizedExecutedTrips, 0));
  const activePartsCount = parts.filter((p) => p.rawExecutedTrips > 0 || p.favoritesAdded > 0 || p.captainPositiveCount + p.captainNegativeCount > 0).length;
  const favAddedTotal = parts.reduce((s, p) => s + p.favoritesAdded, 0);
  const favRemovedTotal = parts.reduce((s, p) => s + p.favoritesRemoved, 0);
  const inviteWithdrawalsTotal = parts.reduce((s, p) => s + p.inviteWithdrawals, 0);
  const capPosTotal = parts.reduce((s, p) => s + p.captainPositiveCount, 0);
  const capNegTotal = parts.reduce((s, p) => s + p.captainNegativeCount, 0);
  const vehPosTotal = parts.reduce((s, p) => s + p.vehiclePositiveCount, 0);
  const vehNegTotal = parts.reduce((s, p) => s + p.vehicleNegativeCount, 0);
  const credSummary = capPosTotal + capNegTotal > 0
    ? calculateBayesianAdCredibilityScore({ compliantRatingsCount: capPosTotal, totalRatingsCount: capPosTotal + capNegTotal })
    : { normalized: 0, weightedScore: 0 };

  const monthlyAccumulatedPoints = monthStartNeutralActive ? 0 : round2(parts.reduce((s, p) => s + p.partScore, 0));
  const bestTwoAverageScore = monthStartNeutralActive ? 0 : round2(bestTwo.reduce((s, p) => s + p.partScore, 0) / RANK_V2_BEST_PARTS_COUNT);
  const historicalMonths = (input.historicalMonths ?? []).slice(0, TEMPORAL_REPORT_HISTORICAL_ARCHIVE_MAX_MONTHS).map((h) => {
    const pos = nonNegInt(h.captainPositiveCount);
    const total = pos + nonNegInt(h.captainNegativeCount);
    return {
      monthKey: h.monthKey, executedTripsCount: nonNegInt(h.executedTripsCount),
      favoritesNetDelta: Math.trunc(Number.isFinite(h.favoritesNetDelta) ? h.favoritesNetDelta : 0),
      inviteWithdrawalsCount: nonNegInt(h.inviteWithdrawalsCount),
      credibilityPositiveRatio: total > 0 ? round4(pos / total) : null,
      isolatedVehicleNegativeCount: nonNegInt(h.vehicleNegativeCount),
    };
  });

  const resolvedGovDecision: TemporalGovernanceDecisionV218 = monthStartNeutralActive ? 'NONE' : (input.governanceDecision ?? 'NONE');
  return {
    engineVersion: RANK_V211_ENGINE_VERSION, featureEnabled: true, captainId: input.captainId, monthKey,
    cyclePhase: monthStartNeutralActive ? 'MONTH_START_NEUTRAL' : 'ACTIVE_CYCLE',
    downwardSignalsHidden: monthStartNeutralActive, zeroPiiGuaranteed: true, vehicleExcludedFromCaptainRank: true,
    parts, historicalMonths,
    governanceStatus: { decision: resolvedGovDecision, requiresHumanReview: resolvedGovDecision === 'ELIGIBILITY_REVIEW' },
    indicators: {
      fieldActivity: { rawTrips, normalizedTrips, activePartsCount },
      favoritesMovement: { added: favAddedTotal, removed: favRemovedTotal, netDelta: favAddedTotal - favRemovedTotal, inviteWithdrawals: inviteWithdrawalsTotal },
      adCredibility: { positiveCount: capPosTotal, verifiedNegativeCount: capNegTotal, totalCount: capPosTotal + capNegTotal, bayesianNormalized: credSummary.normalized, weightedScore: credSummary.weightedScore },
      isolatedVehicleTrack: { positiveCount: vehPosTotal, negativeCount: vehNegTotal, totalCount: vehPosTotal + vehNegTotal, positiveRatio: vehPosTotal + vehNegTotal > 0 ? round4(vehPosTotal / (vehPosTotal + vehNegTotal)) : null, excludedFromCaptainRank: true },
      rankTrajectory: { currentRank: input.currentRank, bestTwoPartNumbers: monthStartNeutralActive ? [] : bestTwo.map((p) => p.partNumber), bestTwoAverageScore, monthlyAccumulatedPoints, cumulativeGrowthPoints: round2(baseCumulative + monthlyAccumulatedPoints), monthStartNeutralActive },
    },
    notice: monthStartNeutralActive
      ? { ar: 'بداية دورة شهرية جديدة (الأيام 1-7) — جاري التجميع بوضع محايد دون إشارات تراجع.', en: 'New monthly cycle started (days 1-7) — neutral accumulation with downward signals hidden.' }
      : { ar: 'تقرير إحصائي مجمّع بلا أي بيانات شخصية؛ تقييم المركبة معزول بالكامل عن رتبة الكابتن.', en: 'Aggregate report with zero personal data; vehicle ratings remain fully isolated from captain rank.' },
  };
}

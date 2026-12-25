import {
  RANK_ENGINE_V2_DEFAULT_ENABLED, type RankV2BilingualMessage, type RankV2EvaluationOptions, type RankV2Tier,
} from './rank-v2-types';
import {
  RANK_V2_PART4_NORMALIZATION_SCOPE, type RankV2MonthlyPartsEvaluationResult,
} from './rank-v2-monthly-parts';

export const RANK_V227_ENGINE_VERSION = 'V2.27-MONTHLY-CLOSING-LEDGER' as const;
export const RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS = 6 as const;

export type RankV2MonthlyClosingGovernanceOutcome =
  | 'PROMOTE' | 'MAINTAIN' | 'PROMOTION_FREEZE' | 'ELIGIBILITY_REVIEW' | 'ONE_STEP_DEMOTE';

export const RANK_V2_FEATURE_POINTS_EXTENSION_POLICY = {
  status: 'DEFERRED_FUTURE_READY' as const,
  strictlySeparatedFromQualificationPoints: true as const,
  createsAutomaticFinancialEntitlement: false as const,
  zeroBusinessNumbersLocked: true as const,
  schemaExtensionVersion: 'V2.27-EXT-SEAM' as const,
} as const;

export interface RankV2FutureFeaturePointsExtensionContext {
  readonly captainId: string;
  readonly monthKey: string;
  readonly resolvedRankAfterMonth: RankV2Tier;
  readonly cumulativeQualificationPointsAfterMonth: number;
  readonly featurePointsExtensionEnabled?: boolean;
}

export interface RankV2FutureFeaturePointsExtensionResult {
  readonly extensionVersion: typeof RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.schemaExtensionVersion;
  readonly status: 'DEFERRED_NOOP' | 'APPLIED_EXTERNAL_NON_CASH';
  readonly strictlySeparatedFromQualificationPoints: true;
  readonly createsAutomaticFinancialEntitlement: false;
  readonly metadataTag: string | null;
}

export interface RankV2FutureFeaturePointsExtensionHook {
  readonly hookId: string;
  evaluatePostMonthClose(ctx: RankV2FutureFeaturePointsExtensionContext): RankV2FutureFeaturePointsExtensionResult;
}

export interface RankV2MonthlyClosedSummary {
  readonly captainId: string;
  readonly monthKey: string;
  readonly isClosed: true;
  readonly closedAtIso: string;
  readonly mergedFourPartsCount: 4;
  readonly scannedRawTripsHistory: false;
  readonly partFourNormalizationScope: typeof RANK_V2_PART4_NORMALIZATION_SCOPE;
  readonly monthlyBestTwoAverageScore: number;
  readonly monthlyAccumulatedPoints: number;
  readonly cumulativeGrowthPointsBefore: number;
  readonly cumulativeGrowthPointsAfter: number;
  readonly rankBeforeMonth: RankV2Tier;
  readonly rankAfterMonth: RankV2Tier;
  readonly governanceOutcome: RankV2MonthlyClosingGovernanceOutcome;
}

export interface RankV2QualificationLedgerState {
  readonly captainId: string;
  readonly cumulativeGrowthPoints: number;
  readonly closedMonthKeys: readonly string[];
  readonly recentClosedMonths: readonly RankV2MonthlyClosedSummary[];
}

export interface RankV2MonthlyClosingInput {
  readonly ledger: RankV2QualificationLedgerState;
  readonly monthlyPartsResult: RankV2MonthlyPartsEvaluationResult;
  readonly resolvedRankAfterMonth: RankV2Tier;
  readonly governanceOutcome: RankV2MonthlyClosingGovernanceOutcome;
  readonly closedAtIso: string;
  readonly featurePointsHook?: RankV2FutureFeaturePointsExtensionHook | null;
  readonly featurePointsExtensionEnabled?: boolean;
}

export interface RankV2MonthlyClosingResult {
  readonly engineVersion: typeof RANK_V227_ENGINE_VERSION;
  readonly featureEnabled: boolean;
  readonly status: 'ENGINE_DISABLED' | 'ALREADY_CLOSED_IDEMPOTENT' | 'CLOSED_AND_COMMITTED';
  readonly monthKey: string;
  readonly archiveMaxMonths: typeof RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS;
  readonly qualificationBalanceReset: false;
  readonly updatedLedger: RankV2QualificationLedgerState;
  readonly closedSummary: RankV2MonthlyClosedSummary | null;
  readonly featurePointsExtension: RankV2FutureFeaturePointsExtensionResult;
  readonly explanation: RankV2BilingualMessage;
}

const round2 = (v: number): number => Number(v.toFixed(2));
const safeNonNeg = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);

export function createEmptyQualificationLedgerV227(
  captainId: string,
  initialCumulativeGrowthPoints = 0,
): RankV2QualificationLedgerState {
  return {
    captainId,
    cumulativeGrowthPoints: round2(safeNonNeg(initialCumulativeGrowthPoints)),
    closedMonthKeys: [],
    recentClosedMonths: [],
  };
}

export function evaluateOptionalFeaturePointsExtensionSeamV227(
  ctx: RankV2FutureFeaturePointsExtensionContext,
  hook?: RankV2FutureFeaturePointsExtensionHook | null,
): RankV2FutureFeaturePointsExtensionResult {
  if (!hook || ctx.featurePointsExtensionEnabled !== true) {
    return {
      extensionVersion: RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.schemaExtensionVersion,
      status: 'DEFERRED_NOOP',
      strictlySeparatedFromQualificationPoints: true,
      createsAutomaticFinancialEntitlement: false,
      metadataTag: null,
    };
  }
  const external = hook.evaluatePostMonthClose(ctx);
  return {
    extensionVersion: RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.schemaExtensionVersion,
    status: external.status === 'APPLIED_EXTERNAL_NON_CASH' ? 'APPLIED_EXTERNAL_NON_CASH' : 'DEFERRED_NOOP',
    strictlySeparatedFromQualificationPoints: true,
    createsAutomaticFinancialEntitlement: false,
    metadataTag: external.metadataTag ?? hook.hookId,
  };
}

/**
 * Permanently closes a completed month from its 4 fixed part breakdowns without re-scanning raw trip logs.
 * - Idempotent by monthKey (prevents double-counting the same month).
 * - Preserves 100% of cumulative qualification points on both promotion and demotion (zero reset).
 * - Retains strictly the latest 6 closed monthly summaries in the rolling historical archive.
 * - Exposes a clean, inert future-ready extension seam for deferred non-cash Feature Points.
 */
export function closeCaptainMonthAndCommitLedgerV227(
  input: RankV2MonthlyClosingInput,
  options?: RankV2EvaluationOptions,
): RankV2MonthlyClosingResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const monthKey = input.monthlyPartsResult.monthKey;
  const baseCumulative = round2(safeNonNeg(input.ledger.cumulativeGrowthPoints));

  const inertExtension = evaluateOptionalFeaturePointsExtensionSeamV227({
    captainId: input.ledger.captainId,
    monthKey,
    resolvedRankAfterMonth: input.resolvedRankAfterMonth,
    cumulativeQualificationPointsAfterMonth: baseCumulative,
    featurePointsExtensionEnabled: false,
  });

  if (!featureEnabled) {
    return {
      engineVersion: RANK_V227_ENGINE_VERSION,
      featureEnabled: false,
      status: 'ENGINE_DISABLED',
      monthKey,
      archiveMaxMonths: RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS,
      qualificationBalanceReset: false,
      updatedLedger: input.ledger,
      closedSummary: null,
      featurePointsExtension: inertExtension,
      explanation: {
        ar: 'دفتر الإغلاق الشهري الدائم (V2.27) معزول ومقفل افتراضياً لحين أمر التفعيل.',
        en: 'Permanent monthly closing ledger (V2.27) is isolated and disabled by default pending activation.',
      },
    };
  }

  if (input.ledger.closedMonthKeys.includes(monthKey)) {
    const existing = input.ledger.recentClosedMonths.find((m) => m.monthKey === monthKey) ?? null;
    return {
      engineVersion: RANK_V227_ENGINE_VERSION,
      featureEnabled: true,
      status: 'ALREADY_CLOSED_IDEMPOTENT',
      monthKey,
      archiveMaxMonths: RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS,
      qualificationBalanceReset: false,
      updatedLedger: input.ledger,
      closedSummary: existing,
      featurePointsExtension: inertExtension,
      explanation: {
        ar: 'تم إغلاق هذا الشهر مسبقاً؛ منع النظام تكرار احتساب نقاط التأهيل وحفظ الرصيد التراكمي كما هو.',
        en: 'This month is already closed; duplicate qualification point accumulation was blocked and the cumulative balance remains unchanged.',
      },
    };
  }

  const monthlyDelta = round2(safeNonNeg(input.monthlyPartsResult.monthlyAccumulatedPoints));
  const nextCumulative = round2(baseCumulative + monthlyDelta);
  const closedSummary: RankV2MonthlyClosedSummary = {
    captainId: input.ledger.captainId,
    monthKey,
    isClosed: true,
    closedAtIso: input.closedAtIso,
    mergedFourPartsCount: 4,
    scannedRawTripsHistory: false,
    partFourNormalizationScope: RANK_V2_PART4_NORMALIZATION_SCOPE,
    monthlyBestTwoAverageScore: round2(safeNonNeg(input.monthlyPartsResult.monthlyBestTwoAverageScore)),
    monthlyAccumulatedPoints: monthlyDelta,
    cumulativeGrowthPointsBefore: baseCumulative,
    cumulativeGrowthPointsAfter: nextCumulative,
    rankBeforeMonth: input.monthlyPartsResult.currentRank,
    rankAfterMonth: input.resolvedRankAfterMonth,
    governanceOutcome: input.governanceOutcome,
  };

  const recentClosedMonths = [
    closedSummary,
    ...input.ledger.recentClosedMonths.filter((m) => m.monthKey !== monthKey),
  ]
    .sort((a, b) => b.monthKey.localeCompare(a.monthKey))
    .slice(0, RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS);

  const updatedLedger: RankV2QualificationLedgerState = {
    captainId: input.ledger.captainId,
    cumulativeGrowthPoints: nextCumulative,
    closedMonthKeys: [...input.ledger.closedMonthKeys, monthKey],
    recentClosedMonths,
  };

  const featurePointsExtension = evaluateOptionalFeaturePointsExtensionSeamV227(
    {
      captainId: input.ledger.captainId,
      monthKey,
      resolvedRankAfterMonth: input.resolvedRankAfterMonth,
      cumulativeQualificationPointsAfterMonth: nextCumulative,
      featurePointsExtensionEnabled: input.featurePointsExtensionEnabled,
    },
    input.featurePointsHook,
  );

  return {
    engineVersion: RANK_V227_ENGINE_VERSION,
    featureEnabled: true,
    status: 'CLOSED_AND_COMMITTED',
    monthKey,
    archiveMaxMonths: RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS,
    qualificationBalanceReset: false,
    updatedLedger,
    closedSummary,
    featurePointsExtension,
    explanation: {
      ar: 'تم إغلاق محصلة الشهر من الأجزاء الأربعة وحفظ 100% من الرصيد التراكمي الدائم ضمن أرشيف آخر 6 أشهر دون إعادة تحليل السجلات القديمة.',
      en: 'Monthly outcome closed from the 4 parts with 100% cumulative balance preserved inside the 6-month archive without re-scanning old raw logs.',
    },
  };
}

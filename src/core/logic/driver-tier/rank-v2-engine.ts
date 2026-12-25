import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  RANK_V2_ORDER,
  type RankV2EvaluationInput,
  type RankV2EvaluationOptions,
  type RankV2EvaluationResult,
  type RankV2GovernanceConfig,
  type RankV2Tier,
} from './rank-v2-types';
import {
  calculateRankV2UpwardBreakdown,
  commitCompensationAndCarryover,
  isCarryoverPolicyApproved,
} from './rank-v2-upward-compensation';
import { evaluateRankV2DownwardAction } from './rank-v2-downward-governance';

/**
 * Default empty governance config: all pending business numbers are explicitly null
 * so Rank Engine V2 never invents unapproved operational thresholds.
 */
export function createPendingRankV2Config(): RankV2GovernanceConfig {
  return {
    tierRequirements: {
      SILVER: { requiredUniqueFavorites: null, requiredCompletedTrips: null, minCompositeScore: null },
      GOLD: { requiredUniqueFavorites: null, requiredCompletedTrips: null, minCompositeScore: null },
      PLATINUM: { requiredUniqueFavorites: null, requiredCompletedTrips: null, minCompositeScore: null },
      DIAMOND: { requiredUniqueFavorites: null, requiredCompletedTrips: null, minCompositeScore: null },
    },
    surplusCarryoverPolicy: {
      allowCarryoverToHigherTier: null,
      carryoverRetentionRatio: null,
    },
    downwardPolicy: {
      freezeTriggerViolations: null,
      reviewTriggerViolations: null,
      demotionTriggerViolations: null,
      priceBurningFreezeThreshold: null,
      priceBurningReviewThreshold: null,
      priceBurningDemotionThreshold: null,
      requireReviewConfirmationForDemotion: true,
    },
  };
}

function getNextHigherRank(currentRank: RankV2Tier): Exclude<RankV2Tier, 'BRONZE'> | null {
  const idx = RANK_V2_ORDER.indexOf(currentRank);
  if (idx < 0 || idx >= RANK_V2_ORDER.length - 1) return null;
  const next = RANK_V2_ORDER[idx + 1];
  return next === 'BRONZE' ? null : next;
}

function getOneStepLowerRank(currentRank: RankV2Tier): RankV2Tier {
  const idx = RANK_V2_ORDER.indexOf(currentRank);
  if (idx <= 0) return 'BRONZE';
  return RANK_V2_ORDER[idx - 1];
}

function cloneLedger(input: RankV2EvaluationInput['ledger']): RankV2EvaluationInput['ledger'] {
  return {
    ...input,
    processedEntryIds: [...input.processedEntryIds],
  };
}

/**
 * Isolated Rank Engine V2 coordinator (disabled by default via RANK_ENGINE_V2_DEFAULT_ENABLED = false).
 * Preserves cumulative achievements on both promotion and demotion and isolates vehicle evaluation.
 */
export function evaluateCaptainRankV2(
  input: RankV2EvaluationInput,
  config: RankV2GovernanceConfig,
  options?: RankV2EvaluationOptions,
): RankV2EvaluationResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const preservedLedger = cloneLedger(input.ledger);
  const isolatedVehicle = input.vehicleEvaluation ? { ...input.vehicleEvaluation } : null;

  if (!featureEnabled) {
    return {
      engineVersion: 'V2',
      featureEnabled: false,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: input.currentRank,
      decision: 'ENGINE_DISABLED',
      downwardAction: 'NONE',
      upwardBreakdown: null,
      downwardEvaluation: null,
      updatedLedger: preservedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: {
        ar: 'محرك الرتب الجديد (V2) معطّل افتراضياً لحين صدور أمر التفعيل الرسمي.',
        en: 'Rank Engine V2 is disabled by default pending official activation.',
      },
    };
  }

  const downwardEvaluation = evaluateRankV2DownwardAction(input.captainEvaluation, config.downwardPolicy);
  if (downwardEvaluation.configPending) {
    return {
      engineVersion: 'V2',
      featureEnabled: true,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: input.currentRank,
      decision: 'CONFIG_PENDING_APPROVAL',
      downwardAction: 'NONE',
      upwardBreakdown: null,
      downwardEvaluation,
      updatedLedger: preservedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: downwardEvaluation.explanation,
    };
  }

  if (downwardEvaluation.action === 'DEMOTE') {
    const demotedRank = getOneStepLowerRank(input.currentRank);
    return {
      engineVersion: 'V2',
      featureEnabled: true,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: demotedRank,
      decision: 'DEMOTE',
      downwardAction: 'DEMOTE',
      upwardBreakdown: null,
      downwardEvaluation,
      updatedLedger: preservedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: downwardEvaluation.explanation,
    };
  }

  if (downwardEvaluation.action === 'ELIGIBILITY_REVIEW' || downwardEvaluation.action === 'PROMOTION_FREEZE') {
    return {
      engineVersion: 'V2',
      featureEnabled: true,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: input.currentRank,
      decision: downwardEvaluation.action,
      downwardAction: downwardEvaluation.action,
      upwardBreakdown: null,
      downwardEvaluation,
      updatedLedger: preservedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: downwardEvaluation.explanation,
    };
  }

  const targetRank = getNextHigherRank(input.currentRank);
  if (!targetRank) {
    return {
      engineVersion: 'V2',
      featureEnabled: true,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: input.currentRank,
      decision: 'MAINTAIN',
      downwardAction: 'NONE',
      upwardBreakdown: null,
      downwardEvaluation,
      updatedLedger: preservedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: {
        ar: 'الكابتن في أعلى رتبة معتمدة (الماسية) مع استقرار السجل التراكمي.',
        en: 'Captain holds the highest approved rank (DIAMOND) with cumulative ledger preserved.',
      },
    };
  }

  const requirement = config.tierRequirements[targetRank];
  const upwardBreakdown = calculateRankV2UpwardBreakdown({
    targetRank,
    ledger: preservedLedger,
    captainEvaluation: input.captainEvaluation,
    requirement,
    carryoverPolicy: config.surplusCarryoverPolicy,
  });

  if (!upwardBreakdown || !isCarryoverPolicyApproved(config.surplusCarryoverPolicy)) {
    return {
      engineVersion: 'V2',
      featureEnabled: true,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: input.currentRank,
      decision: 'CONFIG_PENDING_APPROVAL',
      downwardAction: 'NONE',
      upwardBreakdown: null,
      downwardEvaluation,
      updatedLedger: preservedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: {
        ar: 'حدود الترقية أو ضوابط ترحيل الفائض لهذه الرتبة بانتظار اعتماد مدير العمليات.',
        en: 'Promotion thresholds or surplus carryover policy for this rank are pending Operations Director approval.',
      },
    };
  }

  const minScore = requirement.minCompositeScore as number;
  if (upwardBreakdown.totalUpwardScore >= minScore) {
    const updatedLedger = commitCompensationAndCarryover(
      preservedLedger,
      upwardBreakdown,
      config.surplusCarryoverPolicy,
    );
    return {
      engineVersion: 'V2',
      featureEnabled: true,
      captainId: input.captainId,
      currentRank: input.currentRank,
      nextRank: targetRank,
      decision: 'PROMOTE',
      downwardAction: 'NONE',
      upwardBreakdown,
      downwardEvaluation,
      updatedLedger,
      vehicleEvaluationIsolated: isolatedVehicle,
      explanation: {
        ar: `ترقية مستحقة إلى رتبة ${targetRank} مع خصم الفائض المستخدم فقط وحفظ الرصيد التراكمي الدائم.`,
        en: `Eligible promotion to ${targetRank} granted with used surplus deducted and permanent cumulative ledger preserved.`,
      },
    };
  }

  return {
    engineVersion: 'V2',
    featureEnabled: true,
    captainId: input.captainId,
    currentRank: input.currentRank,
    nextRank: input.currentRank,
    decision: 'MAINTAIN',
    downwardAction: 'NONE',
    upwardBreakdown,
    downwardEvaluation,
    updatedLedger: preservedLedger,
    vehicleEvaluationIsolated: isolatedVehicle,
    explanation: {
      ar: 'الإبقاء على الرتبة الحالية لحين استيفاء درجة التأهيل المعتمدة.',
      en: 'Current rank maintained until the approved composite score threshold is reached.',
    },
  };
}

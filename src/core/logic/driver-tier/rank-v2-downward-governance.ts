import type {
  RankV2CaptainEvaluationInput,
  RankV2DownwardAction,
  RankV2DownwardEvaluation,
  RankV2DownwardPolicy,
} from './rank-v2-types';

const ACTION_SEVERITY: Record<RankV2DownwardAction, number> = {
  NONE: 0,
  PROMOTION_FREEZE: 1,
  ELIGIBILITY_REVIEW: 2,
  DEMOTE: 3,
};

function isTrackApproved(freeze: number | null, review: number | null, demote: number | null): boolean {
  return (
    typeof freeze === 'number' &&
    freeze > 0 &&
    typeof review === 'number' &&
    review >= freeze &&
    typeof demote === 'number' &&
    demote >= review
  );
}

function resolveTrackAction(
  count: number,
  freezeLimit: number,
  reviewLimit: number,
  demotionLimit: number,
): RankV2DownwardAction {
  if (count >= demotionLimit) return 'DEMOTE';
  if (count >= reviewLimit) return 'ELIGIBILITY_REVIEW';
  if (count >= freezeLimit) return 'PROMOTION_FREEZE';
  return 'NONE';
}

export function isDownwardPolicyApproved(policy: RankV2DownwardPolicy): boolean {
  return (
    isTrackApproved(
      policy.freezeTriggerViolations,
      policy.reviewTriggerViolations,
      policy.demotionTriggerViolations,
    ) &&
    isTrackApproved(
      policy.priceBurningFreezeThreshold,
      policy.priceBurningReviewThreshold,
      policy.priceBurningDemotionThreshold,
    )
  );
}

/**
 * Evaluates independent downward governance actions without ever merging:
 * 1. PROMOTION_FREEZE (تجميد الترقية)
 * 2. ELIGIBILITY_REVIEW (مراجعة التأهيل)
 * 3. DEMOTE (الهبوط الفعلي)
 *
 * Rules enforced:
 * - Subjective negative impressions alone never trigger automatic final demotion.
 * - Repeated price-burning violations against admin policy are evaluated regardless of service/region.
 * - Vehicle evaluation is intentionally absent from this function (separated from captain rank).
 */
export function evaluateRankV2DownwardAction(
  captainEvaluation: RankV2CaptainEvaluationInput,
  policy: RankV2DownwardPolicy,
): RankV2DownwardEvaluation {
  if (!isDownwardPolicyApproved(policy)) {
    return {
      action: 'NONE',
      configPending: true,
      triggeredByPriceBurning: false,
      triggeredByVerifiedViolations: false,
      subjectiveNegativeBlockedAutoDemotion: false,
      reasonCode: 'DOWNWARD_POLICY_PENDING_APPROVAL',
      explanation: {
        ar: 'ضوابط التجميد والمراجعة والهبوط بانتظار اعتماد مدير العمليات في الإعدادات الإدارية.',
        en: 'Freeze, eligibility review, and demotion thresholds are pending Operations Director approval.',
      },
    };
  }

  const verifiedCount = Math.max(0, Math.floor(captainEvaluation.verifiedViolationsCount || 0));
  const priceBurningCount = Math.max(0, Math.floor(captainEvaluation.priceBurningViolationsCount || 0));
  const subjectiveCount = Math.max(0, Math.floor(captainEvaluation.subjectiveNegativeImpressionsCount || 0));

  const verifiedAction = resolveTrackAction(
    verifiedCount,
    policy.freezeTriggerViolations as number,
    policy.reviewTriggerViolations as number,
    policy.demotionTriggerViolations as number,
  );
  const priceBurningAction = resolveTrackAction(
    priceBurningCount,
    policy.priceBurningFreezeThreshold as number,
    policy.priceBurningReviewThreshold as number,
    policy.priceBurningDemotionThreshold as number,
  );

  const strongestAction: RankV2DownwardAction =
    ACTION_SEVERITY[priceBurningAction] >= ACTION_SEVERITY[verifiedAction]
      ? priceBurningAction
      : verifiedAction;
  const triggeredByVerifiedViolations = verifiedAction !== 'NONE';
  const triggeredByPriceBurning = priceBurningAction !== 'NONE';

  if (verifiedCount === 0 && priceBurningCount === 0) {
    const subjectiveBlocked = subjectiveCount > 0;
    return {
      action: 'NONE',
      configPending: false,
      triggeredByPriceBurning: false,
      triggeredByVerifiedViolations: false,
      subjectiveNegativeBlockedAutoDemotion: subjectiveBlocked,
      reasonCode: subjectiveBlocked ? 'SUBJECTIVE_IMPRESSION_NO_AUTO_DEMOTION' : 'CLEAN_RECORD',
      explanation: subjectiveBlocked
        ? {
            ar: 'تم رصد انطباع سلبي فردي دون مخالفة موثقة؛ لا يُتخذ هبوط تلقائي بحق الكابتن.',
            en: 'Subjective negative impression recorded without a verified violation; no automatic demotion applied.',
          }
        : {
            ar: 'السجل التشغيلي خالٍ من المخالفات الموثقة ومخالفات حرق الأسعار.',
            en: 'Operational record is clear of verified and price-burning violations.',
          },
    };
  }

  if (strongestAction === 'DEMOTE') {
    if (policy.requireReviewConfirmationForDemotion && !captainEvaluation.reviewConfirmedDemotion) {
      return {
        action: 'ELIGIBILITY_REVIEW',
        configPending: false,
        triggeredByPriceBurning,
        triggeredByVerifiedViolations,
        subjectiveNegativeBlockedAutoDemotion: false,
        reasonCode: 'ELIGIBILITY_REVIEW_REQUIRED_BEFORE_DEMOTION',
        explanation: {
          ar: 'تم إحالة الحساب إلى مراجعة التأهيل قبل أي قرار هبوط فعلي، مع الإبقاء على الرتبة الحالية لحين البت الإداري.',
          en: 'Account referred to eligibility review prior to actual demotion; current rank preserved pending confirmation.',
        },
      };
    }

    return {
      action: 'DEMOTE',
      configPending: false,
      triggeredByPriceBurning,
      triggeredByVerifiedViolations,
      subjectiveNegativeBlockedAutoDemotion: false,
      reasonCode: 'CONFIRMED_ACTUAL_DEMOTION',
      explanation: {
        ar: 'تقرّر الهبوط الفعلي بموجب المخالفات الموثقة واستيفاء المراجعة، مع الاحتفاظ الكامل برصيد الإنجازات التراكمي.',
        en: 'Actual demotion confirmed based on verified violations and review; cumulative achievements remain preserved.',
      },
    };
  }

  if (strongestAction === 'ELIGIBILITY_REVIEW') {
    return {
      action: 'ELIGIBILITY_REVIEW',
      configPending: false,
      triggeredByPriceBurning,
      triggeredByVerifiedViolations,
      subjectiveNegativeBlockedAutoDemotion: false,
      reasonCode: 'ELIGIBILITY_REVIEW_TRIGGERED',
      explanation: {
        ar: 'تفعيل مسار مراجعة التأهيل بشكل مستقل دون تنفيذ هبوط تلقائي فوري.',
        en: 'Eligibility review triggered independently without automatic immediate demotion.',
      },
    };
  }

  if (strongestAction === 'PROMOTION_FREEZE') {
    return {
      action: 'PROMOTION_FREEZE',
      configPending: false,
      triggeredByPriceBurning,
      triggeredByVerifiedViolations,
      subjectiveNegativeBlockedAutoDemotion: false,
      reasonCode: 'PROMOTION_FREEZE_TRIGGERED',
      explanation: {
        ar: 'تفعيل تجميد الترقية فقط مع الإبقاء على الرتبة الحالية وعدم دمج التجميد مع الهبوط.',
        en: 'Promotion freeze activated independently while maintaining current rank without merging into demotion.',
      },
    };
  }

  return {
    action: 'NONE',
    configPending: false,
    triggeredByPriceBurning: false,
    triggeredByVerifiedViolations: false,
    subjectiveNegativeBlockedAutoDemotion: false,
    reasonCode: 'BELOW_ACTION_THRESHOLDS',
    explanation: {
      ar: 'المخالفات المسجلة دون حد التجميد المعتمد إدارياً.',
      en: 'Recorded violations remain below the admin-approved freeze threshold.',
    },
  };
}

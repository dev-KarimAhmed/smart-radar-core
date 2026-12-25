import { RANK_ENGINE_V2_DEFAULT_ENABLED, type RankV2BilingualMessage, type RankV2Tier } from './rank-v2-types';
import { calculateBayesianAdCredibilityScore, type RankV2AdCredibilityInput } from './rank-v2-weekly-monthly';
import { RANK_V2_PRICE_BURNING_FREEZE_WEEKS, RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS } from './rank-v2-downward-matrix';
import { QUALIFIED_TRIP_MODE } from './rank-v2-qualified-referral';

export const BRONZE_MIN_STABLE_QUALIFIED_RIDERS = 5 as const;
export const BRONZE_MIN_REAL_FIELD_TRIPS = 1 as const;

export const TIER_PROGRESSION_V25_INVARIANTS = Object.freeze({
  bronzeMinStableQualifiedRiders: BRONZE_MIN_STABLE_QUALIFIED_RIDERS,
  bronzeMinRealFieldTrips: BRONZE_MIN_REAL_FIELD_TRIPS,
  qualifiedTripMode: QUALIFIED_TRIP_MODE,
  dummyCaptainLinksCountForBronze: false as const,
  captainRecruitmentMode: 'DEFERRED_OPTIONAL_ACCELERATOR' as const,
  diamondSpreadLinkGate: 'DECOUPLED_FIELD_EXCELLENCE_ONLY' as const,
  peerToPeerNameVisibility: 'HIDDEN_ZERO_PEER_VISIBILITY' as const,
  inviterViewMaskingRequired: true as const,
  phoneExposedToReferrals: false as const,
  adNucleusEliminated: true as const,
});

export type BronzeActivationStatus =
  | 'ENGINE_DISABLED'
  | 'CONFIG_PENDING_APPROVAL'
  | 'BRONZE_PENDING_VERIFIED_RIDERS'
  | 'BRONZE_PENDING_FIELD_ACTIVITY'
  | 'BRONZE_BLOCKED_AD_CREDIBILITY'
  | 'BRONZE_ACTIVATED_VERIFIED';

export interface BronzeActivationInput {
  captainAtomicId: string;
  qualifiedStableRidersCount: number;
  realFieldTripsCount: number;
  adCredibility: RankV2AdCredibilityInput;
  unverifiedCaptainLinksCount?: number;
}

export interface BronzeActivationConfig {
  minBronzeAdCredibility: number | null;
}

export interface BronzeActivationResult {
  engineVersion: 'V2.5';
  featureEnabled: boolean;
  status: BronzeActivationStatus;
  bronzeActivated: boolean;
  credibilityShieldApplied: boolean;
  bayesianCredibilityNormalized: number;
  dummyCaptainLinksIgnored: true;
  explanation: RankV2BilingualMessage;
}

export type PromotionCleanlinessStatus =
  | 'ENGINE_DISABLED'
  | 'DIAMOND_DEFERRED_UNTIL_SPREAD_LINK'
  | 'PROMOTION_CLEANLINESS_BLOCKED_PRICE_BURNING'
  | 'PROMOTION_CLEANLINESS_CLEAR';

export interface TierPromotionCleanlinessInput {
  targetRank: Exclude<RankV2Tier, 'BRONZE'>;
  repeatedPriceBurningWeeksInMonth: number;
  isolatedSinglePriceWarningsCount?: number;
  recruitedCaptainsCount?: number;
}

export interface TierPromotionCleanlinessResult {
  engineVersion: 'V2.5';
  featureEnabled: boolean;
  status: PromotionCleanlinessStatus;
  eligibleToProceedToScoreCheck: boolean;
  captainRecruitmentMandatory: false;
  captainRecruitmentMode: 'DEFERRED_OPTIONAL_ACCELERATOR';
  diamondDeferredUntilSpreadLink: boolean;
  explanation: RankV2BilingualMessage;
}

export interface CaptainVisibilityResult {
  visibility: 'HIDDEN_ZERO_PEER_VISIBILITY' | 'INVITER_MASKED_STATUS_ONLY';
  displayLabel: string | null;
  atomicId: string | null;
  qualificationStatus: 'QUALIFIED' | 'PENDING_ACTIVATION' | null;
  fullNameExposed: false;
  phoneExposed: false;
  explanation: RankV2BilingualMessage;
}

export const createPendingBronzeConfig = (): BronzeActivationConfig => ({ minBronzeAdCredibility: null });
const nonNegInt = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Matches SQL mask_display_name ("Ahmed Mohamed Ali" -> "Ahmed M.") without exposing full PII. */
export function maskCaptainDisplayName(fullName: string): string | null {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[1][0]}.`;
}

/** Verified Bronze Activation Gate: >=5 stable verified riders + >=1 real field trip + Bayesian credibility shield. */
export function evaluateBronzeActivationGate(
  input: BronzeActivationInput,
  config: BronzeActivationConfig,
  options: { featureEnabled?: boolean } = {},
): BronzeActivationResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const credibility = calculateBayesianAdCredibilityScore(input.adCredibility);
  const shieldApplied = nonNegInt(input.adCredibility.totalRatingsCount) < RANK_V2_TOP_GATE_MIN_VERIFIED_RATINGS;

  const mk = (status: BronzeActivationStatus, bronzeActivated: boolean, ar: string, en: string): BronzeActivationResult => ({
    engineVersion: 'V2.5',
    featureEnabled,
    status,
    bronzeActivated,
    credibilityShieldApplied: shieldApplied,
    bayesianCredibilityNormalized: credibility.normalized,
    dummyCaptainLinksIgnored: true,
    explanation: { ar, en },
  });

  if (!featureEnabled) return mk('ENGINE_DISABLED', false, 'بوابة تفعيل البرونزي (V2.5) معزولة ومقفلة افتراضياً.', 'Bronze activation gate (V2.5) is isolated and disabled by default.');
  if (nonNegInt(input.qualifiedStableRidersCount) < BRONZE_MIN_STABLE_QUALIFIED_RIDERS) {
    return mk('BRONZE_PENDING_VERIFIED_RIDERS', false, 'بانتظار استكمال 5 ركاب حقيقيين برحلات موثقة لتفعيل البرونزي (لا تُحتسب الروابط الصورية).', 'Pending 5 verified riders with real trips to activate Bronze (dummy links without real trips do not count).');
  }
  if (nonNegInt(input.realFieldTripsCount) < BRONZE_MIN_REAL_FIELD_TRIPS) {
    return mk('BRONZE_PENDING_FIELD_ACTIVITY', false, 'بانتظار تسجيل نشاط ميداني فعلي (رحلة حقيقية واحدة على الأقل بعد الاتفاق والتنفيذ أو الاكتمال).', 'Pending real field activity (at least 1 agreed-execution or completed trip).');
  }
  if (!shieldApplied) {
    if (typeof config.minBronzeAdCredibility !== 'number' || !Number.isFinite(config.minBronzeAdCredibility)) {
      return mk('CONFIG_PENDING_APPROVAL', false, 'عتبة مصداقية البرونزي بانتظار اعتمادها الرقمي من مدير العمليات.', 'Bronze ad-credibility threshold is pending Operations Director approval.');
    }
    if (credibility.normalized < config.minBronzeAdCredibility) {
      return mk('BRONZE_BLOCKED_AD_CREDIBILITY', false, 'تعذر تفعيل البرونزي لهبوط مؤشر مصداقية الإعلان دون الحد المعتمد.', 'Bronze activation blocked due to ad credibility falling below the approved minimum.');
    }
  }
  return mk('BRONZE_ACTIVATED_VERIFIED', true, 'تم تفعيل رتبة البرونزي بعد تحقق ثبات 5 ركاب حقيقيين ونشاط ميداني فعلي وسلامة مصداقية الإعلان.', 'Bronze rank activated after confirming 5 stable verified riders, real field activity, and clear ad credibility.');
}

/** Promotion Cleanliness Gate: Record 14 price burning + deferred optional captain recruitment + deferred Diamond. */
export function evaluateTierPromotionCleanlinessGate(
  input: TierPromotionCleanlinessInput,
  options: { featureEnabled?: boolean } = {},
): TierPromotionCleanlinessResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const base = {
    engineVersion: 'V2.5' as const,
    featureEnabled,
    captainRecruitmentMandatory: false as const,
    captainRecruitmentMode: 'DEFERRED_OPTIONAL_ACCELERATOR' as const,
    diamondDeferredUntilSpreadLink: false as const,
  };

  if (!featureEnabled) {
    return { ...base, status: 'ENGINE_DISABLED', eligibleToProceedToScoreCheck: false, explanation: { ar: 'بوابة نظافة الارتقاء (V2.5) معزولة ومقفلة افتراضياً.', en: 'Promotion cleanliness gate (V2.5) is isolated and disabled by default.' } };
  }
  if (nonNegInt(input.repeatedPriceBurningWeeksInMonth) >= RANK_V2_PRICE_BURNING_FREEZE_WEEKS) {
    return {
      ...base,
      status: 'PROMOTION_CLEANLINESS_BLOCKED_PRICE_BURNING',
      eligibleToProceedToScoreCheck: false,
      explanation: {
        ar: 'تم تجميد الارتقاء لنهاية الشهر لتكرار حرق السعر خلال الأسبوع، مع حفظ رتبتك ورصيدك التراكمي.',
        en: 'Promotion frozen through month-end due to weekly repeated price burning, preserving current rank and cumulative ledger.',
      },
    };
  }
  return {
    ...base,
    status: 'PROMOTION_CLEANLINESS_CLEAR',
    eligibleToProceedToScoreCheck: true,
    explanation: {
      ar: 'سجل الشهر نظيف من تكرار حرق السعر؛ يُسمح بالانتقال لتقييم معادلة الصعود (40/40/20) في جميع الرتب بما فيها الماسي دون اشتراط تجنيد كباتن.',
      en: 'Monthly record is clean of repeated price burning; eligible to proceed to 40/40/20 upward evaluation across all ranks including Diamond without mandatory captain recruitment.',
    },
  };
}

/** Enforces PII & anti-cartel privacy: zero peer-to-peer visibility; masked first-name + initial for inviter only. */
export function formatCaptainReferralVisibility(params: {
  viewerRelation: 'INVITER' | 'PEER_INVITEE';
  fullName: string;
  atomicId: string;
  isQualified: boolean;
}): CaptainVisibilityResult {
  if (params.viewerRelation === 'PEER_INVITEE') {
    return {
      visibility: 'HIDDEN_ZERO_PEER_VISIBILITY',
      displayLabel: null,
      atomicId: null,
      qualificationStatus: null,
      fullNameExposed: false,
      phoneExposed: false,
      explanation: {
        ar: 'إخفاء تام للأسماء بين الكباتن المدعوين حمايةً للخصوصية ومنعاً للتكتلات.',
        en: 'Full peer-to-peer name hiding enforced to protect privacy and prevent collusion.',
      },
    };
  }
  return {
    visibility: 'INVITER_MASKED_STATUS_ONLY',
    displayLabel: maskCaptainDisplayName(params.fullName),
    atomicId: params.atomicId.trim() || null,
    qualificationStatus: params.isQualified ? 'QUALIFIED' : 'PENDING_ACTIVATION',
    fullNameExposed: false,
    phoneExposed: false,
    explanation: {
      ar: 'يظهر للداعي فقط اسم معتّم وحالة الأهلية دون رقم هاتف أو كشف أفقي بين الكباتن.',
      en: 'Inviter sees only a masked name and qualification status without phone numbers or peer visibility.',
    },
  };
}

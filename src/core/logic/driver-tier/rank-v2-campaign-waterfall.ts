import { RANK_ENGINE_V2_DEFAULT_ENABLED, type RankV2BilingualMessage, type RankV2Tier } from './rank-v2-types';
import { evaluateCaptainRankGeoScopeMatch, type RankV2CampaignGeoTarget, type RankV2CaptainGeoProfile } from './rank-v2-tier-matrix';

/**
 * @deprecated Superseded by `allocateAdWalletWavesV212` in `rank-v2-ad-wallet-wave-allocator.ts`
 * (V2.12 Continuous Ring Single-Dose Waves — Sections 29, 30, 41, 44). Kept read-only under Law 99.
 */
export const CAMPAIGN_WATERFALL_ORDER: readonly RankV2Tier[] = Object.freeze([
  'DIAMOND', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE',
]);

/** @deprecated Superseded by `AD_WALLET_WAVE_V212_INVARIANTS` (`priorityHoldWindowEliminated`, `engagementExclusionEliminated`). */
export const CAMPAIGN_WATERFALL_INVARIANTS = Object.freeze({
  adNucleusEliminated: true as const,
  slideDurationMode: 'UNIFIED' as const,
  createsAutomaticFinancialEntitlement: false as const,
  waterfallDirection: 'TOP_TO_BOTTOM' as const,
  isOperationalEntitlementOnly: true as const,
  isPurchasableSubscription: false as const,
});

export type WaterfallSpilloverReason =
  | 'NONE_FILLED'
  | 'HOLDING_IN_HIGHER_TIER_WINDOW'
  | 'WATERFALL_SPILLOVER_CAPACITY_EXHAUSTED'
  | 'WATERFALL_SPILLOVER_WINDOW_ELAPSED'
  | 'LOWEST_TIER_EXHAUSTED';

export type CampaignWaterfallStatus =
  | 'ENGINE_DISABLED'
  | 'CONFIG_PENDING_APPROVAL'
  | 'CAMPAIGN_FULLY_ALLOCATED'
  | 'HOLDING_IN_HIGHER_TIER_WINDOW'
  | 'CAMPAIGN_PARTIALLY_ALLOCATED_EXHAUSTED';

export interface CampaignWaterfallConfig {
  priorityWindowHoursByRank: Readonly<Record<RankV2Tier, number | null>>;
  minFillRatioToHoldTier: number | null;
  minRecentEngagementScore: number | null;
  minAdCredibilityGate: number | null;
}

export interface CampaignWaterfallCandidate {
  captainAtomicId: string;
  currentRank: RankV2Tier;
  geoScopeMatches: boolean;
  captainGeoProfile?: RankV2CaptainGeoProfile;
  availableWalletSlots: number;
  recentEngagementScore: number;
  adCredibilityScore: number;
  priorityScore: number;
  isRestrictedOrSuspended?: boolean;
}

export interface CampaignWaterfallInput {
  campaignId: string;
  requiredCampaignSlots: number;
  campaignGeoTarget?: RankV2CampaignGeoTarget;
  elapsedHoursByRank?: Readonly<Partial<Record<RankV2Tier, number>>>;
  candidates: readonly CampaignWaterfallCandidate[];
}

export interface WaterfallAllocatedCaptain {
  allocationOrder: number;
  captainAtomicId: string;
  tier: RankV2Tier;
  priorityScore: number;
  slideDurationMode: 'UNIFIED';
  createsAutomaticFinancialEntitlement: false;
}

export interface WaterfallTierStepTrace {
  tier: RankV2Tier;
  eligibleCandidatesCount: number;
  allocatedCount: number;
  remainingAfterTier: number;
  spilloverReason: WaterfallSpilloverReason;
}

export interface CampaignWaterfallResult {
  engineVersion: 'V2.5';
  featureEnabled: boolean;
  status: CampaignWaterfallStatus;
  campaignId: string;
  requiredCampaignSlots: number;
  allocatedCaptains: readonly WaterfallAllocatedCaptain[];
  remainingUnfilledSlots: number;
  tierTrace: readonly WaterfallTierStepTrace[];
  adNucleusEliminated: true;
  slideDurationMode: 'UNIFIED';
  createsAutomaticFinancialEntitlement: false;
  explanation: RankV2BilingualMessage;
}

const NULL_HOURS_BY_RANK: Readonly<Record<RankV2Tier, null>> = Object.freeze({
  BRONZE: null, SILVER: null, GOLD: null, PLATINUM: null, DIAMOND: null,
});

export const createPendingWaterfallConfig = (): CampaignWaterfallConfig => ({
  priorityWindowHoursByRank: { ...NULL_HOURS_BY_RANK },
  minFillRatioToHoldTier: null,
  minRecentEngagementScore: null,
  minAdCredibilityGate: null,
});

const isUnitRatio = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const isNonNeg = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

const WATERFALL_MSG: Record<CampaignWaterfallStatus, RankV2BilingualMessage> = {
  ENGINE_DISABLED: {
    ar: 'محرك شلال توزيع حملات الشركات (V2.5) معزول ومقفل افتراضياً لحين التفعيل الرسمي.',
    en: 'Corporate campaign waterfall engine (V2.5) is isolated and disabled by default until official activation.',
  },
  CONFIG_PENDING_APPROVAL: {
    ar: 'نوافذ الأولوية وحدود التفاعل ونسب التغطية لشلال الحملات بانتظار اعتمادها الرقمي من مدير العمليات.',
    en: 'Waterfall priority windows, engagement threshold, and fill ratio are pending numeric approval from the Operations Director.',
  },
  CAMPAIGN_FULLY_ALLOCATED: {
    ar: 'تم استيعاب فرص حملة الشركة بالكامل عبر شلال الرتب مع احترام الأولوية والانتقال التلقائي الآمن.',
    en: 'Corporate campaign slots fully allocated across the tier waterfall with automatic spillover.',
  },
  HOLDING_IN_HIGHER_TIER_WINDOW: {
    ar: 'الحملة حققت نسبة التغطية الدنيا داخل نافذة أولوية الرتبة الأعلى وتحتفظ بالسبق لحين انقضاء النافذة.',
    en: 'Campaign met the minimum fill ratio within the higher tier priority window and holds priority until the window elapses.',
  },
  CAMPAIGN_PARTIALLY_ALLOCATED_EXHAUSTED: {
    ar: 'تم استيعاب كافة الكباتن المؤهلين عبر جميع الرتب الخمس حتى البرونزي مع بقاء جزء غير مغطى لعدم توفر محافظ شاغرة إضافية.',
    en: 'All eligible captains across all five tiers down to Bronze were allocated, with remaining slots unfilled due to capacity.',
  },
};

/** Dual-Trigger Tier Waterfall allocator (DIAMOND -> BRONZE) preventing upper-tier campaign starvation. */
export function evaluateCorporateCampaignWaterfall(
  input: CampaignWaterfallInput,
  config: CampaignWaterfallConfig,
  options: { featureEnabled?: boolean } = {},
): CampaignWaterfallResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const required = Number.isFinite(input.requiredCampaignSlots) && input.requiredCampaignSlots > 0 ? Math.floor(input.requiredCampaignSlots) : 0;
  const base = {
    engineVersion: 'V2.5' as const,
    featureEnabled,
    campaignId: input.campaignId.trim(),
    requiredCampaignSlots: required,
    allocatedCaptains: Object.freeze([] as WaterfallAllocatedCaptain[]),
    remainingUnfilledSlots: required,
    tierTrace: Object.freeze([] as WaterfallTierStepTrace[]),
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  };
  if (!featureEnabled) return { ...base, status: 'ENGINE_DISABLED', explanation: WATERFALL_MSG.ENGINE_DISABLED };

  const allHoursValid = CAMPAIGN_WATERFALL_ORDER.every((t) => isNonNeg(config.priorityWindowHoursByRank[t]));
  if (!allHoursValid || !isUnitRatio(config.minFillRatioToHoldTier) || !isUnitRatio(config.minRecentEngagementScore) || !isUnitRatio(config.minAdCredibilityGate)) {
    return { ...base, status: 'CONFIG_PENDING_APPROVAL', explanation: WATERFALL_MSG.CONFIG_PENDING_APPROVAL };
  }

  const allocated: WaterfallAllocatedCaptain[] = [];
  const trace: WaterfallTierStepTrace[] = [];
  let remaining = required;
  let heldInHigherTier = false;

  for (const tier of CAMPAIGN_WATERFALL_ORDER) {
    if (remaining <= 0) break;
    const eligible = input.candidates
      .filter((c) => {
        const geoOk = input.campaignGeoTarget && c.captainGeoProfile
          ? evaluateCaptainRankGeoScopeMatch({ rank: c.currentRank, captainGeo: c.captainGeoProfile, campaignGeo: input.campaignGeoTarget }, { featureEnabled }).matches
          : c.geoScopeMatches;
        return (
          c.currentRank === tier && !c.isRestrictedOrSuspended && geoOk &&
          Number.isFinite(c.availableWalletSlots) && Math.floor(c.availableWalletSlots) >= 1 &&
          Number.isFinite(c.recentEngagementScore) && c.recentEngagementScore >= config.minRecentEngagementScore! &&
          Number.isFinite(c.adCredibilityScore) && c.adCredibilityScore >= config.minAdCredibilityGate!
        );
      })
      .sort((a, b) =>
        b.priorityScore !== a.priorityScore ? b.priorityScore - a.priorityScore
          : b.recentEngagementScore !== a.recentEngagementScore ? b.recentEngagementScore - a.recentEngagementScore
          : b.adCredibilityScore !== a.adCredibilityScore ? b.adCredibilityScore - a.adCredibilityScore
          : a.captainAtomicId.localeCompare(b.captainAtomicId),
      );

    let allocatedInTier = 0;
    for (const c of eligible) {
      if (remaining <= 0) break;
      allocated.push({
        allocationOrder: allocated.length + 1, captainAtomicId: c.captainAtomicId.trim(), tier,
        priorityScore: c.priorityScore, slideDurationMode: 'UNIFIED', createsAutomaticFinancialEntitlement: false,
      });
      allocatedInTier += 1;
      remaining -= 1;
    }

    if (remaining === 0) {
      trace.push({ tier, eligibleCandidatesCount: eligible.length, allocatedCount: allocatedInTier, remainingAfterTier: 0, spilloverReason: 'NONE_FILLED' });
      break;
    }
    if (tier === 'BRONZE') {
      trace.push({ tier, eligibleCandidatesCount: eligible.length, allocatedCount: allocatedInTier, remainingAfterTier: remaining, spilloverReason: 'LOWEST_TIER_EXHAUSTED' });
      break;
    }

    const tierWindow = config.priorityWindowHoursByRank[tier]!;
    const elapsed = Math.max(0, Number(input.elapsedHoursByRank?.[tier] ?? 0));
    const fillRatio = required > 0 ? allocated.length / required : 1;
    if (eligible.length > 0 && elapsed < tierWindow && fillRatio >= config.minFillRatioToHoldTier!) {
      trace.push({ tier, eligibleCandidatesCount: eligible.length, allocatedCount: allocatedInTier, remainingAfterTier: remaining, spilloverReason: 'HOLDING_IN_HIGHER_TIER_WINDOW' });
      heldInHigherTier = true;
      break;
    }

    const reason: WaterfallSpilloverReason =
      eligible.length === 0 || elapsed < tierWindow ? 'WATERFALL_SPILLOVER_CAPACITY_EXHAUSTED' : 'WATERFALL_SPILLOVER_WINDOW_ELAPSED';
    trace.push({ tier, eligibleCandidatesCount: eligible.length, allocatedCount: allocatedInTier, remainingAfterTier: remaining, spilloverReason: reason });
  }

  const status: CampaignWaterfallStatus =
    remaining === 0 ? 'CAMPAIGN_FULLY_ALLOCATED' : heldInHigherTier ? 'HOLDING_IN_HIGHER_TIER_WINDOW' : 'CAMPAIGN_PARTIALLY_ALLOCATED_EXHAUSTED';

  return {
    ...base,
    status,
    allocatedCaptains: Object.freeze(allocated),
    remainingUnfilledSlots: remaining,
    tierTrace: Object.freeze(trace),
    explanation: WATERFALL_MSG[status],
  };
}

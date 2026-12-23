import { RANK_ENGINE_V2_DEFAULT_ENABLED, RANK_V2_ORDER, type RankV2BilingualMessage, type RankV2Tier } from './rank-v2-types';
import { RANK_V2_APPROVED_BASE_WALLET_CAPACITY, RANK_V2_APPROVED_TIER_MATRIX, type RankV2GeographicScope } from './rank-v2-tier-matrix';

/** Locked constitutional invariants for Ad Wallet & Corporate Campaign Distribution (PKG-01-V2.4/V2.7). */
export const AD_WALLET_CONSTITUTIONAL_INVARIANTS = Object.freeze({
  adNucleusEliminated: true as const,
  slideDurationMode: 'UNIFIED' as const,
  createsAutomaticFinancialEntitlement: false as const,
  selfPublishIsolatedFromCorporate: true as const,
  isOperationalEntitlementOnly: true as const,
  isPurchasableSubscription: false as const,
});

export type AdWalletEvaluationStatus = 'ENGINE_DISABLED' | 'CONFIG_PENDING_APPROVAL' | 'CAPACITY_CALCULATED';
export type CampaignDistributionStatus =
  | 'ENGINE_DISABLED'
  | 'CONFIG_PENDING_APPROVAL'
  | 'CORPORATE_CAMPAIGN_PRIORITY_READY';

export interface AdWalletExpansionConfig {
  baseCapacityByRank: Readonly<Record<RankV2Tier, number | null>>;
  maxExpansionCapByRank: Readonly<Record<RankV2Tier, number | null>>;
  selfPublishCapByRank: Readonly<Record<RankV2Tier, number | null>>;
  subscribersPerExtraSlot: number | null;
}

export interface AdWalletCapacityInput {
  captainAtomicId: string;
  currentRank: RankV2Tier;
  qualifiedSubscribersCount: number;
}

export interface AdWalletCapacityResult {
  engineVersion: 'V2.4';
  featureEnabled: boolean;
  status: AdWalletEvaluationStatus;
  captainAtomicId: string;
  currentRank: RankV2Tier;
  geographicScope?: RankV2GeographicScope;
  baseRankCapacity: number | null;
  extraExpansionSlots: number | null;
  totalCorporateWalletCapacity: number | null;
  selfPublishCap: number | null;
  adNucleusEliminated: true;
  slideDurationMode: 'UNIFIED';
  createsAutomaticFinancialEntitlement: false;
  explanation: RankV2BilingualMessage;
}

export interface CorporateCampaignPriorityConfig {
  rankWeight: number | null;
  qualifiedNetworkWeight: number | null;
  adCredibilityWeight: number | null;
  networkNormalizationTarget: number | null;
  minAdCredibilityGate: number | null;
}

export interface CorporateCampaignCandidate {
  captainAtomicId: string;
  currentRank: RankV2Tier;
  qualifiedSubscribersCount: number;
  adCredibilityScore: number;
  isRestrictedOrSuspended?: boolean;
}

export interface RankedCorporateCampaignSlot {
  priorityPosition: number;
  captainAtomicId: string;
  currentRank: RankV2Tier;
  priorityScore: number;
  slideDurationMode: 'UNIFIED';
  createsAutomaticFinancialEntitlement: false;
}

export interface CorporateCampaignDistributionResult {
  engineVersion: 'V2.4';
  featureEnabled: boolean;
  status: CampaignDistributionStatus;
  adNucleusEliminated: true;
  slideDurationMode: 'UNIFIED';
  createsAutomaticFinancialEntitlement: false;
  rankedCaptains: readonly RankedCorporateCampaignSlot[];
  excludedCaptainIds: readonly string[];
  explanation: RankV2BilingualMessage;
}

export interface AdWalletEngineOptions {
  featureEnabled?: boolean;
}

const NULL_BY_RANK: Readonly<Record<RankV2Tier, null>> = Object.freeze({
  BRONZE: null, SILVER: null, GOLD: null, PLATINUM: null, DIAMOND: null,
});

export const createPendingAdWalletConfig = (): AdWalletExpansionConfig => ({
  baseCapacityByRank: { ...NULL_BY_RANK },
  maxExpansionCapByRank: { ...NULL_BY_RANK },
  selfPublishCapByRank: { ...NULL_BY_RANK },
  subscribersPerExtraSlot: null,
});

/** Uses approved Section 1 active wallet capacities (5/10/20/25/50) while keeping unapproved expansion fields null. */
export const createApprovedBaseAdWalletConfig = (): AdWalletExpansionConfig => ({
  baseCapacityByRank: { ...RANK_V2_APPROVED_BASE_WALLET_CAPACITY },
  maxExpansionCapByRank: { ...NULL_BY_RANK },
  selfPublishCapByRank: { ...NULL_BY_RANK },
  subscribersPerExtraSlot: null,
});

export const createPendingCampaignPriorityConfig = (): CorporateCampaignPriorityConfig => ({
  rankWeight: null,
  qualifiedNetworkWeight: null,
  adCredibilityWeight: null,
  networkNormalizationTarget: null,
  minAdCredibilityGate: null,
});

const isNonNeg = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isPos = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const clamp01 = (v: number): number => (!Number.isFinite(v) || v <= 0 ? 0 : v >= 1 ? 1 : v);
const round4 = (v: number): number => Math.round(v * 10000) / 10000;

const WALLET_MSG: Record<AdWalletEvaluationStatus, RankV2BilingualMessage> = {
  ENGINE_DISABLED: {
    ar: 'محرك المحفظة الإعلانية (V2.4) معزول ومقفل افتراضياً لحين التفعيل الرسمي.',
    en: 'Ad wallet engine (V2.4) is isolated and disabled by default until official activation.',
  },
  CONFIG_PENDING_APPROVAL: {
    ar: 'إعدادات سعة المحفظة الإعلانية بانتظار اعتماد القيم الرقمية من مدير العمليات.',
    en: 'Ad wallet capacity configuration is pending numeric approval from the Operations Director.',
  },
  CAPACITY_CALCULATED: {
    ar: 'تم احتساب سعة المحفظة الإعلانية وفق الرتبة والمشتركين المؤهلين بلا نواة إعلانية وبزمن شريحة موحّد.',
    en: 'Ad wallet capacity calculated from rank and qualified subscribers without ad nucleus and with unified slide duration.',
  },
};

const CAMPAIGN_MSG: Record<CampaignDistributionStatus, RankV2BilingualMessage> = {
  ENGINE_DISABLED: {
    ar: 'محرك أولوية توزيع حملات الشركات (V2.4) معزول ومقفل افتراضياً لحين التفعيل الرسمي.',
    en: 'Corporate campaign priority engine (V2.4) is isolated and disabled by default until official activation.',
  },
  CONFIG_PENDING_APPROVAL: {
    ar: 'أوزان أولوية توزيع حملات الشركات وبوابة المصداقية بانتظار اعتمادها الرقمي من مدير العمليات.',
    en: 'Corporate campaign priority weights and credibility gate are pending numeric approval from the Operations Director.',
  },
  CORPORATE_CAMPAIGN_PRIORITY_READY: {
    ar: 'أولوية توزيع حملات الشركات جاهزة بزمن شريحة موحّد ودون أي استحقاق مالي تلقائي.',
    en: 'Corporate campaign distribution priority ready with unified slide duration and no automatic financial entitlement.',
  },
};

/** Pure config-driven Ad Wallet expansion calculator: baseRankCapacity + min(maxExpansionCap, floor(qualified / step)). */
export function evaluateAdWalletCapacity(
  input: AdWalletCapacityInput,
  config: AdWalletExpansionConfig,
  options: AdWalletEngineOptions = {},
): AdWalletCapacityResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const base = {
    engineVersion: 'V2.4' as const,
    featureEnabled,
    captainAtomicId: input.captainAtomicId.trim(),
    currentRank: input.currentRank,
    geographicScope: RANK_V2_APPROVED_TIER_MATRIX[input.currentRank].geographicScope,
    baseRankCapacity: null,
    extraExpansionSlots: null,
    totalCorporateWalletCapacity: null,
    selfPublishCap: null,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  };
  if (!featureEnabled) return { ...base, status: 'ENGINE_DISABLED', explanation: WALLET_MSG.ENGINE_DISABLED };

  const baseCap = config.baseCapacityByRank[input.currentRank];
  const maxExp = config.maxExpansionCapByRank[input.currentRank];
  const selfCap = config.selfPublishCapByRank[input.currentRank];
  const step = config.subscribersPerExtraSlot;
  if (!isNonNeg(baseCap) || !isNonNeg(maxExp) || !isNonNeg(selfCap) || !isPos(step)) {
    return { ...base, status: 'CONFIG_PENDING_APPROVAL', explanation: WALLET_MSG.CONFIG_PENDING_APPROVAL };
  }

  const qualified = Number.isFinite(input.qualifiedSubscribersCount) && input.qualifiedSubscribersCount > 0 ? Math.floor(input.qualifiedSubscribersCount) : 0;
  const extraSlots = Math.min(Math.floor(maxExp), Math.floor(qualified / step));
  return {
    ...base,
    status: 'CAPACITY_CALCULATED',
    baseRankCapacity: Math.floor(baseCap),
    extraExpansionSlots: extraSlots,
    totalCorporateWalletCapacity: Math.floor(baseCap) + extraSlots,
    selfPublishCap: Math.floor(selfCap),
    explanation: WALLET_MSG.CAPACITY_CALCULATED,
  };
}

/** @deprecated Superseded by allocateAdWalletWavesV212 in rank-v2-ad-wallet-wave-allocator.ts (V2.12 SSOT). */
export function rankCaptainsForCorporateCampaign(
  candidates: readonly CorporateCampaignCandidate[],
  config: CorporateCampaignPriorityConfig,
  options: AdWalletEngineOptions = {},
): CorporateCampaignDistributionResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const base = {
    engineVersion: 'V2.4' as const,
    featureEnabled,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
    rankedCaptains: Object.freeze([] as RankedCorporateCampaignSlot[]),
    excludedCaptainIds: Object.freeze([] as string[]),
  };
  if (!featureEnabled) return { ...base, status: 'ENGINE_DISABLED', explanation: CAMPAIGN_MSG.ENGINE_DISABLED };

  const { rankWeight, qualifiedNetworkWeight, adCredibilityWeight, networkNormalizationTarget, minAdCredibilityGate } = config;
  if (
    !isNonNeg(rankWeight) || !isNonNeg(qualifiedNetworkWeight) || !isNonNeg(adCredibilityWeight) ||
    !isPos(networkNormalizationTarget) || !isNonNeg(minAdCredibilityGate) ||
    rankWeight + qualifiedNetworkWeight + adCredibilityWeight <= 0
  ) {
    return { ...base, status: 'CONFIG_PENDING_APPROVAL', explanation: CAMPAIGN_MSG.CONFIG_PENDING_APPROVAL };
  }

  const totalWeight = rankWeight + qualifiedNetworkWeight + adCredibilityWeight;
  const excluded: string[] = [];
  const scored: Array<{ c: CorporateCampaignCandidate; id: string; score: number; cred: number; net: number }> = [];
  for (const c of candidates) {
    const id = c.captainAtomicId.trim();
    if (!id) continue;
    const cred = clamp01(c.adCredibilityScore);
    if (c.isRestrictedOrSuspended || cred < minAdCredibilityGate) { excluded.push(id); continue; }
    const rankNorm = (Math.max(0, RANK_V2_ORDER.indexOf(c.currentRank)) + 1) / RANK_V2_ORDER.length;
    const net = Number.isFinite(c.qualifiedSubscribersCount) && c.qualifiedSubscribersCount > 0 ? Math.floor(c.qualifiedSubscribersCount) : 0;
    const score = round4((rankNorm * rankWeight + Math.min(1, net / networkNormalizationTarget) * qualifiedNetworkWeight + cred * adCredibilityWeight) / totalWeight);
    scored.push({ c, id, score, cred, net });
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.cred !== a.cred ? b.cred - a.cred : b.net !== a.net ? b.net - a.net : a.id.localeCompare(b.id)));

  return {
    ...base,
    status: 'CORPORATE_CAMPAIGN_PRIORITY_READY',
    rankedCaptains: Object.freeze(scored.map((e, i): RankedCorporateCampaignSlot => ({
      priorityPosition: i + 1, captainAtomicId: e.id, currentRank: e.c.currentRank,
      priorityScore: e.score, slideDurationMode: 'UNIFIED', createsAutomaticFinancialEntitlement: false,
    }))),
    excludedCaptainIds: Object.freeze(excluded),
    explanation: CAMPAIGN_MSG.CORPORATE_CAMPAIGN_PRIORITY_READY,
  };
}

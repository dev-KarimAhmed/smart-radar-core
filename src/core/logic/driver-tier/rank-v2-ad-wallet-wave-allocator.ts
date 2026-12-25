import { RANK_ENGINE_V2_DEFAULT_ENABLED, type RankV2BilingualMessage, type RankV2Tier } from './rank-v2-types';
import {
  RANK_V2_APPROVED_TIER_MATRIX,
  evaluateCaptainRankGeoScopeMatch,
  type RankV2CampaignGeoTarget,
  type RankV2CaptainGeoProfile,
  type RankV2GeographicScope,
} from './rank-v2-tier-matrix';
import { createApprovedBaseAdWalletConfig, type AdWalletExpansionConfig } from './rank-v2-ad-wallet-campaigns';

/** Locked constitutional invariants for Operational Ad Wallet Wave Distribution (PKG-01-V2.12). */
export const AD_WALLET_WAVE_V212_INVARIANTS = Object.freeze({
  engineVersion: 'V2.12' as const,
  defaultFeatureEnabled: RANK_ENGINE_V2_DEFAULT_ENABLED,
  isOperationalEntitlementOnly: true as const,
  isPurchasableSubscription: false as const,
  consumptionLogicEliminated: true as const,
  allowsDuplicateCampaignInSameWallet: false as const,
  priorityHoldWindowEliminated: true as const,
  engagementExclusionEliminated: true as const,
  expansionConfigStatus: 'PRESERVED_AS_IS' as const,
  riderTripDeliveryMode: 'UNIFORM_ALL_RIDERS' as const,
  ringRotationMode: 'OPTION_A_PURE_RING_STALE_RECYCLE' as const,
  soleCorporateDistributionEngine: 'V2.12-WAVE-RING' as const,
  adTrappingStrictlyForbidden: true as const,
  exclusiveImpressionLocking: false as const,
  slideDurationMode: 'UNIFIED' as const,
  createsAutomaticFinancialEntitlement: false as const,
});

/** Approved Option (A) stale unviewed slot recycle threshold (48h, 0% captain penalty — Section 44). */
export const AD_WALLET_APPROVED_STALE_RECYCLE_HOURS = 48 as const;

export const AD_WALLET_DESCENDING_RANK_RING: readonly RankV2Tier[] = Object.freeze([
  'DIAMOND', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE',
]);

export const AD_WALLET_TRIP_DELIVERY_STATUSES = new Set([
  'ACCEPTED', 'ARRIVED', 'STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS',
]);

export interface AdWalletCapacitySummaryV212 {
  rank: RankV2Tier; geographicScope: RankV2GeographicScope; geographicScopeLabel: Readonly<RankV2BilingualMessage>;
  baseCapacity: number; extraExpansionSlots: number; totalCapacity: number;
  expansionConfigPendingApproval: boolean; qualifiedSubscribersCount: number;
}
export interface AdWalletWaveCaptainInput {
  captainAtomicId: string; currentRank: RankV2Tier; captainGeo: RankV2CaptainGeoProfile;
  qualifiedSubscribersCount?: number; existingCampaignIds?: readonly string[];
  lastAllocatedAtMs?: number; isRestrictedOrSuspended?: boolean;
}
export interface AdWalletWaveCampaignInput {
  campaignId: string; campaignGeo: RankV2CampaignGeoTarget; remainingSlots: number;
}
export interface AdWalletWaveAllocationEntry {
  captainAtomicId: string; captainRank: RankV2Tier; campaignId: string; doseWaveNumber: number;
  geographicScope: RankV2GeographicScope; slotIndexAfterAllocation: number;
  slideDurationMode: 'UNIFIED'; riderTripDeliveryMode: 'UNIFORM_ALL_RIDERS';
}
export interface AdWalletWaveCaptainSnapshot {
  captainAtomicId: string; currentRank: RankV2Tier; baseCapacity: number; extraExpansionSlots: number;
  totalCapacity: number; filledSlotsCount: number; remainingEmptySlots: number; campaignIds: readonly string[];
}
export type AdWalletWaveStatus = 'ENGINE_DISABLED' | 'WAVES_ALLOCATED' | 'NO_ELIGIBLE_ALLOCATIONS';
export interface AdWalletWaveAllocationResult {
  engineVersion: 'V2.12'; featureEnabled: boolean; status: AdWalletWaveStatus; wavesCompleted: number;
  allocations: readonly AdWalletWaveAllocationEntry[]; captainSnapshots: readonly AdWalletWaveCaptainSnapshot[];
  remainingCampaignSlots: Readonly<Record<string, number>>; excludedCaptainIds: readonly string[];
  invariants: typeof AD_WALLET_WAVE_V212_INVARIANTS; explanation: RankV2BilingualMessage;
}
export interface RiderTripWalletAdItem {
  campaignId: string; title: string; posterUrl: string | null; targetUrl: string | null;
  doseWaveNumber: number; geoScope: string;
}

const isNonNeg = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isPos = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Resolves operational wallet capacity from SSOT base ladder while preserving unapproved expansion config as-is. */
export function resolveOperationalWalletCapacityV212(params: {
  rank: RankV2Tier;
  qualifiedSubscribersCount?: number;
  expansionConfig?: AdWalletExpansionConfig;
}): AdWalletCapacitySummaryV212 {
  const spec = RANK_V2_APPROVED_TIER_MATRIX[params.rank];
  const cfg = params.expansionConfig ?? createApprovedBaseAdWalletConfig();
  const baseCapacity = isNonNeg(cfg.baseCapacityByRank[params.rank])
    ? Math.floor(cfg.baseCapacityByRank[params.rank] as number)
    : spec.activeAdWalletCapacity;
  const maxExp = cfg.maxExpansionCapByRank[params.rank];
  const step = cfg.subscribersPerExtraSlot;
  const qualified = isNonNeg(params.qualifiedSubscribersCount) ? Math.floor(params.qualifiedSubscribersCount) : 0;

  if (!isNonNeg(maxExp) || !isPos(step)) {
    return {
      rank: params.rank, geographicScope: spec.geographicScope, geographicScopeLabel: spec.geographicScopeLabel,
      baseCapacity, extraExpansionSlots: 0, totalCapacity: baseCapacity,
      expansionConfigPendingApproval: true, qualifiedSubscribersCount: qualified,
    };
  }
  const extraExpansionSlots = Math.min(Math.floor(maxExp), Math.floor(qualified / step));
  return {
    rank: params.rank, geographicScope: spec.geographicScope, geographicScopeLabel: spec.geographicScopeLabel,
    baseCapacity, extraExpansionSlots, totalCapacity: baseCapacity + extraExpansionSlots,
    expansionConfigPendingApproval: false, qualifiedSubscribersCount: qualified,
  };
}

/**
 * Continuous Ring Single-Dose Wave Allocator (V2.12):
 * Tours DIAMOND -> PLATINUM -> GOLD -> SILVER -> BRONZE giving 1 dose per eligible wallet per wave,
 * fewest slots first then longest waiting (zero favoritism), zero duplicate campaigns per wallet,
 * strict 5-tier geographic scope matching, and zero ad-consumption tracking.
 */
export function allocateAdWalletWavesV212(
  params: { captains: readonly AdWalletWaveCaptainInput[]; campaigns: readonly AdWalletWaveCampaignInput[]; expansionConfig?: AdWalletExpansionConfig },
  options: { featureEnabled?: boolean } = {},
): AdWalletWaveAllocationResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  if (!featureEnabled) {
    return {
      engineVersion: 'V2.12', featureEnabled: false, status: 'ENGINE_DISABLED', wavesCompleted: 0,
      allocations: Object.freeze([]), captainSnapshots: Object.freeze([]),
      remainingCampaignSlots: Object.freeze({}), excludedCaptainIds: Object.freeze([]),
      invariants: AD_WALLET_WAVE_V212_INVARIANTS,
      explanation: {
        ar: 'محرك توزيع موجات المحفظة الإعلانية (V2.12) معزول ومقفل افتراضياً لحين التفعيل الرسمي.',
        en: 'Ad wallet wave allocator engine (V2.12) is isolated and disabled by default until official activation.',
      },
    };
  }

  const excluded: string[] = [];
  const states = new Map<string, { input: AdWalletWaveCaptainInput; cap: AdWalletCapacitySummaryV212; held: Set<string>; lastMs: number }>();
  let maxCapacity = 0;

  for (const c of params.captains) {
    const id = c.captainAtomicId.trim();
    if (!id) continue;
    if (c.isRestrictedOrSuspended) { excluded.push(id); continue; }
    const cap = resolveOperationalWalletCapacityV212({
      rank: c.currentRank, qualifiedSubscribersCount: c.qualifiedSubscribersCount, expansionConfig: params.expansionConfig,
    });
    const held = new Set((c.existingCampaignIds ?? []).map((x) => x.trim()).filter(Boolean));
    maxCapacity = Math.max(maxCapacity, cap.totalCapacity);
    states.set(id, { input: { ...c, captainAtomicId: id }, cap, held, lastMs: Number.isFinite(c.lastAllocatedAtMs) ? (c.lastAllocatedAtMs as number) : 0 });
  }

  const pool = params.campaigns
    .filter((cmp) => cmp.campaignId.trim() && isPos(cmp.remainingSlots))
    .map((cmp) => ({ campaignId: cmp.campaignId.trim(), campaignGeo: cmp.campaignGeo, remaining: Math.floor(cmp.remainingSlots) }));

  const allocations: AdWalletWaveAllocationEntry[] = [];
  const maxExistingHeld = Array.from(states.values()).reduce((m, s) => Math.max(m, s.held.size), 0);
  let wavesCompleted = 0, tick = 1;

  for (let waveNumber = 1; waveNumber <= maxCapacity; waveNumber += 1) {
    if (!pool.some((cmp) => cmp.remaining > 0)) break;
    let waveAllocated = 0;
    for (const rank of AD_WALLET_DESCENDING_RANK_RING) {
      const rankCandidates = Array.from(states.values())
        .filter((s) => s.input.currentRank === rank && s.held.size < waveNumber && s.held.size < s.cap.totalCapacity)
        .sort((a, b) => (a.held.size !== b.held.size ? a.held.size - b.held.size : a.lastMs !== b.lastMs ? a.lastMs - b.lastMs : a.input.captainAtomicId.localeCompare(b.input.captainAtomicId)));

      for (const st of rankCandidates) {
        const chosen = pool.find(
          (cmp) => cmp.remaining > 0 && !st.held.has(cmp.campaignId) &&
            evaluateCaptainRankGeoScopeMatch({ rank, captainGeo: st.input.captainGeo, campaignGeo: cmp.campaignGeo }, { featureEnabled: true }).matches,
        );
        if (!chosen) continue;
        chosen.remaining -= 1;
        st.held.add(chosen.campaignId);
        st.lastMs = Math.max(st.lastMs + 1, tick);
        tick += 1;
        waveAllocated += 1;
        allocations.push({
          captainAtomicId: st.input.captainAtomicId, captainRank: rank, campaignId: chosen.campaignId,
          doseWaveNumber: waveNumber, geographicScope: st.cap.geographicScope,
          slotIndexAfterAllocation: st.held.size, slideDurationMode: 'UNIFIED', riderTripDeliveryMode: 'UNIFORM_ALL_RIDERS',
        });
      }
    }
    if (waveAllocated > 0) wavesCompleted += 1;
    else if (waveNumber > maxExistingHeld) break;
  }

  const remainingCampaignSlots: Record<string, number> = {};
  for (const cmp of pool) remainingCampaignSlots[cmp.campaignId] = cmp.remaining;
  const captainSnapshots = Array.from(states.values()).map((s): AdWalletWaveCaptainSnapshot => ({
    captainAtomicId: s.input.captainAtomicId, currentRank: s.input.currentRank,
    baseCapacity: s.cap.baseCapacity, extraExpansionSlots: s.cap.extraExpansionSlots, totalCapacity: s.cap.totalCapacity,
    filledSlotsCount: s.held.size, remainingEmptySlots: Math.max(0, s.cap.totalCapacity - s.held.size),
    campaignIds: Object.freeze(Array.from(s.held)),
  }));

  return {
    engineVersion: 'V2.12', featureEnabled: true, status: allocations.length > 0 ? 'WAVES_ALLOCATED' : 'NO_ELIGIBLE_ALLOCATIONS',
    wavesCompleted, allocations: Object.freeze(allocations), captainSnapshots: Object.freeze(captainSnapshots),
    remainingCampaignSlots: Object.freeze(remainingCampaignSlots), excludedCaptainIds: Object.freeze(excluded),
    invariants: AD_WALLET_WAVE_V212_INVARIANTS,
    explanation: allocations.length > 0
      ? { ar: 'تم توزيع الإعلانات بنظام الدائرة المتصلة (جرعة واحدة من الماسي للبرونزي ثم الجرعة الثانية) بلا تكرار إعلاني ومع تدوير الحصص الراكدة.', en: 'Ads allocated via continuous ring single-dose waves (Diamond to Bronze then Wave #2) with zero duplicates and non-punitive stale-slot rotation.' }
      : { ar: 'لا توجد محافظ مؤهلة مطابقة جغرافياً أو مخزون حملات متاح في هذه الدورة.', en: 'No geographically matched eligible wallets or remaining campaign slots available in this cycle.' },
  };
}

/** Uniformly selects active captain wallet ads for every rider starting a trip with that captain (zero discrimination). */
export function selectRiderTripWalletAdsV212(params: { tripStatus: string; captainWalletAds: readonly RiderTripWalletAdItem[] }) {
  const eligible = AD_WALLET_TRIP_DELIVERY_STATUSES.has(String(params.tripStatus || '').trim().toUpperCase());
  const deduped: RiderTripWalletAdItem[] = [];
  const seen = new Set<string>();
  if (eligible) {
    for (const ad of params.captainWalletAds) {
      if (!ad.campaignId || seen.has(ad.campaignId)) continue;
      seen.add(ad.campaignId);
      deduped.push(ad);
    }
  }
  return { eligible, deliveryMode: 'UNIFORM_ALL_RIDERS' as const, slideDurationMode: 'UNIFIED' as const, ads: Object.freeze(deduped) };
}

export interface StaleSlotRecycleCandidate {
  allocationId: string; captainAtomicId: string; campaignId: string;
  allocatedAtMs: number; verifiedImpressionsCount: number; status: 'ACTIVE' | 'EXPIRED' | 'RELEASED';
}

/** Option (A) Non-Punitive Stale-Slot Recycler: guarantees zero ad trapping without penalizing captain rank or rating. */
export function recycleStaleUnviewedSlotsV212(
  params: { slots: readonly StaleSlotRecycleCandidate[]; nowMs: number; maxUnviewedHours: number | null },
  options: { featureEnabled?: boolean } = {},
) {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const base = {
    engineVersion: 'V2.12' as const, featureEnabled,
    adTrappingStrictlyForbidden: true as const, exclusiveImpressionLocking: false as const, captainRankPenalty: 0 as const,
  };
  if (!featureEnabled) return { ...base, status: 'ENGINE_DISABLED' as const, recycledIds: Object.freeze([] as string[]), keptIds: Object.freeze([] as string[]) };
  if (!isPos(params.maxUnviewedHours)) return { ...base, status: 'CONFIG_PENDING_APPROVAL' as const, recycledIds: Object.freeze([] as string[]), keptIds: Object.freeze([] as string[]) };

  const cutoffMs = params.nowMs - params.maxUnviewedHours * 3_600_000;
  const recycledIds: string[] = [];
  const keptIds: string[] = [];
  for (const s of params.slots) {
    if (s.status !== 'ACTIVE') continue;
    if (s.verifiedImpressionsCount <= 0 && s.allocatedAtMs <= cutoffMs) recycledIds.push(s.allocationId);
    else keptIds.push(s.allocationId);
  }
  return { ...base, status: 'RECYCLED_TO_RING' as const, recycledIds: Object.freeze(recycledIds), keptIds: Object.freeze(keptIds) };
}

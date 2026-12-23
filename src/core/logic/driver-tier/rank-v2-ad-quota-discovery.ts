import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  type RankV2BilingualMessage,
  type RankV2EvaluationOptions,
  type RankV2Tier,
} from './rank-v2-types';
import {
  RANK_V2_APPROVED_TIER_MATRIX,
  evaluateCaptainRankGeoScopeMatch,
  type RankV2CaptainGeoProfile,
  type RankV2GeographicScope,
} from './rank-v2-tier-matrix';

export const RANK_V29_ENGINE_VERSION = 'V2.9-AD-QUOTA-AND-GEO-DISCOVERY' as const;

export type CaptainSelfAdMediaType = 'IMAGE' | 'POST' | 'VIDEO';

/** Locked Control Room base self-ad quota (F-07): 1 post + 1 video; extras require paid add-on. */
export const RANK_V29_BASE_SELF_AD_QUOTA = Object.freeze({
  freePostSlots: 1 as const,
  freeVideoSlots: 1 as const,
  extraSlotsRequirePayment: true as const,
  paidAddonPricingPendingApproval: true as const,
  separateFromOperationalRankWallet: true as const,
});

export interface RankV29PaidAddonConfig {
  /** Admin-approved price per extra post slot (null = pending approval, fail-closed). */
  extraPostPriceJod: number | null;
  /** Admin-approved price per extra video slot (null = pending approval, fail-closed). */
  extraVideoPriceJod: number | null;
}

export interface RankV29ControlRoomQuotaInput {
  captainId: string;
  captainRank: RankV2Tier;
  requestedMediaType: CaptainSelfAdMediaType;
  activeSelfPostsCount: number;
  activeSelfVideosCount: number;
  paidExtraPostSlotsOwned: number;
  paidExtraVideoSlotsOwned: number;
}

export type RankV29QuotaDecision =
  | 'ENGINE_DISABLED'
  | 'ALLOWED_BASE_QUOTA'
  | 'ALLOWED_PAID_ENTITLEMENT'
  | 'PAID_ADDON_REQUIRED_CONFIG_PENDING'
  | 'PAID_ADDON_REQUIRED';

export interface RankV29ControlRoomQuotaResult {
  engineVersion: typeof RANK_V29_ENGINE_VERSION;
  featureEnabled: boolean;
  decision: RankV29QuotaDecision;
  allowed: boolean;
  requiresPaidAddon: boolean;
  estimatedAddonPriceJod: number | null;
  operationalRankWalletCapacity: 5 | 10 | 20 | 25 | 50;
  remainingBasePosts: number;
  remainingBaseVideos: number;
  explanation: RankV2BilingualMessage;
}

export interface RankV29GeoAdCandidate {
  adId: string;
  captainId: string;
  captainRank: RankV2Tier;
  captainGeo: RankV2CaptainGeoProfile;
  mediaType: CaptainSelfAdMediaType;
  seatLabel: string;
  imageUrl?: string | null;
  videoUrl?: string | null;
  postBody?: string | null;
  caption?: string | null;
  status: 'ACTIVE' | 'PAUSED';
}

export interface RankV29SafePublicAdProjection {
  adId: string;
  captainId: string;
  mediaType: CaptainSelfAdMediaType;
  seatLabel: string;
  imageUrl: string | null;
  videoUrl: string | null;
  postBody: string | null;
  caption: string | null;
  matchedScope: RankV2GeographicScope;
  piiStripped: true;
}

export interface RankV29GeoDiscoveryResult {
  engineVersion: typeof RANK_V29_ENGINE_VERSION;
  featureEnabled: boolean;
  visibleAds: RankV29SafePublicAdProjection[];
  filteredOutCount: number;
  explanation: RankV2BilingualMessage;
}

export function createPendingPaidAddonConfigV29(): RankV29PaidAddonConfig {
  return { extraPostPriceJod: null, extraVideoPriceJod: null };
}

/**
 * Evaluates Control Room self-ad upload quota (F-07):
 * 1 base post + 1 base video; any additional slot requires paid entitlement.
 * Strictly separated from operational rank wallet capacity (5/10/20/25/50).
 */
export function evaluateCaptainControlRoomAdQuotaV29(
  input: RankV29ControlRoomQuotaInput,
  pricing: RankV29PaidAddonConfig = createPendingPaidAddonConfigV29(),
  options?: RankV2EvaluationOptions,
): RankV29ControlRoomQuotaResult {
  const walletCap = RANK_V2_APPROVED_TIER_MATRIX[input.captainRank].activeAdWalletCapacity;
  const usedPosts = Math.max(0, Math.floor(input.activeSelfPostsCount));
  const usedVideos = Math.max(0, Math.floor(input.activeSelfVideosCount));
  const remBasePosts = Math.max(0, RANK_V29_BASE_SELF_AD_QUOTA.freePostSlots - usedPosts);
  const remBaseVideos = Math.max(0, RANK_V29_BASE_SELF_AD_QUOTA.freeVideoSlots - usedVideos);

  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  if (!featureEnabled) {
    return {
      engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: false, decision: 'ENGINE_DISABLED',
      allowed: false, requiresPaidAddon: false, estimatedAddonPriceJod: null,
      operationalRankWalletCapacity: walletCap, remainingBasePosts: remBasePosts, remainingBaseVideos: remBaseVideos,
      explanation: {
        ar: 'محرك حصة إعلانات غرفة التحكم (1 بوست + 1 فيديو — V2.9) معطّل افتراضياً لحين أمر التفعيل الرسمي.',
        en: 'Control Room self-ad quota engine (1 post + 1 video — V2.9) is disabled by default pending official activation.',
      },
    };
  }

  const isVideo = input.requestedMediaType === 'VIDEO';
  const used = isVideo ? usedVideos : usedPosts;
  const baseLimit = isVideo ? RANK_V29_BASE_SELF_AD_QUOTA.freeVideoSlots : RANK_V29_BASE_SELF_AD_QUOTA.freePostSlots;
  const paidOwned = Math.max(0, Math.floor(isVideo ? input.paidExtraVideoSlotsOwned : input.paidExtraPostSlotsOwned));

  if (used < baseLimit) {
    return {
      engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: true, decision: 'ALLOWED_BASE_QUOTA',
      allowed: true, requiresPaidAddon: false, estimatedAddonPriceJod: null,
      operationalRankWalletCapacity: walletCap, remainingBasePosts: remBasePosts, remainingBaseVideos: remBaseVideos,
      explanation: {
        ar: 'الإعلان ضمن الحصة الأساسية المشمولة في غرفة التحكم (1 بوست + 1 فيديو).',
        en: 'Ad falls within the included Control Room base quota (1 post + 1 video).',
      },
    };
  }

  if (used < baseLimit + paidOwned) {
    return {
      engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: true, decision: 'ALLOWED_PAID_ENTITLEMENT',
      allowed: true, requiresPaidAddon: false, estimatedAddonPriceJod: null,
      operationalRankWalletCapacity: walletCap, remainingBasePosts: remBasePosts, remainingBaseVideos: remBaseVideos,
      explanation: {
        ar: 'الإعلان مغطّى برصيد الإضافات المدفوعة المفعّلة للكابتن في غرفة التحكم.',
        en: 'Ad is covered by the captain’s active paid add-on slot entitlement.',
      },
    };
  }

  const unitPrice = isVideo ? pricing.extraVideoPriceJod : pricing.extraPostPriceJod;
  if (unitPrice === null || !Number.isFinite(unitPrice) || unitPrice <= 0) {
    return {
      engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: true, decision: 'PAID_ADDON_REQUIRED_CONFIG_PENDING',
      allowed: false, requiresPaidAddon: true, estimatedAddonPriceJod: null,
      operationalRankWalletCapacity: walletCap, remainingBasePosts: remBasePosts, remainingBaseVideos: remBaseVideos,
      explanation: {
        ar: 'تم استيفاء الحصة الأساسية (1 بوست + 1 فيديو)؛ الإضافات المدفوعة بانتظار اعتماد التسعيرة الرسمية.',
        en: 'Base quota reached (1 post + 1 video); paid add-on pricing is pending official approval.',
      },
    };
  }

  return {
    engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: true, decision: 'PAID_ADDON_REQUIRED',
    allowed: false, requiresPaidAddon: true, estimatedAddonPriceJod: unitPrice,
    operationalRankWalletCapacity: walletCap, remainingBasePosts: remBasePosts, remainingBaseVideos: remBaseVideos,
    explanation: {
      ar: 'تم استيفاء الحصة الأساسية (1 بوست + 1 فيديو)؛ يتطلب النشر الإضافي تفعيل إضافة مدفوعة.',
      en: 'Base quota reached (1 post + 1 video); publishing extra slots requires a paid add-on.',
    },
  };
}

/**
 * Safe Geographic Ad Discovery Filter (F-10):
 * Filters active captain ads strictly by V2.7 rank geographic scope and strips all PII.
 */
export function evaluateGeographicAdDiscoveryV29(
  riderLocation: { districtId: string; governorateId: string },
  candidates: readonly RankV29GeoAdCandidate[],
  options?: RankV2EvaluationOptions,
): RankV29GeoDiscoveryResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  if (!featureEnabled) {
    return {
      engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: false,
      visibleAds: [], filteredOutCount: candidates.length,
      explanation: {
        ar: 'محرك العرض الجغرافي لإعلانات الكباتن حسب الرتبة (V2.9) معطّل افتراضياً لحين أمر التفعيل الرسمي.',
        en: 'Rank-scoped geographic captain ad discovery engine (V2.9) is disabled by default pending official activation.',
      },
    };
  }

  const visibleAds: RankV29SafePublicAdProjection[] = [];
  let filteredOutCount = 0;

  for (const ad of candidates) {
    if (ad.status !== 'ACTIVE') {
      filteredOutCount += 1;
      continue;
    }
    const geoMatch = evaluateCaptainRankGeoScopeMatch(
      {
        rank: ad.captainRank,
        captainGeo: ad.captainGeo,
        campaignGeo: { targetDistrictId: riderLocation.districtId, targetGovernorateId: riderLocation.governorateId },
      },
      { featureEnabled: true },
    );
    if (!geoMatch.matches) {
      filteredOutCount += 1;
      continue;
    }
    visibleAds.push({
      adId: ad.adId,
      captainId: ad.captainId,
      mediaType: ad.mediaType,
      seatLabel: ad.seatLabel,
      imageUrl: ad.imageUrl ?? null,
      videoUrl: ad.videoUrl ?? null,
      postBody: ad.postBody ?? null,
      caption: ad.caption ?? null,
      matchedScope: geoMatch.geographicScope,
      piiStripped: true,
    });
  }

  return {
    engineVersion: RANK_V29_ENGINE_VERSION, featureEnabled: true, visibleAds, filteredOutCount,
    explanation: {
      ar: 'تمت تصفية إعلانات الكباتن النشطة وفق النطاق الجغرافي المعتمد لرتبة كل كابتن مع تجريد كافة البيانات الشخصية.',
      en: 'Active captain ads filtered strictly by each captain’s operational rank geographic scope with all PII stripped.',
    },
  };
}

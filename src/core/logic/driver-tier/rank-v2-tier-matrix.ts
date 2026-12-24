import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  RANK_V2_ORDER,
  type RankV2BilingualMessage,
  type RankV2Tier,
} from './rank-v2-types';

/** Five distinct constitutional geographic scopes matching Section 1 of the approved rank ladder. */
export type RankV2GeographicScope =
  | 'HOME_DISTRICT'
  | 'HOME_DISTRICT_AND_ADJACENT_DISTRICTS'
  | 'HOME_GOVERNORATE_AND_ADJACENT_DISTRICTS'
  | 'HOME_GOVERNORATE_AND_ADJACENT_GOVERNORATES'
  | 'NATIONWIDE';

export interface RankV2ApprovedTierSpec {
  readonly rank: RankV2Tier;
  readonly rankOrder: 1 | 2 | 3 | 4 | 5;
  readonly displayName: Readonly<RankV2BilingualMessage>;
  readonly geographicScope: RankV2GeographicScope;
  readonly geographicScopeLabel: Readonly<RankV2BilingualMessage>;
  readonly activeAdWalletCapacity: 5 | 10 | 20 | 25 | 50;
  readonly isOperationalEntitlementOnly: true;
  readonly isPurchasableSubscription: false;
  readonly adNucleusEliminated: true;
  readonly slideDurationMode: 'UNIFIED';
  readonly createsAutomaticFinancialEntitlement: false;
}

/** Locked constitutional invariants for the 5-tier rank ladder (PKG-01-V2.7). */
export const RANK_V2_TIER_MATRIX_INVARIANTS = Object.freeze({
  rankOrder: RANK_V2_ORDER,
  isOperationalEntitlementOnly: true as const,
  isPurchasableSubscription: false as const,
  adNucleusEliminated: true as const,
  slideDurationMode: 'UNIFIED' as const,
  createsAutomaticFinancialEntitlement: false as const,
});

/** Single Source of Truth (SSOT) for the 5 approved ranks, geographic scopes, and active ad wallet capacities. */
export const RANK_V2_APPROVED_TIER_MATRIX: Readonly<Record<RankV2Tier, RankV2ApprovedTierSpec>> = Object.freeze({
  BRONZE: Object.freeze({
    rank: 'BRONZE' as const,
    rankOrder: 1 as const,
    displayName: Object.freeze({ ar: 'برونزي', en: 'Bronze' }),
    geographicScope: 'HOME_DISTRICT' as const,
    geographicScopeLabel: Object.freeze({
      ar: 'إعلانات لواء الانتساب',
      en: 'Home district ads',
    }),
    activeAdWalletCapacity: 5 as const,
    isOperationalEntitlementOnly: true as const,
    isPurchasableSubscription: false as const,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  }),
  SILVER: Object.freeze({
    rank: 'SILVER' as const,
    rankOrder: 2 as const,
    displayName: Object.freeze({ ar: 'فضي', en: 'Silver' }),
    geographicScope: 'HOME_DISTRICT_AND_ADJACENT_DISTRICTS' as const,
    geographicScopeLabel: Object.freeze({
      ar: 'إعلانات لواء الانتساب والألوية المجاورة',
      en: 'Home district and adjacent districts ads',
    }),
    activeAdWalletCapacity: 10 as const,
    isOperationalEntitlementOnly: true as const,
    isPurchasableSubscription: false as const,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  }),
  GOLD: Object.freeze({
    rank: 'GOLD' as const,
    rankOrder: 3 as const,
    displayName: Object.freeze({ ar: 'ذهبي', en: 'Gold' }),
    geographicScope: 'HOME_GOVERNORATE_AND_ADJACENT_DISTRICTS' as const,
    geographicScopeLabel: Object.freeze({
      ar: 'إعلانات محافظة الانتساب + الألوية المجاورة',
      en: 'Home governorate and adjacent districts ads',
    }),
    activeAdWalletCapacity: 20 as const,
    isOperationalEntitlementOnly: true as const,
    isPurchasableSubscription: false as const,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  }),
  PLATINUM: Object.freeze({
    rank: 'PLATINUM' as const,
    rankOrder: 4 as const,
    displayName: Object.freeze({ ar: 'بلاتيني', en: 'Platinum' }),
    geographicScope: 'HOME_GOVERNORATE_AND_ADJACENT_GOVERNORATES' as const,
    geographicScopeLabel: Object.freeze({
      ar: 'إعلانات محافظة الانتساب + المحافظات المجاورة',
      en: 'Home governorate and adjacent governorates ads',
    }),
    activeAdWalletCapacity: 25 as const,
    isOperationalEntitlementOnly: true as const,
    isPurchasableSubscription: false as const,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  }),
  DIAMOND: Object.freeze({
    rank: 'DIAMOND' as const,
    rankOrder: 5 as const,
    displayName: Object.freeze({ ar: 'ماسي', en: 'Diamond' }),
    geographicScope: 'NATIONWIDE' as const,
    geographicScopeLabel: Object.freeze({
      ar: 'إعلانات كل الدولة',
      en: 'Nationwide ads',
    }),
    activeAdWalletCapacity: 50 as const,
    isOperationalEntitlementOnly: true as const,
    isPurchasableSubscription: false as const,
    adNucleusEliminated: true as const,
    slideDurationMode: 'UNIFIED' as const,
    createsAutomaticFinancialEntitlement: false as const,
  }),
});

/** Approved active ad wallet capacities per rank (5 / 10 / 20 / 25 / 50). */
export const RANK_V2_APPROVED_BASE_WALLET_CAPACITY: Readonly<Record<RankV2Tier, number>> = Object.freeze({
  BRONZE: RANK_V2_APPROVED_TIER_MATRIX.BRONZE.activeAdWalletCapacity,
  SILVER: RANK_V2_APPROVED_TIER_MATRIX.SILVER.activeAdWalletCapacity,
  GOLD: RANK_V2_APPROVED_TIER_MATRIX.GOLD.activeAdWalletCapacity,
  PLATINUM: RANK_V2_APPROVED_TIER_MATRIX.PLATINUM.activeAdWalletCapacity,
  DIAMOND: RANK_V2_APPROVED_TIER_MATRIX.DIAMOND.activeAdWalletCapacity,
});

export interface RankV2CaptainGeoProfile {
  homeDistrictId: string;
  homeGovernorateId: string;
  countryCode?: string;
  adjacentDistrictIds?: readonly string[];
  adjacentGovernorateIds?: readonly string[];
}

export interface RankV2CampaignGeoTarget {
  targetDistrictId?: string | null;
  targetGovernorateId?: string | null;
  countryCode?: string;
  isNationwide?: boolean;
}

export type RankV2GeoScopeMatchStatus =
  | 'ENGINE_DISABLED'
  | 'GEO_SCOPE_MATCHED'
  | 'GEO_SCOPE_OUT_OF_RANGE';

export interface RankV2GeoScopeMatchResult {
  engineVersion: 'V2.7';
  featureEnabled: boolean;
  status: RankV2GeoScopeMatchStatus;
  rank: RankV2Tier;
  geographicScope: RankV2GeographicScope;
  matches: boolean;
  isOperationalEntitlementOnly: true;
  isPurchasableSubscription: false;
  explanation: RankV2BilingualMessage;
}

const norm = (value: string | null | undefined): string => String(value ?? '').trim().toUpperCase();
const normSet = (items?: readonly string[]): Set<string> => new Set((items ?? []).map(norm).filter(Boolean));

export function getApprovedRankTierSpec(rank: RankV2Tier): RankV2ApprovedTierSpec {
  return RANK_V2_APPROVED_TIER_MATRIX[rank];
}

/** Pure SSOT geographic scope matcher enforcing the exact 5-tier operational ad reach hierarchy. */
export function evaluateCaptainRankGeoScopeMatch(
  params: {
    rank: RankV2Tier;
    captainGeo: RankV2CaptainGeoProfile;
    campaignGeo: RankV2CampaignGeoTarget;
  },
  options: { featureEnabled?: boolean } = {},
): RankV2GeoScopeMatchResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const spec = RANK_V2_APPROVED_TIER_MATRIX[params.rank];
  const base = {
    engineVersion: 'V2.7' as const,
    featureEnabled,
    rank: params.rank,
    geographicScope: spec.geographicScope,
    isOperationalEntitlementOnly: true as const,
    isPurchasableSubscription: false as const,
  };
  if (!featureEnabled) {
    return {
      ...base,
      status: 'ENGINE_DISABLED',
      matches: false,
      explanation: {
        ar: 'محرك النطاق الجغرافي لسلم الرتب (V2.7) معزول ومقفل افتراضياً لحين التفعيل الرسمي.',
        en: 'Rank geographic scope engine (V2.7) is isolated and disabled by default until official activation.',
      },
    };
  }

  const capCountry = norm(params.captainGeo.countryCode || 'JO');
  const cmpCountry = norm(params.campaignGeo.countryCode || capCountry);
  const countryOk = !cmpCountry || capCountry === cmpCountry;
  const capDist = norm(params.captainGeo.homeDistrictId);
  const capGov = norm(params.captainGeo.homeGovernorateId);
  const cmpDist = norm(params.campaignGeo.targetDistrictId);
  const cmpGov = norm(params.campaignGeo.targetGovernorateId);
  const adjDists = normSet(params.captainGeo.adjacentDistrictIds);
  const adjGovs = normSet(params.captainGeo.adjacentGovernorateIds);

  let matches = false;
  if (countryOk) {
    if (spec.geographicScope === 'NATIONWIDE') {
      matches = true;
    } else if (params.campaignGeo.isNationwide) {
      matches = true;
    } else if (spec.geographicScope === 'HOME_DISTRICT') {
      matches = Boolean(capDist && cmpDist && capDist === cmpDist);
    } else if (spec.geographicScope === 'HOME_DISTRICT_AND_ADJACENT_DISTRICTS') {
      matches = Boolean(cmpDist && ((capDist && capDist === cmpDist) || adjDists.has(cmpDist)));
    } else if (spec.geographicScope === 'HOME_GOVERNORATE_AND_ADJACENT_DISTRICTS') {
      matches = Boolean((capGov && cmpGov && capGov === cmpGov) || (cmpDist && adjDists.has(cmpDist)));
    } else if (spec.geographicScope === 'HOME_GOVERNORATE_AND_ADJACENT_GOVERNORATES') {
      matches = Boolean(cmpGov && ((capGov && capGov === cmpGov) || adjGovs.has(cmpGov)));
    }
  }

  return {
    ...base,
    status: matches ? 'GEO_SCOPE_MATCHED' : 'GEO_SCOPE_OUT_OF_RANGE',
    matches,
    explanation: matches
      ? {
          ar: 'الحملة ضمن النطاق الجغرافي المعتمد لرتبة الكابتن وفق استحقاقها التشغيلي.',
          en: 'Campaign falls within the approved operational geographic scope for the captain rank.',
        }
      : {
          ar: 'الحملة خارج النطاق الجغرافي المعتمد لرتبة الكابتن الحالية.',
          en: 'Campaign falls outside the approved geographic scope for the current captain rank.',
        },
  };
}

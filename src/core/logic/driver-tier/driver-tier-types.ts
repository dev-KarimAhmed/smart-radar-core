export type CaptainRankTier = 'DIAMOND' | 'PLATINUM' | 'GOLD' | 'SILVER' | 'BRONZE';

export interface DriverTierUpwardMetrics {
  uniqueRiderFavoritesCount: number; // 40% weight - unique passenger count
  fieldActivityAndBroadcastScore: number; // 35% weight - normalized 0..1 (trips, hours, ad proof)
  positivePassengerRatingScore: number; // 25% weight - normalized 0..1 (1-5 stars & ad compliance)
}

export interface DriverTierDownwardMetrics {
  documentedNegativeRatingScore: number; // 60% weight - normalized 0..1 (ad non-compliance, documented complaint)
  inactivityScore: number; // 30% weight - normalized 0..1 (absence, lack of availability)
  favoriteRemovalScore: number; // 10% weight - normalized 0..1 (slight impact)
}

export interface DriverTierEvaluationInput {
  captainId: string;
  currentRank: CaptainRankTier;
  evaluatedTripsCount: number; // Total completed trips evaluated
  ratingsCount: number; // Total passenger ratings received
  upward: DriverTierUpwardMetrics;
  downward: DriverTierDownwardMetrics;
  activeShield?: DriverTierSafetyShieldRecord | null;
  currentTimeMs?: number;
}

export interface DriverTierSafetyShieldRecord {
  shieldActive: boolean;
  shieldActivatedAtMs: number;
  shieldExpiresAtMs: number;
  threatenedRank: CaptainRankTier;
  targetDemotionRank: CaptainRankTier;
  reasonCode: string;
  humanReviewRequired: boolean;
  objectionPeriodActive: boolean;
}

export type RankGeographicScope =
  | 'basic'
  | 'district_and_adjacent'
  | 'governorate_and_adjacent'
  | 'nationwide';

export type RankGroupParticipationMode =
  | 'shared_groups_and_audiences'
  | 'centrally_organized_groups';

export type RankSlideDurationMode = 'UNIFIED';

export interface RankTierCapability {
  rank: CaptainRankTier;
  rankWeight: number;
  nameAr: string;
  nameEn: string;
  /** Pillar 1: Self-publishing seats cap (strictly separated from advertiser-campaign participation share). */
  selfPublishSeatsCap: number;
  /** Pillar 1: Advertiser-campaign participation capacity bounds (Admin Config-governed). */
  adCapacityMin: number;
  adCapacityMax: number;
  isFlexibleCapacity?: boolean;
  /** Pillar 2: Geographic scope, radar perimeter, dispatch priority, and UNIFIED slide display time. */
  dispatchPrioritySeconds: number;
  radarRangeKm: number;
  geographicScope: RankGeographicScope;
  slideDurationMode: RankSlideDurationMode;
  /** Pillar 3: Group advertising participation governance (no random ad stuffing outside central curation). */
  groupParticipationMode: RankGroupParticipationMode;
  cabinScreensEnabled?: boolean;
  /** Hard governance boundary: rank never auto-creates financial entitlements. */
  createsAutomaticFinancialEntitlement: false;
}

export interface TierGovernanceConfig {
  minEvaluationRatingsThreshold: number;
  minEvaluatedTripsThreshold: number;
  safetyShieldDurationDays: number;
  upwardWeights: {
    favorites: number;
    activity: number;
    rating: number;
  };
  downwardWeights: {
    negativeRating: number;
    inactivity: number;
    favoriteRemoval: number;
  };
  upwardTargetFavorites: Record<CaptainRankTier, number>;
  upwardScoreThresholds: Record<Exclude<CaptainRankTier, 'BRONZE'>, number>;
  downwardBreachScore: number;
  promotionMaxDownwardScore: number;
}

export type TierGovernanceDecision = 'MAINTAIN' | 'PROMOTE' | 'SHIELD_PROTECTED' | 'DEMOTE' | 'INSUFFICIENT_DATA';

export interface DriverTierEvaluationResult {
  captainId: string;
  currentRank: CaptainRankTier;
  evaluatedRank: CaptainRankTier;
  decision: TierGovernanceDecision;
  isDataSufficient: boolean;
  upwardScore: number; // 0..100 composite
  downwardScore: number; // 0..100 composite
  safetyShield: DriverTierSafetyShieldRecord | null;
  capabilities: RankTierCapability;
  explanation: {
    ar: string;
    en: string;
  };
}

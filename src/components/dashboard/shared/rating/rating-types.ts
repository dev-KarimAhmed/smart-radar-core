export const RATING_MEMORY_WINDOW_HOURS = 72;
export const RATING_MEMORY_WINDOW_MS = RATING_MEMORY_WINDOW_HOURS * 60 * 60 * 1000;
export const ELIGIBLE_RATING_TRIP_STATUSES: ReadonlySet<string> = new Set([
  'STARTED',
  'TRIP_ACTIVE',
  'IN_PROGRESS',
  'COMPLETED',
  'FINISHED',
  'DONE',
]);

export function isRatingWindowExpired(completedAt: unknown, now = Date.now()): boolean {
  if (!completedAt) return false;
  const parsedMs = typeof completedAt === 'number' ? completedAt : new Date(String(completedAt)).getTime();
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) return false;
  return now - parsedMs > RATING_MEMORY_WINDOW_MS;
}

export type CriterionVerdict = 'up' | 'down' | null;
export type AdComplianceVerdict = 'compliant' | 'non_compliant' | null;

export interface RatingModalProps {
  isOpen: boolean;
  onClose: () => void;
  tripId: string;
  captainId: string;
  reviewerId: string;
  supabase: any;
  onSuccess: () => void;
  captainName?: string;
  captainPhone?: string;
  captainRank?: 'DIAMOND' | 'PLATINUM' | 'GOLD' | 'SILVER' | 'BRONZE';
  vehicleInfo?: string;
  finalPrice?: number;
  completedAt?: string | number | null;
}

export type VehicleCriterionKey = 'interior' | 'exterior' | 'comfort';

export interface VehicleRatings {
  interior: CriterionVerdict;
  exterior: CriterionVerdict;
  comfort: CriterionVerdict;
}

export interface CaptainRatings {
  adCompliance: AdComplianceVerdict;
}

export const initialVehicleRatings: VehicleRatings = {
  interior: null,
  exterior: null,
  comfort: null,
};

export const initialCaptainRatings: CaptainRatings = {
  adCompliance: null,
};

function toNormalizedThumbScore(verdict: CriterionVerdict | number): number | null {
  if (verdict === 'up') return 1;
  if (verdict === 'down') return 0;
  if (typeof verdict === 'number' && Number.isFinite(verdict) && verdict > 0) {
    return verdict >= 3 ? 1 : 0;
  }
  return null;
}

/**
 * Normalizes binary thumbs reality-match scores to 0..1 scale (zero behavioral/moral fields)
 * for silent backend 3-way split (Captain / Vehicle / Ad Credibility).
 */
export function buildDetailedStarsPayload(params: {
  captain: CaptainRatings;
  vehicle: VehicleRatings;
  isFavorite: boolean;
}) {
  const { captain, vehicle, isFavorite } = params;

  const captainObj: Record<string, number> = {};
  if (captain.adCompliance !== null) {
    captainObj.ad_compliance = captain.adCompliance === 'compliant' ? 1 : 0;
  }

  const vehicleObj: Record<string, number> = {};
  const interiorScore = toNormalizedThumbScore(vehicle.interior);
  const exteriorScore = toNormalizedThumbScore(vehicle.exterior);
  const comfortScore = toNormalizedThumbScore(vehicle.comfort);
  if (interiorScore !== null) vehicleObj.interior = interiorScore;
  if (exteriorScore !== null) vehicleObj.exterior = exteriorScore;
  if (comfortScore !== null) vehicleObj.comfort = comfortScore;

  return {
    captain: captainObj,
    vehicle: vehicleObj,
    raw_scores: {
      ad_compliance: captain.adCompliance,
      interior_verdict: vehicle.interior,
      exterior_verdict: vehicle.exterior,
      comfort_verdict: vehicle.comfort,
      is_favorite: isFavorite,
    },
  };
}

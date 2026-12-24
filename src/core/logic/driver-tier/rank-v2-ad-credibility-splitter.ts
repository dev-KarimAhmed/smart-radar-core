import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  type RankV2BilingualMessage,
  type RankV2EvaluationOptions,
} from './rank-v2-types';
import type { RankV2AtomicCredibilityEvent, RankV2BinaryVerdict } from './rank-v2-credibility-privacy';

export const RANK_V28_ENGINE_VERSION = 'V2.8-AD-CREDIBILITY-3WAY-SPLIT' as const;

export const RANK_V28_UNIFIED_RATING_TITLE: RankV2BilingualMessage = Object.freeze({
  ar: 'تقييم إعلان الكابتن',
  en: 'Captain Ad Rating',
});

export const RANK_V28_ADVERTISER_IDENTITY = Object.freeze({
  role: 'INDEPENDENT_ADVERTISER' as const,
  platformType: 'DIGITAL_AD_NETWORK' as const,
  platformIsEmployer: false as const,
  zeroBehavioralEvaluation: true as const,
  forbiddenEmploymentKeys: Object.freeze(['employment_type'] as const),
});

export const RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS: readonly string[] = Object.freeze([
  'behavior', 'behaviour', 'behavior_rating', 'politeness',
  'communication', 'communication_stars', 'morality', 'free_text_comment',
]);

export type RankV28SplitStatus =
  | 'ENGINE_DISABLED'
  | 'ACCEPTED_3WAY_SPLIT'
  | 'REJECTED_BEHAVIORAL_FIELD'
  | 'REJECTED_UNAUTHORIZED_RIDER'
  | 'REJECTED_CAPTAIN_MISMATCH'
  | 'REJECTED_TRIP_NOT_COMPLETED'
  | 'REJECTED_MISSING_VEHICLE_ENTITY'
  | 'REJECTED_MISSING_AD_ENTITY'
  | 'REJECTED_DUPLICATE_SUBMISSION';

export interface RankV28UnifiedAdRatingInput {
  tripId: string;
  authenticatedRiderId: string;
  captainAtomicId: string;
  vehicleAtomicId: string;
  adListingAtomicId: string;
  serviceRealityVerdict: RankV2BinaryVerdict;
  vehicleRealityVerdict: RankV2BinaryVerdict;
  overallAdCredibilityVerdict?: RankV2BinaryVerdict;
  rawPayloadKeys?: readonly string[];
}

export type RankV28TripStatus = 'PENDING' | 'ACTIVE' | 'STARTED' | 'TRIP_ACTIVE' | 'IN_PROGRESS' | 'COMPLETED' | 'FINISHED' | 'DONE' | 'CANCELLED';

const ELIGIBLE_V28_TRIP_STATUSES: ReadonlySet<RankV28TripStatus> = new Set([
  'ACTIVE', 'STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE',
]);

export interface RankV28TripOwnershipContext {
  tripId: string;
  tripRiderId: string;
  tripAcceptedCaptainId: string;
  tripStatus: RankV28TripStatus;
  tripCompletedAtMs: number;
}

export interface RankV28CaptainStreamRecord {
  entityTarget: 'CAPTAIN';
  atomicId: string;
  verdict: RankV2BinaryVerdict;
  portableWithCaptain: true;
  survives72hTripPurge: true;
  affectsCaptainRank: true;
}

export interface RankV28VehicleStreamRecord {
  entityTarget: 'VEHICLE';
  atomicId: string;
  verdict: RankV2BinaryVerdict;
  portableWithVehicle: true;
  survives72hTripPurge: true;
  affectsCaptainRank: false;
}

export interface RankV28AdCredibilityStreamRecord {
  entityTarget: 'AD_CREDIBILITY';
  atomicId: string;
  verdict: RankV2BinaryVerdict;
  survives72hTripPurge: true;
  feedsRankCredibilityAxis20: true;
}

export interface RankV28RiderDisplayAdMatchIndex {
  displayOnlyForRider: true;
  affectsCaptainRank: false;
  captainWeightPercent: 50;
  vehicleWeightPercent: 50;
  matchPercent: number | null;
}

export interface RankV28SplitResult {
  engineVersion: typeof RANK_V28_ENGINE_VERSION;
  featureEnabled: boolean;
  status: RankV28SplitStatus;
  publicTitle: RankV2BilingualMessage;
  publicSplitHidden: true;
  singleRiderActionOnly: true;
  zeroBehavioralEvaluation: true;
  vehicleExcludedFromCaptainRank: true;
  idempotencyKey: string | null;
  rejectedKeys: string[];
  streams: {
    captainStream: RankV28CaptainStreamRecord;
    vehicleStream: RankV28VehicleStreamRecord;
    adCredibilityStream: RankV28AdCredibilityStreamRecord;
  } | null;
  riderDisplayAdMatchIndex: RankV28RiderDisplayAdMatchIndex | null;
  atomicCredibilityEvent: RankV2AtomicCredibilityEvent | null;
  explanation: RankV2BilingualMessage;
}

const REJECT_MESSAGES: Record<Exclude<RankV28SplitStatus, 'ACCEPTED_3WAY_SPLIT'>, RankV2BilingualMessage> = Object.freeze({
  ENGINE_DISABLED: {
    ar: 'محرك الفصل الخلفي الثلاثي لتقييم إعلان الكابتن (V2.8) معطّل افتراضياً لحين أمر التفعيل الرسمي.',
    en: 'Silent 3-way Captain Ad Rating splitter engine (V2.8) is disabled by default pending official activation.',
  },
  REJECTED_BEHAVIORAL_FIELD: {
    ar: 'تم رفض الحمولة لاحتوائها على حقول تقييم سلوكي أو أخلاقي محظورة؛ التقييم مقصور على مطابقة الإعلان للواقع.',
    en: 'Payload rejected due to forbidden behavioral/moral fields; rating is strictly limited to ad reality match.',
  },
  REJECTED_UNAUTHORIZED_RIDER: {
    ar: 'تعذّر قبول التقييم: لا يملك هذا الراكب صلاحية تقييم هذه الرحلة.',
    en: 'Rating rejected: authenticated rider does not own this trip.',
  },
  REJECTED_CAPTAIN_MISMATCH: {
    ar: 'تعذّر قبول التقييم: معرف الكابتن لا يطابق المنفذ الفعلي للرحلة.',
    en: 'Rating rejected: captain ID does not match the accepted captain for this trip.',
  },
  REJECTED_TRIP_NOT_COMPLETED: {
    ar: 'لا يُقبل تقييم إعلان الكابتن إلا بعد اكتمال الرحلة فعلياً.',
    en: 'Captain Ad Rating is only accepted after trip completion.',
  },
  REJECTED_MISSING_VEHICLE_ENTITY: {
    ar: 'معرف المركبة المستقل مطلوب لفصل بصمة المركبة عن بصمة الكابتن.',
    en: 'Independent vehicle entity ID is required to isolate vehicle history from captain history.',
  },
  REJECTED_MISSING_AD_ENTITY: {
    ar: 'معرف الإعلان مطلوب لتسجيل مسار مصداقية الإعلان ومطابقة الواقع.',
    en: 'Ad listing ID is required to record the ad credibility & reality-match stream.',
  },
  REJECTED_DUPLICATE_SUBMISSION: {
    ar: 'تم استلام تقييم إعلان الكابتن لهذه الرحلة مسبقاً ولا يُسمح بالتكرار.',
    en: 'Captain Ad Rating for this trip was already submitted; duplicate submission blocked.',
  },
});

function rejectSplit(
  status: Exclude<RankV28SplitStatus, 'ACCEPTED_3WAY_SPLIT'>,
  featureEnabled: boolean,
  rejectedKeys: string[] = [],
  idempotencyKey: string | null = null,
): RankV28SplitResult {
  return {
    engineVersion: RANK_V28_ENGINE_VERSION, featureEnabled, status,
    publicTitle: RANK_V28_UNIFIED_RATING_TITLE, publicSplitHidden: true,
    singleRiderActionOnly: true, zeroBehavioralEvaluation: true,
    vehicleExcludedFromCaptainRank: true, idempotencyKey, rejectedKeys,
    streams: null, riderDisplayAdMatchIndex: null, atomicCredibilityEvent: null, explanation: REJECT_MESSAGES[status],
  };
}

/** Hard Vehicle Firewall: rank-feeding ad credibility derives ONLY from captain serviceVerdict (0% vehicle). */
function deriveOverallAdVerdict(serviceVerdict: RankV2BinaryVerdict, explicit?: RankV2BinaryVerdict): RankV2BinaryVerdict {
  return explicit !== undefined ? explicit : serviceVerdict;
}

/** Display-only 50%/50% Ad Match Index for rider view (strictly 0% impact on captain rank). */
export function computeRiderDisplayAdMatchIndexV28(
  serviceVerdict: RankV2BinaryVerdict,
  vehicleVerdict: RankV2BinaryVerdict,
): RankV28RiderDisplayAdMatchIndex {
  const s = serviceVerdict === 'positive' ? 1 : serviceVerdict === 'negative' ? 0 : null;
  const v = vehicleVerdict === 'positive' ? 1 : vehicleVerdict === 'negative' ? 0 : null;
  const matchPercent = s !== null && v !== null ? s * 50 + v * 50 : s !== null ? s * 100 : v !== null ? v * 100 : null;
  return { displayOnlyForRider: true, affectsCaptainRank: false, captainWeightPercent: 50, vehicleWeightPercent: 50, matchPercent };
}

/** Pure server-authoritative validator & silent 3-way splitter (F-01..F-06, F-08, F-09). */
export function validateAndSplitCaptainAdRatingV28(
  input: RankV28UnifiedAdRatingInput,
  context: RankV28TripOwnershipContext,
  existingIdempotencyKeys: readonly string[] = [],
  options?: RankV2EvaluationOptions,
): RankV28SplitResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  if (!featureEnabled) return rejectSplit('ENGINE_DISABLED', false);

  const forbiddenSet = new Set(RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS);
  const rejectedKeys = (input.rawPayloadKeys ?? [])
    .map((k) => k.trim().toLowerCase())
    .filter((k) => forbiddenSet.has(k));
  if (rejectedKeys.length > 0) return rejectSplit('REJECTED_BEHAVIORAL_FIELD', true, rejectedKeys);

  const cleanTripId = input.tripId.trim();
  const cleanRiderId = input.authenticatedRiderId.trim();
  if (!cleanTripId || !cleanRiderId || cleanTripId !== context.tripId.trim() || cleanRiderId !== context.tripRiderId.trim()) {
    return rejectSplit('REJECTED_UNAUTHORIZED_RIDER', true);
  }
  const cleanCaptainId = input.captainAtomicId.trim();
  if (!cleanCaptainId || cleanCaptainId !== context.tripAcceptedCaptainId.trim()) {
    return rejectSplit('REJECTED_CAPTAIN_MISMATCH', true);
  }
  if (!ELIGIBLE_V28_TRIP_STATUSES.has(context.tripStatus)) return rejectSplit('REJECTED_TRIP_NOT_COMPLETED', true);

  const cleanVehicleId = input.vehicleAtomicId.trim();
  if (!cleanVehicleId) return rejectSplit('REJECTED_MISSING_VEHICLE_ENTITY', true);

  const cleanAdId = input.adListingAtomicId.trim();
  if (!cleanAdId) return rejectSplit('REJECTED_MISSING_AD_ENTITY', true);

  const idempotencyKey = `${cleanTripId}::${cleanRiderId}`;
  if (existingIdempotencyKeys.includes(idempotencyKey)) {
    return rejectSplit('REJECTED_DUPLICATE_SUBMISSION', true, [], idempotencyKey);
  }

  const adVerdict = deriveOverallAdVerdict(input.serviceRealityVerdict, input.overallAdCredibilityVerdict);
  const riderDisplayAdMatchIndex = computeRiderDisplayAdMatchIndexV28(input.serviceRealityVerdict, input.vehicleRealityVerdict);
  return {
    engineVersion: RANK_V28_ENGINE_VERSION, featureEnabled: true, status: 'ACCEPTED_3WAY_SPLIT',
    publicTitle: RANK_V28_UNIFIED_RATING_TITLE, publicSplitHidden: true, singleRiderActionOnly: true,
    zeroBehavioralEvaluation: true, vehicleExcludedFromCaptainRank: true, idempotencyKey, rejectedKeys: [],
    streams: {
      captainStream: { entityTarget: 'CAPTAIN', atomicId: cleanCaptainId, verdict: input.serviceRealityVerdict, portableWithCaptain: true, survives72hTripPurge: true, affectsCaptainRank: true },
      vehicleStream: { entityTarget: 'VEHICLE', atomicId: cleanVehicleId, verdict: input.vehicleRealityVerdict, portableWithVehicle: true, survives72hTripPurge: true, affectsCaptainRank: false },
      adCredibilityStream: { entityTarget: 'AD_CREDIBILITY', atomicId: cleanAdId, verdict: adVerdict, survives72hTripPurge: true, feedsRankCredibilityAxis20: true },
    },
    riderDisplayAdMatchIndex,
    atomicCredibilityEvent: {
      tripId: cleanTripId, captainAtomicId: cleanCaptainId, vehicleAtomicId: cleanVehicleId,
      adListingAtomicId: cleanAdId, captainVerdict: input.serviceRealityVerdict,
      vehicleVerdict: input.vehicleRealityVerdict, adCredibilityVerdict: adVerdict,
      tripCompletedAtMs: context.tripCompletedAtMs, tripDataPurged: false,
    },
    explanation: {
      ar: 'تم قبول «تقييم إعلان الكابتن» وفصله صامتاً في الخلفية إلى 3 مسارات دائمة (الكابتن، المركبة، مصداقية الإعلان) دون كشف الفصل للراكب.',
      en: 'Captain Ad Rating accepted and silently split in the backend into 3 permanent streams (Captain, Vehicle, Ad Credibility) hidden from the rider.',
    },
  };
}

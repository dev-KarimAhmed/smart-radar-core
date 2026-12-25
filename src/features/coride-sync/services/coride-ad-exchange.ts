/**
 * Co-Ride Sync — Digital Advertising Network & Captain Price-Exchange Engine (OP-CORIDE-0027).
 * Operationalizes Binkom's Sovereign Doctrine: captain availability & pricing-venue ads,
 * PII-free price-exchange browsing, autonomous bilateral consent, and penalty-free withdrawal.
 * 100% browser-safe (zero node:*, zero Buffer, zero LLM).
 */

import { createBrowserSafeUuid } from '../browser-safe-utils';
import { CORIDE_MAX_SEATS_SANITY_CAP, type CaptainPricingSnapshot, type LatLngPoint } from '../types';
import { computeCorideH3Cell, isValidGeoCoordinate } from './h3-spatial';
import { applyOptionalShareDiscount, calculateBaseTripFare } from './phase4-pricing-and-boarding';
import { haversineMeters } from './route-geometry';
import { buildCorideDoctrineEnvelope, type CorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { validateAndFreezeCaptainPricingSnapshot } from './strict-payload-guard';

export type CaptainAdVisibility = 'PUBLISHED_AVAILABLE' | 'PAUSED_BY_CAPTAIN' | 'WITHDRAWN_BY_CAPTAIN';

export interface CaptainAvailabilityAd {
  readonly adId: string;
  readonly captainId: string;
  readonly visibility: CaptainAdVisibility;
  readonly origin: Readonly<LatLngPoint>;
  readonly destination: Readonly<LatLngPoint>;
  readonly originH3: string;
  readonly destinationH3: string;
  readonly declaredAvailableSeats: number;
  readonly pricingVenue: Readonly<CaptainPricingSnapshot>;
  readonly publishedAt: string;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface RiderAdRequest {
  readonly requestId: string;
  readonly riderId: string;
  readonly riderAtomicId?: string;
  readonly riderAtomicSeq?: number;
  readonly origin: Readonly<LatLngPoint>;
  readonly destination: Readonly<LatLngPoint>;
  readonly originH3: string;
  readonly destinationH3: string;
  readonly requestedSeats: number;
  readonly estimatedDistanceMeters: number;
  readonly estimatedDurationSeconds: number;
  readonly executionStartAt?: string;
  readonly createdAt: string;
  readonly createsConfirmedBooking: false;
  readonly forcesUserCommitment: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface CaptainPriceExchangeOfferView {
  readonly adId: string;
  readonly pricingVenueDisplay: Readonly<{
    perKmRate: number;
    perMinuteRate: number;
    minimumFare: number;
    optionalShareDiscountPercent: number | null;
    shortTripMaxMeters: number | null;
    frozenAt: string;
  }>;
  readonly declaredAvailableSeats: number;
  readonly estimatedBaseFare: number;
  readonly estimatedFareIfShared: number;
  readonly pickupDistanceMeters: number;
  readonly piiStripped: true;
  readonly createsConfirmedBooking: false;
  readonly imposesFinancialObligation: false;
  readonly platformCommissionPercent: 0;
}

export interface CaptainPriceExchangeResult {
  readonly requestId: string;
  readonly offers: readonly CaptainPriceExchangeOfferView[];
  readonly totalPublishedAdsEvaluated: number;
  readonly excludedByMutualUserBlocks: number;
  readonly excludedByCaptainDeclaredFilter: number;
  readonly platformSuppressedCount: 0;
  readonly llmUsed: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface AutonomousMutualConsentRecord {
  readonly consentExchangeId: string;
  readonly adId: string;
  readonly requestId: string;
  readonly captainId: string;
  readonly riderId: string;
  readonly riderAtomicId?: string;
  readonly riderAtomicSeq?: number;
  readonly riderInitiatedSelection: true;
  readonly captainAutonomousAcceptance: true;
  readonly referencedPricingVenue: Readonly<CaptainPricingSnapshot>;
  readonly recordedAt: string;
  readonly platformEnforcedContract: false;
  readonly forcesUserCommitment: false;
  readonly intervenesInDisputes: false;
  readonly platformCommissionPercent: 0;
  readonly withdrawalPenaltyAmount: 0;
  readonly status: 'MUTUALLY_CONSENTED_NON_BINDING' | 'WITHDRAWN_WITHOUT_PENALTY';
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface PenaltyFreeWithdrawalReceipt {
  readonly targetType: 'CAPTAIN_AD' | 'RIDER_REQUEST' | 'MUTUAL_CONSENT';
  readonly targetId: string;
  readonly withdrawnByUserId: string;
  readonly withdrawnAt: string;
  readonly penaltyAmount: 0;
  readonly accountSuppressedOrShadowbanned: false;
  readonly operationalRestrictionApplied: false;
  readonly disputeOpenedByPlatform: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

/** Publishes a captain's availability & pricing-venue ad freely without platform price imposition or commission. */
export function publishCaptainAvailabilityAd(params: {
  adId?: string;
  captainId: string;
  origin: LatLngPoint;
  destination: LatLngPoint;
  declaredAvailableSeats: number;
  pricingVenue: CaptainPricingSnapshot;
  visibility?: CaptainAdVisibility;
  publishedAt?: string;
}): CaptainAvailabilityAd {
  const captainId = params.captainId.trim();
  if (!captainId) throw new RangeError('captainId is required');
  if (!isValidGeoCoordinate(params.origin.lat, params.origin.lng) || !isValidGeoCoordinate(params.destination.lat, params.destination.lng)) {
    throw new RangeError('Valid origin and destination coordinates are required');
  }
  if (!Number.isInteger(params.declaredAvailableSeats) || params.declaredAvailableSeats < 1 || params.declaredAvailableSeats > CORIDE_MAX_SEATS_SANITY_CAP) {
    throw new RangeError(`declaredAvailableSeats must be an integer within [1..${CORIDE_MAX_SEATS_SANITY_CAP}]`);
  }
  const frozenPricing = validateAndFreezeCaptainPricingSnapshot(params.pricingVenue, captainId);
  const publishedAt = params.publishedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(publishedAt))) throw new RangeError('publishedAt must be a valid ISO timestamp');

  return Object.freeze({
    adId: params.adId?.trim() || createBrowserSafeUuid(),
    captainId,
    visibility: params.visibility ?? 'PUBLISHED_AVAILABLE',
    origin: Object.freeze({ lat: params.origin.lat, lng: params.origin.lng }),
    destination: Object.freeze({ lat: params.destination.lat, lng: params.destination.lng }),
    originH3: computeCorideH3Cell(params.origin.lat, params.origin.lng),
    destinationH3: computeCorideH3Cell(params.destination.lat, params.destination.lng),
    declaredAvailableSeats: params.declaredAvailableSeats,
    pricingVenue: frozenPricing,
    publishedAt,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Creates a non-binding rider ad request so the rider can browse published captain price-exchange offers. */
export function createRiderAdRequest(params: {
  requestId?: string;
  riderId: string;
  riderAtomicId?: string;
  riderAtomicSeq?: number;
  origin: LatLngPoint;
  destination: LatLngPoint;
  requestedSeats: number;
  estimatedDistanceMeters?: number;
  estimatedDurationSeconds?: number;
  executionStartAt?: string;
  createdAt?: string;
}): RiderAdRequest {
  const riderId = params.riderId.trim();
  if (!riderId) throw new RangeError('riderId is required');
  if (params.riderAtomicId !== undefined && !params.riderAtomicId.trim()) throw new RangeError('riderAtomicId must be non-empty');
  if (params.riderAtomicSeq !== undefined && (!Number.isInteger(params.riderAtomicSeq) || params.riderAtomicSeq < 1)) {
    throw new RangeError('riderAtomicSeq must be a positive integer >= 1');
  }
  if (!isValidGeoCoordinate(params.origin.lat, params.origin.lng) || !isValidGeoCoordinate(params.destination.lat, params.destination.lng)) {
    throw new RangeError('Valid origin and destination coordinates are required');
  }
  if (!Number.isInteger(params.requestedSeats) || params.requestedSeats < 1 || params.requestedSeats > CORIDE_MAX_SEATS_SANITY_CAP) {
    throw new RangeError(`requestedSeats must be an integer within [1..${CORIDE_MAX_SEATS_SANITY_CAP}]`);
  }
  const straightMeters = Math.max(1, Math.round(haversineMeters(params.origin, params.destination)));
  const distanceMeters =
    typeof params.estimatedDistanceMeters === 'number' && Number.isFinite(params.estimatedDistanceMeters) && params.estimatedDistanceMeters > 0
      ? Math.round(params.estimatedDistanceMeters)
      : straightMeters;
  const durationSeconds =
    typeof params.estimatedDurationSeconds === 'number' && Number.isFinite(params.estimatedDurationSeconds) && params.estimatedDurationSeconds > 0
      ? Math.round(params.estimatedDurationSeconds)
      : Math.max(60, Math.round(distanceMeters / 8.33));
  const createdAt = params.createdAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(createdAt))) throw new RangeError('createdAt must be a valid ISO timestamp');
  if (params.executionStartAt !== undefined && !Number.isFinite(Date.parse(params.executionStartAt))) {
    throw new RangeError('executionStartAt must be a valid ISO timestamp');
  }

  return Object.freeze({
    requestId: params.requestId?.trim() || createBrowserSafeUuid(),
    riderId,
    ...(params.riderAtomicId !== undefined ? { riderAtomicId: params.riderAtomicId.trim() } : {}),
    ...(params.riderAtomicSeq !== undefined ? { riderAtomicSeq: params.riderAtomicSeq } : {}),
    origin: Object.freeze({ lat: params.origin.lat, lng: params.origin.lng }),
    destination: Object.freeze({ lat: params.destination.lat, lng: params.destination.lng }),
    originH3: computeCorideH3Cell(params.origin.lat, params.origin.lng),
    destinationH3: computeCorideH3Cell(params.destination.lat, params.destination.lng),
    requestedSeats: params.requestedSeats,
    estimatedDistanceMeters: distanceMeters,
    estimatedDurationSeconds: durationSeconds,
    ...(params.executionStartAt !== undefined ? { executionStartAt: params.executionStartAt } : {}),
    createdAt,
    createsConfirmedBooking: false as const,
    forcesUserCommitment: false as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Lists PII-free captain price-exchange offers deterministically (zero LLM, zero platform suppression). */
export function listCaptainPriceExchangeOffers(params: {
  request: RiderAdRequest;
  publishedAds: readonly CaptainAvailabilityAd[];
  isMutualBlockedPair?: (userA: string, userB: string) => boolean;
  maxOffers?: number;
}): CaptainPriceExchangeResult {
  const { request, publishedAds } = params;
  const isBlocked = params.isMutualBlockedPair ?? (() => false);
  const maxOffers = typeof params.maxOffers === 'number' && Number.isInteger(params.maxOffers) && params.maxOffers > 0 ? params.maxOffers : 9;

  let excludedByMutualUserBlocks = 0;
  let excludedByCaptainDeclaredFilter = 0;
  const views: CaptainPriceExchangeOfferView[] = [];

  for (const ad of publishedAds) {
    if (ad.visibility !== 'PUBLISHED_AVAILABLE' || ad.captainId === request.riderId) continue;
    if (isBlocked(ad.captainId, request.riderId)) { excludedByMutualUserBlocks += 1; continue; }
    if (ad.declaredAvailableSeats < request.requestedSeats) { excludedByCaptainDeclaredFilter += 1; continue; }
    const shortLimit = ad.pricingVenue.shortTripMaxMeters;
    if (typeof shortLimit === 'number' && Number.isFinite(shortLimit) && shortLimit > 0 && request.estimatedDistanceMeters <= shortLimit) {
      excludedByCaptainDeclaredFilter += 1;
      continue;
    }
    const estimatedBaseFare = calculateBaseTripFare({
      distanceMeters: request.estimatedDistanceMeters,
      durationSeconds: request.estimatedDurationSeconds,
      rule: ad.pricingVenue, minorUnitsPerMajor: ad.pricingVenue.minorUnitsPerMajor,
    });
    const estimatedFareIfShared = applyOptionalShareDiscount({
      baseFare: estimatedBaseFare,
      optionalDiscountPercent: ad.pricingVenue.optionalShareDiscountPercent,
      activeDistinctRequestsCount: 2, minorUnitsPerMajor: ad.pricingVenue.minorUnitsPerMajor,
    });
    views.push(Object.freeze({
      adId: ad.adId,
      pricingVenueDisplay: Object.freeze({
        perKmRate: ad.pricingVenue.perKmRate,
        perMinuteRate: ad.pricingVenue.perMinuteRate,
        minimumFare: ad.pricingVenue.minimumFare,
        optionalShareDiscountPercent: ad.pricingVenue.optionalShareDiscountPercent,
        shortTripMaxMeters: ad.pricingVenue.shortTripMaxMeters,
        frozenAt: ad.pricingVenue.frozenAt,
      }),
      declaredAvailableSeats: ad.declaredAvailableSeats,
      estimatedBaseFare,
      estimatedFareIfShared,
      pickupDistanceMeters: Math.round(haversineMeters(ad.origin, request.origin)),
      piiStripped: true as const,
      createsConfirmedBooking: false as const,
      imposesFinancialObligation: false as const,
      platformCommissionPercent: 0 as const,
    }));
  }

  views.sort((a, b) =>
    a.estimatedBaseFare !== b.estimatedBaseFare
      ? a.estimatedBaseFare - b.estimatedBaseFare
      : a.pickupDistanceMeters !== b.pickupDistanceMeters
        ? a.pickupDistanceMeters - b.pickupDistanceMeters
        : a.adId.localeCompare(b.adId),
  );

  return Object.freeze({
    requestId: request.requestId,
    offers: Object.freeze(views.slice(0, maxOffers)),
    totalPublishedAdsEvaluated: publishedAds.length,
    excludedByMutualUserBlocks,
    excludedByCaptainDeclaredFilter,
    platformSuppressedCount: 0 as const,
    llmUsed: false as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Records autonomous bilateral consent within Binkom's electronic system (non-binding, 0% commission, 0 dispute intervention). */
export function recordAutonomousMutualConsent(params: {
  ad: CaptainAvailabilityAd;
  request: RiderAdRequest;
  riderSelectedOffer: boolean;
  captainAcceptedRequest: boolean;
  isMutualBlockedPair?: (userA: string, userB: string) => boolean;
  recordedAt?: string;
}): AutonomousMutualConsentRecord {
  if (!params.riderSelectedOffer || !params.captainAcceptedRequest) throw new Error('BOTH_PARTIES_AUTONOMOUS_CONSENT_REQUIRED');
  if (params.ad.captainId === params.request.riderId) throw new Error('SELF_CONSENT_FORBIDDEN');
  if (params.isMutualBlockedPair?.(params.ad.captainId, params.request.riderId)) throw new Error('MUTUAL_USER_BLOCK_PRESENT');
  const recordedAt = params.recordedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(recordedAt))) throw new RangeError('recordedAt must be a valid ISO timestamp');

  return Object.freeze({
    consentExchangeId: createBrowserSafeUuid(),
    adId: params.ad.adId,
    requestId: params.request.requestId,
    captainId: params.ad.captainId,
    riderId: params.request.riderId,
    ...(params.request.riderAtomicId !== undefined ? { riderAtomicId: params.request.riderAtomicId } : {}),
    ...(params.request.riderAtomicSeq !== undefined ? { riderAtomicSeq: params.request.riderAtomicSeq } : {}),
    riderInitiatedSelection: true as const,
    captainAutonomousAcceptance: true as const,
    referencedPricingVenue: params.ad.pricingVenue,
    recordedAt,
    platformEnforcedContract: false as const,
    forcesUserCommitment: false as const,
    intervenesInDisputes: false as const,
    platformCommissionPercent: 0 as const,
    withdrawalPenaltyAmount: 0 as const,
    status: 'MUTUALLY_CONSENTED_NON_BINDING' as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Allows either party to withdraw an ad, request, or consent at any time with 0 penalty, 0 suppression, and 0 dispute intervention. */
export function withdrawAdOrConsentWithoutPenalty(params: {
  targetType: 'CAPTAIN_AD' | 'RIDER_REQUEST' | 'MUTUAL_CONSENT';
  targetId: string;
  withdrawnByUserId: string;
  withdrawnAt?: string;
}): PenaltyFreeWithdrawalReceipt {
  const targetId = params.targetId.trim();
  const withdrawnByUserId = params.withdrawnByUserId.trim();
  if (!targetId || !withdrawnByUserId) throw new RangeError('targetId and withdrawnByUserId are required');
  const withdrawnAt = params.withdrawnAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(withdrawnAt))) throw new RangeError('withdrawnAt must be a valid ISO timestamp');
  return Object.freeze({
    targetType: params.targetType,
    targetId,
    withdrawnByUserId,
    withdrawnAt,
    penaltyAmount: 0 as const,
    accountSuppressedOrShadowbanned: false as const,
    operationalRestrictionApplied: false as const,
    disputeOpenedByPlatform: false as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

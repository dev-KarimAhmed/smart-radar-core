import {
  CORIDE_MAX_SEATS_SANITY_CAP,
  type ManualShortTripJoinInput,
} from '../types';
import { isValidCorideIdempotencyKey } from './coride-gate';
import { computeCorideH3Cell, isValidCorideH3Cell, isValidGeoCoordinate } from './h3-spatial';
import { evaluateManualShortTripJoin } from './osrm-and-manual-join';
import { validateScheduledPoolEntryWindow } from './phase4-state-and-schedule';
import { haversineMeters } from './route-geometry';
import { containsForbiddenClientPricingKey } from './strict-payload-guard';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_RELEASE_STAGES = new Set(['CANCELLED', 'NO_SHOW']);

export function isStrictUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export interface StrictReleasePayloadResult {
  valid: boolean;
  errorCode?: string;
  reservationId?: string;
  targetStage?: 'CANCELLED' | 'NO_SHOW';
}

/**
 * Validates POST /api/coride-sync/reservations/release payload:
 * - Valid Idempotency-Key
 * - Zero client pricing/discount/commission/prototype keys anywhere in body
 * - Valid reservationId UUID and allowed terminal targetStage
 */
export function validateStrictReleasePayload(input: {
  body: Record<string, unknown>;
  idempotencyKey: unknown;
}): StrictReleasePayloadResult {
  if (typeof input.idempotencyKey !== 'string' || !isValidCorideIdempotencyKey(input.idempotencyKey)) {
    return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  }
  if (containsForbiddenClientPricingKey(input.body)) {
    return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  }

  const reservationId = typeof input.body.reservationId === 'string' ? input.body.reservationId.trim() : '';
  if (!isStrictUuid(reservationId)) {
    return { valid: false, errorCode: 'INVALID_RESERVATION_ID' };
  }

  const rawStage = typeof input.body.targetStage === 'string' ? input.body.targetStage.trim().toUpperCase() : '';
  if (rawStage === 'COMPLETED') {
    return { valid: false, errorCode: 'USE_DROPOFF_FOR_COMPLETION' };
  }
  if (!ALLOWED_RELEASE_STAGES.has(rawStage)) {
    return { valid: false, errorCode: 'INVALID_TARGET_STAGE' };
  }

  return {
    valid: true,
    reservationId,
    targetStage: rawStage as 'CANCELLED' | 'NO_SHOW',
  };
}

export interface StrictManualJoinPayloadResult {
  valid: boolean;
  errorCode?: string;
  failedConditions?: string[];
  normalized?: ManualShortTripJoinInput;
}

/**
 * Validates POST /api/coride-sync/manual-join payload (150m Manual Short-Trip Join):
 * - Valid Idempotency-Key
 * - Zero client pricing/discount/commission/prototype keys anywhere in body
 * - Valid tripId UUID, geo coordinates, exact H3 consistency with coordinates, and all 4 constitutional conditions
 */
export function validateStrictManualJoinPayload(input: {
  body: Record<string, unknown>;
  idempotencyKey: unknown;
}): StrictManualJoinPayloadResult {
  if (typeof input.idempotencyKey !== 'string' || !isValidCorideIdempotencyKey(input.idempotencyKey)) {
    return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  }
  if (containsForbiddenClientPricingKey(input.body)) {
    return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  }

  const b = input.body;
  const tripId = typeof b.tripId === 'string' ? b.tripId.trim() : '';
  if (!isStrictUuid(tripId)) {
    return { valid: false, errorCode: 'INVALID_TRIP_ID' };
  }

  if (
    typeof b.passengerRequestId !== 'string' ||
    typeof b.isMasterTripActive !== 'boolean' ||
    typeof b.hasMasterRouteReference !== 'boolean' ||
    typeof b.passengerLat !== 'number' ||
    typeof b.passengerLng !== 'number' ||
    typeof b.distanceToMasterCorridorMeters !== 'number' ||
    typeof b.directionAlignedWithoutReverse !== 'boolean' ||
    typeof b.passengerConsentRecorded !== 'boolean' ||
    typeof b.captainAcknowledgmentRecorded !== 'boolean' ||
    typeof b.activatedAt !== 'string'
  ) {
    return { valid: false, errorCode: 'INVALID_MANUAL_JOIN_PAYLOAD_TYPES' };
  }

  if (!isValidGeoCoordinate(b.passengerLat, b.passengerLng)) {
    return { valid: false, errorCode: 'INVALID_COORDINATES' };
  }

  const expectedH3 = computeCorideH3Cell(b.passengerLat, b.passengerLng);
  const passengerH3 = typeof b.passengerH3 === 'string' ? b.passengerH3.trim() : '';
  if (!passengerH3 || !isValidCorideH3Cell(passengerH3) || passengerH3 !== expectedH3) {
    return { valid: false, errorCode: 'H3_COORDINATE_MISMATCH' };
  }

  if (b.passengerId !== undefined && !isStrictUuid(b.passengerId)) {
    return { valid: false, errorCode: 'INVALID_PASSENGER_ID' };
  }

  let dropoffLat: number | undefined;
  let dropoffLng: number | undefined;
  if (b.dropoffLat !== undefined || b.dropoffLng !== undefined) {
    if (
      typeof b.dropoffLat !== 'number' ||
      typeof b.dropoffLng !== 'number' ||
      !isValidGeoCoordinate(b.dropoffLat, b.dropoffLng)
    ) {
      return { valid: false, errorCode: 'INVALID_COORDINATES' };
    }
    dropoffLat = b.dropoffLat;
    dropoffLng = b.dropoffLng;
  }

  const normalized: ManualShortTripJoinInput = {
    tripId,
    passengerRequestId: b.passengerRequestId.trim(),
    isMasterTripActive: b.isMasterTripActive,
    hasMasterRouteReference: b.hasMasterRouteReference,
    passengerLat: b.passengerLat,
    passengerLng: b.passengerLng,
    passengerH3,
    ...(dropoffLat !== undefined && dropoffLng !== undefined ? { dropoffLat, dropoffLng } : {}),
    distanceToMasterCorridorMeters: b.distanceToMasterCorridorMeters,
    directionAlignedWithoutReverse: b.directionAlignedWithoutReverse,
    passengerConsentRecorded: b.passengerConsentRecorded,
    captainAcknowledgmentRecorded: b.captainAcknowledgmentRecorded,
    activatedAt: b.activatedAt.trim(),
    idempotencyKey: input.idempotencyKey.trim(),
  };

  const decision = evaluateManualShortTripJoin(normalized);
  if (!decision.allowed) {
    return {
      valid: false,
      errorCode: decision.failedConditions[0] ?? 'MANUAL_SHORT_TRIP_JOIN_REJECTED',
      failedConditions: decision.failedConditions,
    };
  }

  return { valid: true, normalized };
}

/**
 * Extra API-layer security guards for POST /api/coride-sync/manual-join (M7-C & M7-D):
 * - Requires strict UUID passengerId when pairwise block or live DB enforcement is active.
 * - Rejects self-reservation (passengerId === captainId) at the API boundary.
 * - Rejects non-finite or out-of-bounds captainCurrentProgress outside [0..1].
 */
export function validateManualJoinExtraGuards(input: {
  body: Record<string, unknown>;
  captainId: string;
  requirePassengerId: boolean;
}): { ok: true; passengerId: string; captainCurrentProgress: number } | { ok: false; reason: string } {
  const rawPassengerId = typeof input.body.passengerId === 'string' ? input.body.passengerId.trim() : '';
  if (input.requirePassengerId && !isStrictUuid(rawPassengerId)) {
    return { ok: false, reason: 'MISSING_PASSENGER_ID' };
  }
  if (rawPassengerId && rawPassengerId === input.captainId) {
    return { ok: false, reason: 'SELF_RESERVATION_FORBIDDEN' };
  }
  let captainCurrentProgress = 0;
  if (input.body.captainCurrentProgress !== undefined) {
    const p = input.body.captainCurrentProgress;
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
      return { ok: false, reason: 'INVALID_CAPTAIN_PROGRESS' };
    }
    captainCurrentProgress = p;
  }
  return { ok: true, passengerId: rawPassengerId, captainCurrentProgress };
}

export interface StrictScheduledPoolPayloadResult {
  valid: boolean;
  errorCode?: string;
  normalized?: {
    desiredDepartureAt: string;
    originLat: number;
    originLng: number;
    destinationLat: number;
    destinationLng: number;
    originH3: string;
    destinationH3: string;
    requestedSeats: number;
    riderAtomicId?: string;
    riderAtomicSeq?: number;
    adExchangeConsentId?: string;
  };
}

/**
 * Validates POST /api/coride-sync/scheduled-pool payload (6-72h constitutional window):
 * - Valid Idempotency-Key
 * - Zero client pricing/discount/commission/prototype keys anywhere in body
 * - Valid coordinates, H3 consistency, seats within [1..8] (PEND-CORIDE-01), and 6-72h departure window
 */
export function validateStrictScheduledPoolPayload(input: {
  body: Record<string, unknown>;
  idempotencyKey: unknown;
  nowMs?: number;
}): StrictScheduledPoolPayloadResult {
  if (typeof input.idempotencyKey !== 'string' || !isValidCorideIdempotencyKey(input.idempotencyKey)) {
    return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  }
  if (containsForbiddenClientPricingKey(input.body)) {
    return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  }

  const b = input.body;
  if (
    typeof b.desiredDepartureAt !== 'string' ||
    typeof b.originLat !== 'number' ||
    typeof b.originLng !== 'number' ||
    typeof b.destinationLat !== 'number' ||
    typeof b.destinationLng !== 'number' ||
    typeof b.requestedSeats !== 'number'
  ) {
    return { valid: false, errorCode: 'INVALID_SCHEDULED_POOL_PAYLOAD_TYPES' };
  }

  if (
    !Number.isInteger(b.requestedSeats) ||
    b.requestedSeats < 1 ||
    b.requestedSeats > CORIDE_MAX_SEATS_SANITY_CAP
  ) {
    return { valid: false, errorCode: 'INVALID_SEATS_REQUESTED' };
  }

  if (
    !isValidGeoCoordinate(b.originLat, b.originLng) ||
    !isValidGeoCoordinate(b.destinationLat, b.destinationLng)
  ) {
    return { valid: false, errorCode: 'INVALID_COORDINATES' };
  }

  if (haversineMeters({ lat: b.originLat, lng: b.originLng }, { lat: b.destinationLat, lng: b.destinationLng }) < 100) {
    return { valid: false, errorCode: 'ORIGIN_DESTINATION_TOO_CLOSE' };
  }

  const expectedOriginH3 = computeCorideH3Cell(b.originLat, b.originLng);
  const expectedDestH3 = computeCorideH3Cell(b.destinationLat, b.destinationLng);
  if (b.originH3 !== undefined) {
    const rawOriginH3 = typeof b.originH3 === 'string' ? b.originH3.trim() : '';
    if (!rawOriginH3 || !isValidCorideH3Cell(rawOriginH3) || rawOriginH3 !== expectedOriginH3) {
      return { valid: false, errorCode: 'ORIGIN_H3_MISMATCH' };
    }
  }
  if (b.destinationH3 !== undefined) {
    const rawDestH3 = typeof b.destinationH3 === 'string' ? b.destinationH3.trim() : '';
    if (!rawDestH3 || !isValidCorideH3Cell(rawDestH3) || rawDestH3 !== expectedDestH3) {
      return { valid: false, errorCode: 'DESTINATION_H3_MISMATCH' };
    }
  }

  const departureMs = Date.parse(b.desiredDepartureAt);
  if (!Number.isFinite(departureMs)) {
    return { valid: false, errorCode: 'INVALID_DESIRED_DEPARTURE_AT' };
  }

  const nowMs = input.nowMs ?? Date.now();
  const minutesUntilDeparture = (departureMs - nowMs) / 60_000;
  if (!validateScheduledPoolEntryWindow(minutesUntilDeparture)) {
    return { valid: false, errorCode: 'OUTSIDE_SCHEDULED_WINDOW_6_72H' };
  }

  const hasAtomicId = b.riderAtomicId !== undefined && b.riderAtomicId !== null;
  const hasAtomicSeq = b.riderAtomicSeq !== undefined && b.riderAtomicSeq !== null;
  if (hasAtomicId !== hasAtomicSeq) {
    return { valid: false, errorCode: 'INVALID_RIDER_ATOMIC_REF' };
  }
  let riderAtomicId: string | undefined;
  let riderAtomicSeq: number | undefined;
  if (hasAtomicId) {
    const trimmedId = typeof b.riderAtomicId === 'string' ? b.riderAtomicId.trim() : '';
    const seq = b.riderAtomicSeq;
    if (
      trimmedId.length === 0 ||
      trimmedId.length > 128 ||
      typeof seq !== 'number' ||
      !Number.isInteger(seq) ||
      !Number.isSafeInteger(seq) ||
      seq < 1 ||
      seq > 999_999_999
    ) {
      return { valid: false, errorCode: 'INVALID_RIDER_ATOMIC_REF' };
    }
    riderAtomicId = trimmedId;
    riderAtomicSeq = seq;
  }
  let adExchangeConsentId: string | undefined;
  if (b.adExchangeConsentId !== undefined && b.adExchangeConsentId !== null) {
    if (!isStrictUuid(b.adExchangeConsentId)) {
      return { valid: false, errorCode: 'INVALID_RIDER_ATOMIC_REF' };
    }
    adExchangeConsentId = b.adExchangeConsentId.trim();
  }

  return {
    valid: true,
    normalized: {
      desiredDepartureAt: new Date(departureMs).toISOString(),
      originLat: b.originLat,
      originLng: b.originLng,
      destinationLat: b.destinationLat,
      destinationLng: b.destinationLng,
      originH3: expectedOriginH3,
      destinationH3: expectedDestH3,
      requestedSeats: b.requestedSeats,
      ...(riderAtomicId !== undefined && riderAtomicSeq !== undefined ? { riderAtomicId, riderAtomicSeq } : {}),
      ...(adExchangeConsentId !== undefined ? { adExchangeConsentId } : {}),
    },
  };
}

import {
  CORIDE_BACKTRACK_METRIC_TOLERANCE_METERS, CORIDE_INSTANT_CIRCLE_METERS,
  CORIDE_MAX_SERVER_CANDIDATES, CORIDE_MIN_SERVER_CANDIDATES,
  type CandidateSummaryWithoutPII, type CorideCaptainStateRecord,
  type CorideTripRecord, type LatLngPoint, type LocalMatchEvaluation,
} from '../types';
import { computeCorideH3Cell, getCoarsePreCommitPointFromH3, isCandidateWithinCorridorH3Set, isValidGeoCoordinate } from './h3-spatial';
import { angularHeadingDeltaDegrees, buildCorridorProjectionIndex, haversineMeters, projectPointOntoIndexedCorridor, type CorridorProjectionIndex } from './route-geometry';

/**
 * Raw server-side candidate record (may hold PII internally on server).
 * PII fields are NEVER forwarded to captain phone pre-commit.
 */
export interface ServerRawCandidateRecord {
  candidateId: string;
  passengerId: string;
  pickupLat: number;
  pickupLng: number;
  pickupH3: string;
  dropoffLat: number;
  dropoffLng: number;
  dropoffH3: string;
  requestedSeats: number;
  departureWindowStart: string;
  departureWindowEnd: string;
  headingDegrees: number;
  roadDistanceMeters?: number;
  // Intentional PII fields that MUST be stripped before leaving the server
  phone?: string;
  email?: string;
  fullName?: string;
  serialId?: string;
}

export interface ServerPreFilterParams {
  trip: CorideTripRecord;
  captainState: CorideCaptainStateRecord | null;
  rawCandidates: readonly ServerRawCandidateRecord[];
  isBlockedPair: (userA: string, userB: string) => boolean;
  traditionalCircleOrigin?: LatLngPoint;
  maxCount?: number;
  /** When true, decisively caps scan batch by trip.availablePassengerSeats & trip.passengerSeatCapacity (G4-C). */
  bindMaxCountToAvailableSeats?: boolean;
  nowMs?: number;
}

/** Strictly strips all PII and snaps pre-commit pickup/dropoff GPS to coarse H3 Res-9 centroids (G4-A). */
export function stripCandidatePII(raw: ServerRawCandidateRecord): CandidateSummaryWithoutPII {
  const hasRoadDist = typeof raw.roadDistanceMeters === 'number' && Number.isFinite(raw.roadDistanceMeters) && raw.roadDistanceMeters > 0;
  const coarsePickup = getCoarsePreCommitPointFromH3(raw.pickupH3);
  const coarseDropoff = getCoarsePreCommitPointFromH3(raw.dropoffH3);
  return {
    candidateId: raw.candidateId, pickupLat: coarsePickup.lat, pickupLng: coarsePickup.lng, pickupH3: raw.pickupH3,
    dropoffLat: coarseDropoff.lat, dropoffLng: coarseDropoff.lng, dropoffH3: raw.dropoffH3,
    requestedSeats: raw.requestedSeats, departureWindowStart: raw.departureWindowStart,
    departureWindowEnd: raw.departureWindowEnd, headingDegrees: raw.headingDegrees,
    ...(hasRoadDist ? { roadDistanceMeters: raw.roadDistanceMeters } : {}),
  };
}

/**
 * Deterministic server pre-filter (ZERO LLM):
 * Enforces trip eligibility, captain state, seat capacity, user_blocks, active departure window,
 * H3 Resolution 9 (k=1) corridor membership, optional 500m circle, deterministic ranking,
 * PII stripping, and strict 3..5 candidate batch bound.
 */
export function selectServerCandidatesWithoutPII(
  params: ServerPreFilterParams,
): CandidateSummaryWithoutPII[] {
  const { trip, captainState, rawCandidates, isBlockedPair, traditionalCircleOrigin } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (trip.status !== 'OPEN' && trip.status !== 'ACTIVE') return [];
  // Decisive immediate scan closure when all available passenger seats are filled (G4-C)
  if (!Number.isInteger(trip.availablePassengerSeats) || trip.availablePassengerSeats <= 0) return [];
  if (
    trip.isPrivateOffplatform || !captainState || captainState.isPrivateOffplatform ||
    captainState.vehicleState === 'OFFLINE_PRIVATE_TRIP' || captainState.vehicleState === 'COMPLETED'
  ) { return []; }

  const shortMax = trip.pricingSnapshot.shortTripMaxMeters;
  const hasShortTripLimit = typeof shortMax === 'number' && Number.isFinite(shortMax) && shortMax > 0;
  if (hasShortTripLimit && trip.route.distanceMeters <= shortMax!) return [];

  const rawMax = typeof params.maxCount === 'number' && Number.isFinite(params.maxCount) ? params.maxCount : CORIDE_MAX_SERVER_CANDIDATES;
  const boundedLimit = params.bindMaxCountToAvailableSeats
    ? Math.max(0, Math.min(Math.floor(rawMax), trip.availablePassengerSeats, trip.passengerSeatCapacity))
    : Math.min(Math.max(rawMax, CORIDE_MIN_SERVER_CANDIDATES), CORIDE_MAX_SERVER_CANDIDATES);
  if (boundedLimit <= 0) return [];
  const rankRef: LatLngPoint = traditionalCircleOrigin ?? { lat: trip.route.originLat, lng: trip.route.originLng };
  const corridorSet = new Set(trip.route.corridorH3Cells);

  const rankedEligible: Array<{ summary: CandidateSummaryWithoutPII; distanceMeters: number; windowStartMs: number }> = [];

  for (const raw of rawCandidates) {
    if (typeof raw.candidateId !== 'string' || raw.candidateId.trim().length === 0) continue;
    if (raw.passengerId === trip.captainId) continue;
    if (typeof raw.headingDegrees !== 'number' || !Number.isFinite(raw.headingDegrees) || raw.headingDegrees < 0 || raw.headingDegrees >= 360) continue;
    if (!Number.isInteger(raw.requestedSeats) || raw.requestedSeats < 1 || raw.requestedSeats > trip.availablePassengerSeats) continue;
    const windowStartMs = Date.parse(raw.departureWindowStart);
    const windowEndMs = Date.parse(raw.departureWindowEnd);
    if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs) || windowStartMs > windowEndMs || windowEndMs < nowMs) continue;
    if (isBlockedPair(trip.captainId, raw.passengerId)) continue;
    if (!isCandidateWithinCorridorH3Set(corridorSet, raw.pickupH3, raw.dropoffH3)) continue;
    if (!isValidGeoCoordinate(raw.pickupLat, raw.pickupLng) || !isValidGeoCoordinate(raw.dropoffLat, raw.dropoffLng)) continue;
    if (computeCorideH3Cell(raw.pickupLat, raw.pickupLng) !== raw.pickupH3 || computeCorideH3Cell(raw.dropoffLat, raw.dropoffLng) !== raw.dropoffH3) continue;
    const pickupPoint: LatLngPoint = { lat: raw.pickupLat, lng: raw.pickupLng };
    const dropoffPoint: LatLngPoint = { lat: raw.dropoffLat, lng: raw.dropoffLng };
    const candidateLegMeters =
      typeof raw.roadDistanceMeters === 'number' && Number.isFinite(raw.roadDistanceMeters) && raw.roadDistanceMeters > 0
        ? raw.roadDistanceMeters
        : haversineMeters(pickupPoint, dropoffPoint);
    if (candidateLegMeters <= 0) continue;
    if (hasShortTripLimit && candidateLegMeters <= shortMax!) continue;
    const distToRef = haversineMeters(rankRef, pickupPoint);
    if (traditionalCircleOrigin && distToRef > CORIDE_INSTANT_CIRCLE_METERS) continue;

    rankedEligible.push({
      summary: stripCandidatePII(raw),
      distanceMeters: distToRef,
      windowStartMs,
    });
  }

  rankedEligible.sort((a, b) => {
    if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters;
    if (a.windowStartMs !== b.windowStartMs) return a.windowStartMs - b.windowStartMs;
    return a.summary.candidateId.localeCompare(b.summary.candidateId);
  });

  return rankedEligible.slice(0, boundedLimit).map((item) => item.summary);
}

export interface LocalCaptainMatchParams {
  trip: CorideTripRecord;
  candidate: CandidateSummaryWithoutPII;
  /** Captain's current progress along master route [0.0 .. 1.0]. Defaults to 0 (trip start). */
  captainCurrentProgress?: number;
  maxHeadingDeltaDegrees?: number;
  maxDetourMeters?: number;
  corridorIndex?: CorridorProjectionIndex;
}

/**
 * Deterministic local evaluation on the captain's phone during active session only (ZERO LLM).
 * Computes geometric stop order, backtracking, corridor detour, and LOCAL corridor-segment heading alignment.
 * Phone NEVER commits seats or sets final prices.
 */
export function evaluateCandidateLocallyForCaptain(
  params: LocalCaptainMatchParams,
): LocalMatchEvaluation {
  const {
    trip, candidate, captainCurrentProgress = 0, maxHeadingDeltaDegrees = 35, maxDetourMeters = 1500,
  } = params;

  const preReasons: string[] = [];
  if (!isValidGeoCoordinate(candidate.pickupLat, candidate.pickupLng) || !isValidGeoCoordinate(candidate.dropoffLat, candidate.dropoffLng)) {
    preReasons.push('INVALID_COORDINATES');
  }
  if (typeof candidate.headingDegrees !== 'number' || !Number.isFinite(candidate.headingDegrees)) {
    preReasons.push('INVALID_HEADING');
  }
  if (typeof captainCurrentProgress !== 'number' || !Number.isFinite(captainCurrentProgress) || captainCurrentProgress < 0 || captainCurrentProgress > 1) {
    preReasons.push('INVALID_CAPTAIN_PROGRESS');
  }
  if (preReasons.length > 0) {
    return {
      candidateId: candidate.candidateId, eligible: false, score: 0,
      pickupProgress: 0, dropoffProgress: 0, detourMeters: Number.POSITIVE_INFINITY,
      headingDeltaDegrees: 180, stopOrderValid: false, noBacktracking: false, reasons: preReasons,
    };
  }

  const corridorIndex = params.corridorIndex ?? buildCorridorProjectionIndex(
    trip.route.corridorPoints && trip.route.corridorPoints.length >= 2
      ? trip.route.corridorPoints
      : [{ lat: trip.route.originLat, lng: trip.route.originLng }, { lat: trip.route.destinationLat, lng: trip.route.destinationLng }],
  );
  const pickupProj = projectPointOntoIndexedCorridor({ lat: candidate.pickupLat, lng: candidate.pickupLng }, corridorIndex);
  const dropoffProj = projectPointOntoIndexedCorridor({ lat: candidate.dropoffLat, lng: candidate.dropoffLng }, corridorIndex);

  const stopOrderValid = pickupProj.progressRatio < dropoffProj.progressRatio;
  const routeLen = Math.max(trip.route.distanceMeters, 1);
  const backtrackMeters = (captainCurrentProgress - pickupProj.progressRatio) * routeLen;
  const noBacktracking = backtrackMeters <= CORIDE_BACKTRACK_METRIC_TOLERANCE_METERS;
  const detourMeters = pickupProj.distanceMeters + dropoffProj.distanceMeters;
  const localBearing = Number.isFinite(pickupProj.segmentBearingDegrees) ? pickupProj.segmentBearingDegrees : trip.route.headingDegrees;
  const headingDeltaDegrees = Math.round(angularHeadingDeltaDegrees(localBearing, candidate.headingDegrees));

  const reasons: string[] = [];
  const shortMax = trip.pricingSnapshot.shortTripMaxMeters;
  const hasShortLimit = typeof shortMax === 'number' && Number.isFinite(shortMax) && shortMax > 0;
  if (hasShortLimit && trip.route.distanceMeters <= shortMax!) reasons.push('SHORT_TRIP_EXCLUDED_FROM_AUTO_SYNC');
  const legDist =
    typeof candidate.roadDistanceMeters === 'number' && Number.isFinite(candidate.roadDistanceMeters) && candidate.roadDistanceMeters > 0
      ? candidate.roadDistanceMeters
      : haversineMeters({ lat: candidate.pickupLat, lng: candidate.pickupLng }, { lat: candidate.dropoffLat, lng: candidate.dropoffLng });
  if (hasShortLimit && legDist <= shortMax!) reasons.push('CANDIDATE_SHORT_TRIP_EXCLUDED');
  if (!stopOrderValid) reasons.push('INVALID_STOP_ORDER');
  if (!noBacktracking) reasons.push('BACKTRACKING_DETECTED');
  if (!Number.isFinite(headingDeltaDegrees) || headingDeltaDegrees > maxHeadingDeltaDegrees) reasons.push('HEADING_MISMATCH');
  if (detourMeters > maxDetourMeters) reasons.push('EXCESSIVE_DETOUR');

  const eligible = reasons.length === 0;
  const score = eligible ? Math.max(0, Math.round(1000 - detourMeters * 0.5 - headingDeltaDegrees * 5)) : 0;

  return {
    candidateId: candidate.candidateId, eligible, score,
    pickupProgress: pickupProj.progressRatio, dropoffProgress: dropoffProj.progressRatio,
    detourMeters, headingDeltaDegrees, stopOrderValid, noBacktracking, reasons,
  };
}

export interface RankedLocalCaptainCandidate {
  readonly candidate: CandidateSummaryWithoutPII;
  readonly evaluation: LocalMatchEvaluation;
}

export interface LocalCaptainBatchRankResult {
  readonly scanClosed: boolean;
  readonly reason: 'OK' | 'NO_AVAILABLE_SEATS_SCAN_CLOSED';
  readonly ranked: readonly RankedLocalCaptainCandidate[];
  readonly totalEvaluated: number;
  readonly rejectedCount: number;
}

/**
 * Deterministic batch local comparison & ranking on the captain's device (S6-B, ZERO LLM).
 * Precomputes the corridor projection index ONCE, filters ineligible/over-seat candidates,
 * ranks deterministically (score DESC -> detour ASC -> pickupProgress ASC -> id ASC),
 * and immediately closes scan when availablePassengerSeats <= 0.
 */
export function rankCandidatesLocallyForCaptain(params: {
  trip: CorideTripRecord;
  candidates: readonly CandidateSummaryWithoutPII[];
  captainCurrentProgress?: number;
  maxHeadingDeltaDegrees?: number;
  maxDetourMeters?: number;
  maxDisplayOptions?: number;
  bindCapToAvailableSeats?: boolean;
}): LocalCaptainBatchRankResult {
  const { trip, candidates } = params;
  if (!Number.isInteger(trip.availablePassengerSeats) || trip.availablePassengerSeats <= 0) {
    return { scanClosed: true, reason: 'NO_AVAILABLE_SEATS_SCAN_CLOSED', ranked: [], totalEvaluated: 0, rejectedCount: 0 };
  }
  const corridorPts: LatLngPoint[] = trip.route.corridorPoints && trip.route.corridorPoints.length >= 2
    ? trip.route.corridorPoints
    : [{ lat: trip.route.originLat, lng: trip.route.originLng }, { lat: trip.route.destinationLat, lng: trip.route.destinationLng }];
  const corridorIndex = buildCorridorProjectionIndex(corridorPts);
  const eligibleList: RankedLocalCaptainCandidate[] = [];
  let rejectedCount = 0;
  for (const candidate of candidates) {
    if (!Number.isInteger(candidate.requestedSeats) || candidate.requestedSeats < 1 || candidate.requestedSeats > trip.availablePassengerSeats) {
      rejectedCount += 1;
      continue;
    }
    const evaluation = evaluateCandidateLocallyForCaptain({
      trip, candidate, corridorIndex, captainCurrentProgress: params.captainCurrentProgress,
      maxHeadingDeltaDegrees: params.maxHeadingDeltaDegrees, maxDetourMeters: params.maxDetourMeters,
    });
    if (evaluation.eligible) eligibleList.push({ candidate, evaluation });
    else rejectedCount += 1;
  }
  eligibleList.sort((a, b) =>
    (b.evaluation.score - a.evaluation.score) ||
    (a.evaluation.detourMeters - b.evaluation.detourMeters) ||
    (a.evaluation.pickupProgress - b.evaluation.pickupProgress) ||
    a.candidate.candidateId.localeCompare(b.candidate.candidateId),
  );
  const requestedCap = typeof params.maxDisplayOptions === 'number' && Number.isFinite(params.maxDisplayOptions) ? Math.floor(params.maxDisplayOptions) : 9;
  const seatCap = params.bindCapToAvailableSeats ? Math.min(trip.availablePassengerSeats, trip.passengerSeatCapacity) : 9;
  const finalCap = Math.max(0, Math.min(requestedCap, 9, seatCap));
  return { scanClosed: false, reason: 'OK', ranked: eligibleList.slice(0, finalCap), totalEvaluated: candidates.length, rejectedCount };
}

export interface CaptainActiveSessionSnapshot {
  tripId: string; captainId: string; captainCurrentProgress: number; lastCandidateIds: string[]; savedAt: string;
}

export interface RestorableCaptainSession {
  savedAtIso: string; captainCurrentProgress: number; lastCandidateIds: unknown;
}

export interface SessionStorageAdapter {
  getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void;
}

const CAPTAIN_SESSION_KEY_PREFIX = 'coride_sync_session_v1:';
const DEFAULT_SESSION_MAX_AGE_MS = 15 * 60 * 1000;

/** Validates age, progress bounds [0..1], and candidate ID list before restoring a captain session snapshot. */
export function validateRestorableSession(
  session: RestorableCaptainSession,
  nowMs: number,
  maxAgeMs = DEFAULT_SESSION_MAX_AGE_MS,
): { valid: boolean; reason?: string; candidateIds?: string[] } {
  const savedMs = Date.parse(session.savedAtIso);
  if (!Number.isFinite(savedMs) || savedMs > nowMs || nowMs - savedMs > maxAgeMs) {
    return { valid: false, reason: 'SESSION_EXPIRED_OR_INVALID_TIMESTAMP' };
  }
  if (typeof session.captainCurrentProgress !== 'number' || !Number.isFinite(session.captainCurrentProgress) || session.captainCurrentProgress < 0 || session.captainCurrentProgress > 1) {
    return { valid: false, reason: 'INVALID_ROUTE_PROGRESS' };
  }
  if (!Array.isArray(session.lastCandidateIds) || !session.lastCandidateIds.every((id) => typeof id === 'string' && id.trim().length > 0)) {
    return { valid: false, reason: 'INVALID_CANDIDATE_IDS' };
  }
  return { valid: true, candidateIds: session.lastCandidateIds };
}

/** Active-session recovery helper (reconnect recovery without relying on background browser execution). */
export function saveCaptainSessionSnapshot(storage: SessionStorageAdapter, snapshot: CaptainActiveSessionSnapshot): void {
  storage.setItem(`${CAPTAIN_SESSION_KEY_PREFIX}${snapshot.captainId}`, JSON.stringify(snapshot));
}

export function restoreCaptainSessionSnapshot(
  storage: SessionStorageAdapter,
  captainId: string,
  options?: { nowMs?: number; maxAgeMs?: number },
): CaptainActiveSessionSnapshot | null {
  const raw = storage.getItem(`${CAPTAIN_SESSION_KEY_PREFIX}${captainId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CaptainActiveSessionSnapshot>;
    if (typeof parsed.tripId !== 'string' || !parsed.tripId.trim() || parsed.captainId !== captainId || typeof parsed.savedAt !== 'string' || typeof parsed.captainCurrentProgress !== 'number') {
      return null;
    }
    const validation = validateRestorableSession(
      { savedAtIso: parsed.savedAt, captainCurrentProgress: parsed.captainCurrentProgress, lastCandidateIds: parsed.lastCandidateIds },
      options?.nowMs ?? Date.now(),
      options?.maxAgeMs ?? DEFAULT_SESSION_MAX_AGE_MS,
    );
    if (!validation.valid || !validation.candidateIds) return null;
    return {
      tripId: parsed.tripId, captainId: parsed.captainId, captainCurrentProgress: parsed.captainCurrentProgress,
      lastCandidateIds: validation.candidateIds, savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

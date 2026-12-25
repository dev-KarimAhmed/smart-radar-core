import {
  CORIDE_BACKTRACK_METRIC_TOLERANCE_METERS,
  CORIDE_MANUAL_SHORT_TRIP_MAX_METERS,
  type CorideTripRecord,
  type LatLngPoint,
  type ManualShortTripJoinDecision,
  type ManualShortTripJoinInput,
  type OsrmCheckInput,
  type OsrmCheckOutcome,
  type OsrmCheckResult,
} from '../types';
import { isValidCorideIdempotencyKey } from './coride-gate';
import { computeCorideH3Cell, isValidCorideH3Cell, isValidGeoCoordinate } from './h3-spatial';
import {
  angularHeadingDeltaDegrees,
  computeSegmentBearingDegrees,
  haversineMeters,
  projectPointOntoCorridor,
} from './route-geometry';

/** Authoritative geometry-derived Manual Short-Trip Join input (computes corridor & heading from trip). */
export interface GeometryManualShortTripJoinInput {
  trip: CorideTripRecord;
  passengerRequestId: string;
  passengerLat: number;
  passengerLng: number;
  passengerH3: string;
  passengerHeadingDegrees: number;
  dropoffLat?: number;
  dropoffLng?: number;
  captainCurrentProgress?: number;
  maxHeadingDeltaDegrees?: number;
  passengerConsentRecorded: boolean;
  captainAcknowledgmentRecorded: boolean;
  activatedAt: string;
  idempotencyKey: string;
}

const DEFAULT_OSRM_MAX_DETOUR_RATIO = 1.35;
const DEFAULT_OSRM_MAX_HEADING_DELTA_DEGREES = 35;

function buildOsrmResult(params: {
  verified: boolean;
  outcome: OsrmCheckOutcome;
  reason: string;
  distanceMeters?: number;
  durationSeconds?: number;
  detourRatio?: number;
  headingDeltaDegrees?: number;
}): OsrmCheckResult {
  return {
    verified: params.verified,
    autoAcceptAllowed: false,
    outcome: params.outcome,
    reason: params.reason,
    ...(params.distanceMeters !== undefined ? { distanceMeters: params.distanceMeters } : {}),
    ...(params.durationSeconds !== undefined ? { durationSeconds: params.durationSeconds } : {}),
    ...(params.detourRatio !== undefined ? { detourRatio: params.detourRatio } : {}),
    ...(params.headingDeltaDegrees !== undefined
      ? { headingDeltaDegrees: params.headingDeltaDegrees }
      : {}),
    auditEvent: {
      actionType: 'OSRM_ROUTE_VERIFICATION',
      outcome: params.outcome,
      reason: params.reason,
      autoAcceptAllowed: false,
    },
  };
}

/**
 * Safe OSRM road-network route verification handler.
 * Verifies road distance, duration, detour ratio, and heading alignment.
 * Guarantees timeouts, outages, invalid routes, excessive detours, or heading mismatches
 * ALWAYS reject safely (`autoAcceptAllowed: false`) and emit a structured audit record.
 */
export function verifyRouteViaOsrmSafely(
  input: OsrmCheckInput,
  onAudit?: (audit: OsrmCheckResult['auditEvent']) => void,
): OsrmCheckResult {
  let result: OsrmCheckResult;

  if (input.timedOut) {
    result = buildOsrmResult({
      verified: false,
      outcome: 'REJECTED_TIMEOUT',
      reason: 'OSRM_TIMEOUT_SAFE_REJECT',
    });
  } else if (!input.reachable) {
    result = buildOsrmResult({
      verified: false,
      outcome: 'REJECTED_UNAVAILABLE',
      reason: 'OSRM_UNAVAILABLE_SAFE_REJECT',
    });
  } else if (
    typeof input.routeDistanceMeters !== 'number' ||
    !Number.isFinite(input.routeDistanceMeters) ||
    input.routeDistanceMeters <= 0 ||
    typeof input.routeDurationSeconds !== 'number' ||
    !Number.isFinite(input.routeDurationSeconds) ||
    input.routeDurationSeconds <= 0
  ) {
    result = buildOsrmResult({
      verified: false,
      outcome: 'REJECTED_INVALID_ROUTE',
      reason: 'OSRM_INVALID_ROUTE_METRICS',
    });
  } else {
    const distanceMeters = Math.round(input.routeDistanceMeters);
    const durationSeconds = Math.round(input.routeDurationSeconds);

    const hasBaseline =
      typeof input.baselineDistanceMeters === 'number' &&
      Number.isFinite(input.baselineDistanceMeters) &&
      input.baselineDistanceMeters > 0;
    const detourRatio = hasBaseline
      ? Number((input.routeDistanceMeters / input.baselineDistanceMeters!).toFixed(4))
      : undefined;
    const maxDetourRatio = input.maxDetourRatio ?? DEFAULT_OSRM_MAX_DETOUR_RATIO;

    const hasHeadings =
      typeof input.expectedHeadingDegrees === 'number' &&
      Number.isFinite(input.expectedHeadingDegrees) &&
      typeof input.routeHeadingDegrees === 'number' &&
      Number.isFinite(input.routeHeadingDegrees);
    const headingDeltaDegrees = hasHeadings
      ? Math.round(angularHeadingDeltaDegrees(input.expectedHeadingDegrees!, input.routeHeadingDegrees!))
      : undefined;
    const maxHeadingDelta = input.maxHeadingDeltaDegrees ?? DEFAULT_OSRM_MAX_HEADING_DELTA_DEGREES;

    if (detourRatio !== undefined && detourRatio > maxDetourRatio) {
      result = buildOsrmResult({
        verified: false,
        outcome: 'REJECTED_EXCESSIVE_DETOUR',
        reason: 'OSRM_ROAD_DETOUR_EXCEEDS_LIMIT',
        distanceMeters,
        durationSeconds,
        detourRatio,
        headingDeltaDegrees,
      });
    } else if (headingDeltaDegrees !== undefined && headingDeltaDegrees > maxHeadingDelta) {
      result = buildOsrmResult({
        verified: false,
        outcome: 'REJECTED_HEADING_MISMATCH',
        reason: 'OSRM_ROAD_HEADING_MISMATCH',
        distanceMeters,
        durationSeconds,
        detourRatio,
        headingDeltaDegrees,
      });
    } else {
      result = buildOsrmResult({
        verified: true,
        outcome: 'VERIFIED',
        reason: 'OSRM_ROAD_VERIFIED_MANUAL_DECISION_REQUIRED',
        distanceMeters,
        durationSeconds,
        detourRatio,
        headingDeltaDegrees,
      });
    }
  }

  onAudit?.(result.auditEvent);
  return result;
}

/**
 * Evaluates Manual Short-Trip Join within the strict 150m corridor rule.
 * Enforces all 4 constitutional conditions + exact H3 consistency + valid timestamp/Idempotency-Key
 * + mandatory BOTH passenger consent AND captain acknowledgment (`&&`) with 0% platform discounts.
 */
export function evaluateManualShortTripJoin(
  req: ManualShortTripJoinInput,
): ManualShortTripJoinDecision {
  const failedConditions: string[] = [];

  // Condition 1: Master trip must be active and not ended
  if (!req.isMasterTripActive) {
    failedConditions.push('MASTER_TRIP_NOT_ACTIVE');
  }
  // Condition 2: Must reference the master route geometry and passenger request
  if (!req.hasMasterRouteReference || !req.tripId.trim()) {
    failedConditions.push('MISSING_MASTER_ROUTE_REF');
  }
  if (!req.passengerRequestId.trim()) {
    failedConditions.push('MISSING_PASSENGER_REQUEST_ID');
  }
  // Condition 3: Within [0..150m] corridor + forward direction without backtracking + valid geo & exact H3 match
  const validCoords = isValidGeoCoordinate(req.passengerLat, req.passengerLng);
  const validH3 = isValidCorideH3Cell(req.passengerH3);
  if (!validCoords || !validH3) {
    failedConditions.push('INVALID_COORDINATES');
  } else if (computeCorideH3Cell(req.passengerLat, req.passengerLng) !== req.passengerH3) {
    failedConditions.push('H3_CELL_MISMATCH');
  }
  if (
    !Number.isFinite(req.distanceToMasterCorridorMeters) ||
    req.distanceToMasterCorridorMeters < 0 ||
    req.distanceToMasterCorridorMeters > CORIDE_MANUAL_SHORT_TRIP_MAX_METERS
  ) {
    failedConditions.push('OUTSIDE_150M_CORRIDOR');
  }
  if (!req.directionAlignedWithoutReverse) {
    failedConditions.push('DIRECTION_NOT_ALIGNED');
  }
  // Condition 4: BOTH passenger consent AND captain acknowledgment (`&&`) + valid timestamp + Idempotency-Key
  const hasBothConsentAndAck = req.passengerConsentRecorded && req.captainAcknowledgmentRecorded;
  const hasValidTimestamp = Number.isFinite(Date.parse(req.activatedAt));

  if (!hasBothConsentAndAck || !hasValidTimestamp) {
    failedConditions.push('BOTH_CONSENT_AND_ACK_REQUIRED');
  }
  if (!isValidCorideIdempotencyKey(req.idempotencyKey)) {
    failedConditions.push('INVALID_OR_MISSING_IDEMPOTENCY_KEY');
  }

  return {
    allowed: failedConditions.length === 0,
    failedConditions,
    platformImposedDiscountPercent: 0,
  };
}

/**
 * Authoritative geometry-derived Manual Short-Trip Join evaluator (150m rule).
 * Computes trip activity, master route reference, corridor distance, and forward direction
 * directly from the authoritative trip & corridor geometry rather than trusting caller booleans.
 */
export function evaluateManualShortTripJoinFromTripGeometry(
  input: GeometryManualShortTripJoinInput,
): ManualShortTripJoinDecision {
  const { trip, passengerLat, passengerLng } = input;
  const isMasterTripActive = trip.status === 'ACTIVE' && !trip.isPrivateOffplatform;
  const hasMasterRouteReference =
    trip.id.trim().length > 0 &&
    trip.route.corridorH3Cells.length > 0 &&
    trip.route.polyline.trim().length > 0;

  let measuredDistanceMeters = Number.POSITIVE_INFINITY;
  let measuredHeadingDeltaDegrees = 180;
  let directionAlignedWithoutReverse = false;
  const extraFailures: string[] = [];

  if (trip.availablePassengerSeats < 1) extraFailures.push('INSUFFICIENT_SEATS');
  if (input.captainCurrentProgress !== undefined && (typeof input.captainCurrentProgress !== 'number' || !Number.isFinite(input.captainCurrentProgress) || input.captainCurrentProgress < 0 || input.captainCurrentProgress > 1)) {
    extraFailures.push('INVALID_CAPTAIN_PROGRESS');
  }
  if (isValidCorideH3Cell(input.passengerH3) && trip.route.corridorH3Cells.length > 0 && !trip.route.corridorH3Cells.includes(input.passengerH3)) {
    extraFailures.push('OUTSIDE_CORRIDOR_H3');
  }

  if (isValidGeoCoordinate(passengerLat, passengerLng)) {
    const corridorPoints: LatLngPoint[] =
      trip.route.corridorPoints && trip.route.corridorPoints.length >= 2
        ? trip.route.corridorPoints
        : [
            { lat: trip.route.originLat, lng: trip.route.originLng },
            { lat: trip.route.destinationLat, lng: trip.route.destinationLng },
          ];

    const proj = projectPointOntoCorridor({ lat: passengerLat, lng: passengerLng }, corridorPoints);
    measuredDistanceMeters = proj.distanceMeters;

    if (proj.progressRatio >= 1) {
      extraFailures.push('PICKUP_BEYOND_MASTER_ROUTE_END');
    }

    if (input.dropoffLat !== undefined || input.dropoffLng !== undefined) {
      const validDropoff =
        typeof input.dropoffLat === 'number' &&
        typeof input.dropoffLng === 'number' &&
        isValidGeoCoordinate(input.dropoffLat, input.dropoffLng);
      if (!validDropoff) {
        extraFailures.push('DROPOFF_EXCEEDS_MASTER_ROUTE');
      } else {
        const dropoffPt = { lat: input.dropoffLat!, lng: input.dropoffLng! };
        const dropoffProj = projectPointOntoCorridor(dropoffPt, corridorPoints);
        const lastPt = corridorPoints[corridorPoints.length - 1];
        const prevPt = corridorPoints[corridorPoints.length - 2];
        const endDist = haversineMeters(lastPt, dropoffPt);
        const dropoffPastEnd =
          dropoffProj.progressRatio >= 1 &&
          endDist > 5 &&
          angularHeadingDeltaDegrees(
            computeSegmentBearingDegrees(prevPt, lastPt),
            computeSegmentBearingDegrees(lastPt, dropoffPt),
          ) < 90;
        if (
          dropoffProj.distanceMeters > CORIDE_MANUAL_SHORT_TRIP_MAX_METERS ||
          dropoffProj.progressRatio <= proj.progressRatio ||
          dropoffPastEnd
        ) {
          extraFailures.push('DROPOFF_EXCEEDS_MASTER_ROUTE');
        }
      }
    }

    const localBearing = Number.isFinite(proj.segmentBearingDegrees)
      ? proj.segmentBearingDegrees
      : trip.route.headingDegrees;
    measuredHeadingDeltaDegrees = Math.round(
      angularHeadingDeltaDegrees(localBearing, input.passengerHeadingDegrees),
    );
    const maxHeading = input.maxHeadingDeltaDegrees ?? DEFAULT_OSRM_MAX_HEADING_DELTA_DEGREES;
    const captainProgress = Math.min(1, Math.max(0, input.captainCurrentProgress ?? 0));
    const routeLen = Math.max(trip.route.distanceMeters, 1);
    const backtrackMeters = (captainProgress - proj.progressRatio) * routeLen;
    directionAlignedWithoutReverse =
      Number.isFinite(input.passengerHeadingDegrees) &&
      measuredHeadingDeltaDegrees <= maxHeading &&
      backtrackMeters <= CORIDE_BACKTRACK_METRIC_TOLERANCE_METERS;
  }

  const baseDecision = evaluateManualShortTripJoin({
    tripId: trip.id,
    passengerRequestId: input.passengerRequestId,
    isMasterTripActive,
    hasMasterRouteReference,
    passengerLat,
    passengerLng,
    passengerH3: input.passengerH3,
    distanceToMasterCorridorMeters: measuredDistanceMeters,
    directionAlignedWithoutReverse,
    passengerConsentRecorded: input.passengerConsentRecorded,
    captainAcknowledgmentRecorded: input.captainAcknowledgmentRecorded,
    activatedAt: input.activatedAt,
    idempotencyKey: input.idempotencyKey,
  });

  const failedConditions = Array.from(new Set([...baseDecision.failedConditions, ...extraFailures]));
  return {
    ...baseDecision,
    allowed: failedConditions.length === 0,
    failedConditions,
    autoSyncAllowed: false,
    measuredDistanceMeters: Number.isFinite(measuredDistanceMeters) ? measuredDistanceMeters : undefined,
    measuredHeadingDeltaDegrees,
  };
}

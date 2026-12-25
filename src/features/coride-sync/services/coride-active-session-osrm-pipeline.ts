/**
 * Co-Ride Sync — Active-Session Geometric & Guarded OSRM Decision Pipeline (SYNC-CMD-06).
 * Unifies mutual-consent & coordinate confirmation, local geometric matching,
 * guarded HTTP OSRM verification (AbortController + allowlist + polyline bearing/detour),
 * and mandatory Fail-Closed audit logging into `coride_audit_events`.
 * Zero LLM, zero pre-commit PII, zero auto-accept (`autoAcceptAllowed: false`), 0% commission/discount/penalty.
 */

import type {
  CandidateSummaryWithoutPII,
  CorideAuditEventRecord,
  CorideCaptainStateRecord,
  CorideTripRecord,
  LocalMatchEvaluation,
  OsrmCheckResult,
} from '../types';
import type { AutonomousMutualConsentRecord } from './coride-ad-exchange';
import {
  buildCorideDoctrineEnvelope,
  CORIDE_SOVEREIGN_DOCTRINE_VERSION,
  type CorideDoctrineEnvelope,
} from './coride-sovereign-doctrine';
import {
  computeCorideH3Cell,
  isCandidateWithinCorridorH3Set,
  isValidCorideH3Cell,
  isValidGeoCoordinate,
} from './h3-spatial';
import {
  fetchAndVerifyOsrmRouteSafely,
  type ServerOsrmFetchInput,
} from './osrm-server-adapter';
import { evaluateCandidateLocallyForCaptain } from './phase3-matcher';
import type { SemiVirtualCorideStore } from './semi-virtual-store';

export interface AuditedServerOsrmFetchParams {
  actorId: string | null;
  tripId: string;
  osrmFetch: ServerOsrmFetchInput;
}

export interface AuditedServerOsrmFetchResult {
  readonly check: OsrmCheckResult;
  readonly polyline: string | null;
  readonly urlRejectedReason?: string;
  readonly auditEvent: CorideAuditEventRecord;
  readonly autoAcceptAllowed: false;
  readonly llmUsed: false;
  readonly platformCommissionPercent: 0;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface ActiveSessionOsrmDedupEntry {
  readonly expiresAtMs: number;
  readonly result: AuditedServerOsrmFetchResult;
}

export interface ActiveSessionOsrmDecisionParams {
  trip: CorideTripRecord;
  captainState: CorideCaptainStateRecord | null;
  mutualConsent: AutonomousMutualConsentRecord | null;
  candidate: CandidateSummaryWithoutPII;
  captainCurrentProgress?: number;
  maxHeadingDeltaDegrees?: number;
  maxDetourMeters?: number;
  /** Optional bounded session cache preventing duplicate OSRM hits for the same candidate (S6-F). */
  dedupCache?: Map<string, ActiveSessionOsrmDedupEntry>;
  dedupTtlMs?: number;
  nowMs?: number;
  osrmConfig: Omit<
    ServerOsrmFetchInput,
    'origin' | 'destination' | 'waypoints' | 'baselineDistanceMeters' | 'expectedHeadingDegrees'
  >;
}

export type ActiveSessionOsrmStage =
  | 'PRECONDITION_REJECTED'
  | 'LOCAL_GEOMETRY_REJECTED'
  | 'OSRM_REJECTED'
  | 'VERIFIED_MANUAL_DECISION_REQUIRED';

export interface ActiveSessionOsrmDecisionResult {
  readonly eligible: boolean;
  readonly stage: ActiveSessionOsrmStage;
  readonly reasons: readonly string[];
  readonly localEvaluation: LocalMatchEvaluation | null;
  readonly osrmResult: AuditedServerOsrmFetchResult | null;
  readonly auditEvent: CorideAuditEventRecord;
  readonly osrmInvoked: boolean;
  readonly autoAcceptAllowed: false;
  readonly piiStripped: true;
  readonly llmUsed: false;
  readonly platformCommissionPercent: 0;
  readonly platformImposedDiscountPercent: 0;
  readonly platformImposedPenaltyAmount: 0;
  readonly doctrine: CorideDoctrineEnvelope;
}

/**
 * Invokes the guarded HTTP OSRM adapter (AbortController + allowlist + SSRF/size/waypoint bounds + polyline check)
 * and ALWAYS appends an immutable audit event into `coride_audit_events` (`autoAcceptAllowed: false`).
 */
export async function fetchVerifyOsrmAndAudit(
  store: SemiVirtualCorideStore,
  params: AuditedServerOsrmFetchParams,
): Promise<AuditedServerOsrmFetchResult> {
  const res = await fetchAndVerifyOsrmRouteSafely(params.osrmFetch);
  const auditEvent = store.recordAuditEvent({
    actorId: params.actorId,
    actionType: res.check.auditEvent.actionType,
    entityType: 'coride_trip',
    entityId: params.tripId,
    outcome: res.check.outcome,
    payload: {
      reason: res.check.reason,
      verified: res.check.verified,
      urlRejectedReason: res.urlRejectedReason ?? null,
      autoAcceptAllowed: false,
      distanceMeters: res.check.distanceMeters ?? null,
      durationSeconds: res.check.durationSeconds ?? null,
      detourRatio: res.check.detourRatio ?? null,
      headingDeltaDegrees: res.check.headingDeltaDegrees ?? null,
      llmUsed: false,
      platformCommissionPercent: 0,
      doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
    },
  });

  return Object.freeze({
    check: res.check,
    polyline: res.polyline,
    ...(res.urlRejectedReason ? { urlRejectedReason: res.urlRejectedReason } : {}),
    auditEvent,
    autoAcceptAllowed: false as const,
    llmUsed: false as const,
    platformCommissionPercent: 0 as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

function collectPreconditionFailures(params: ActiveSessionOsrmDecisionParams): string[] {
  const { trip, captainState, mutualConsent, candidate } = params;
  const failures: string[] = [];

  if (
    !mutualConsent ||
    mutualConsent.status !== 'MUTUALLY_CONSENTED_NON_BINDING' ||
    !mutualConsent.riderInitiatedSelection ||
    !mutualConsent.captainAutonomousAcceptance ||
    mutualConsent.captainId !== trip.captainId ||
    mutualConsent.riderId === trip.captainId
  ) {
    failures.push('MUTUAL_CONSENT_NOT_CONFIRMED');
  }
  if ((trip.status !== 'OPEN' && trip.status !== 'ACTIVE') || trip.isPrivateOffplatform) {
    failures.push('MASTER_TRIP_NOT_ELIGIBLE');
  }
  if (!Number.isInteger(trip.availablePassengerSeats) || trip.availablePassengerSeats <= 0) {
    failures.push('NO_AVAILABLE_SEATS_SCAN_CLOSED');
  } else if (!Number.isInteger(candidate.requestedSeats) || candidate.requestedSeats < 1 || candidate.requestedSeats > trip.availablePassengerSeats) {
    failures.push('INSUFFICIENT_SEATS');
  }
  if (
    !captainState ||
    captainState.captainId !== trip.captainId ||
    captainState.isPrivateOffplatform ||
    captainState.vehicleState === 'OFFLINE_PRIVATE_TRIP' ||
    captainState.vehicleState === 'COMPLETED'
  ) {
    failures.push('CAPTAIN_NOT_IN_ACTIVE_SYNC_STATE');
  }
  const r = trip.route;
  const routeGeoValid =
    isValidGeoCoordinate(r.originLat, r.originLng) &&
    isValidGeoCoordinate(r.destinationLat, r.destinationLng) &&
    isValidCorideH3Cell(r.originH3) &&
    isValidCorideH3Cell(r.destinationH3) &&
    Array.isArray(r.corridorH3Cells) &&
    r.corridorH3Cells.length > 0 &&
    Boolean(r.polyline.trim()) &&
    computeCorideH3Cell(r.originLat, r.originLng) === r.originH3 &&
    computeCorideH3Cell(r.destinationLat, r.destinationLng) === r.destinationH3;
  if (!routeGeoValid) {
    failures.push('TRIP_ROUTE_COORDINATES_NOT_CONFIRMED');
  }
  const corridorSet = new Set(Array.isArray(r.corridorH3Cells) ? r.corridorH3Cells : []);
  if (
    !isValidGeoCoordinate(candidate.pickupLat, candidate.pickupLng) ||
    !isValidGeoCoordinate(candidate.dropoffLat, candidate.dropoffLng) ||
    computeCorideH3Cell(candidate.pickupLat, candidate.pickupLng) !== candidate.pickupH3 ||
    computeCorideH3Cell(candidate.dropoffLat, candidate.dropoffLng) !== candidate.dropoffH3 ||
    !isCandidateWithinCorridorH3Set(corridorSet, candidate.pickupH3, candidate.dropoffH3)
  ) {
    failures.push('CANDIDATE_OUTSIDE_CONFIRMED_H3_CORRIDOR');
  }

  return failures;
}

/**
 * Unified Fail-Closed active-session decision pipeline (SYNC-CMD-06):
 * 1) Verifies bilateral consent, active trip/captain state, and confirmed route/H3 coordinates.
 * 2) Runs deterministic local geometric evaluation (early-stops without calling OSRM on failure).
 * 3) Runs guarded server OSRM road-network verification and records mandatory audit telemetry.
 */
export async function evaluateActiveSessionCandidateWithOsrm(
  store: SemiVirtualCorideStore,
  params: ActiveSessionOsrmDecisionParams,
): Promise<ActiveSessionOsrmDecisionResult> {
  const doctrine = buildCorideDoctrineEnvelope();
  const baseFlags = {
    autoAcceptAllowed: false as const,
    piiStripped: true as const,
    llmUsed: false as const,
    platformCommissionPercent: 0 as const,
    platformImposedDiscountPercent: 0 as const,
    platformImposedPenaltyAmount: 0 as const,
    doctrine,
  };

  const preFailures = collectPreconditionFailures(params);
  if (preFailures.length > 0) {
    const auditEvent = store.recordAuditEvent({
      actorId: params.trip.captainId,
      actionType: 'ACTIVE_SESSION_CANDIDATE_EVALUATION',
      entityType: 'coride_trip',
      entityId: params.trip.id,
      outcome: 'REJECTED_PRECONDITION',
      payload: {
        candidateId: params.candidate.candidateId,
        reasons: preFailures,
        osrmInvoked: false,
        autoAcceptAllowed: false,
        piiStripped: true,
        llmUsed: false,
        platformCommissionPercent: 0,
        doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
      },
    });
    return Object.freeze({
      ...baseFlags,
      eligible: false,
      stage: 'PRECONDITION_REJECTED' as const,
      reasons: Object.freeze(preFailures),
      localEvaluation: null,
      osrmResult: null,
      auditEvent,
      osrmInvoked: false,
    });
  }

  const localEvaluation = evaluateCandidateLocallyForCaptain({
    trip: params.trip,
    candidate: params.candidate,
    captainCurrentProgress: params.captainCurrentProgress,
    maxHeadingDeltaDegrees: params.maxHeadingDeltaDegrees,
    maxDetourMeters: params.maxDetourMeters,
  });

  if (!localEvaluation.eligible) {
    const auditEvent = store.recordAuditEvent({
      actorId: params.trip.captainId,
      actionType: 'ACTIVE_SESSION_CANDIDATE_EVALUATION',
      entityType: 'coride_trip',
      entityId: params.trip.id,
      outcome: 'REJECTED_LOCAL_GEOMETRY',
      payload: {
        candidateId: params.candidate.candidateId,
        reasons: localEvaluation.reasons,
        detourMeters: localEvaluation.detourMeters,
        headingDeltaDegrees: localEvaluation.headingDeltaDegrees,
        osrmInvoked: false,
        autoAcceptAllowed: false,
        piiStripped: true,
        llmUsed: false,
        platformCommissionPercent: 0,
        doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
      },
    });
    return Object.freeze({
      ...baseFlags,
      eligible: false,
      stage: 'LOCAL_GEOMETRY_REJECTED' as const,
      reasons: Object.freeze([...localEvaluation.reasons]),
      localEvaluation,
      osrmResult: null,
      auditEvent,
      osrmInvoked: false,
    });
  }

  const nowMs = params.nowMs ?? Date.now();
  const dedupKey = `${params.trip.id}|${params.trip.route.routeSignature ?? params.trip.route.polyline}|${params.candidate.candidateId}|${params.candidate.pickupH3}|${params.candidate.dropoffH3}`;
  const cached = params.dedupCache?.get(dedupKey);
  if (cached && cached.expiresAtMs > nowMs) {
    const ok = cached.result.check.verified;
    return Object.freeze({
      ...baseFlags, eligible: ok,
      stage: ok ? ('VERIFIED_MANUAL_DECISION_REQUIRED' as const) : ('OSRM_REJECTED' as const),
      reasons: Object.freeze(ok ? [] : [cached.result.urlRejectedReason ?? cached.result.check.reason]),
      localEvaluation, osrmResult: cached.result, auditEvent: cached.result.auditEvent, osrmInvoked: false,
    });
  }

  const osrmResult = await fetchVerifyOsrmAndAudit(store, {
    actorId: params.trip.captainId, tripId: params.trip.id,
    osrmFetch: {
      ...params.osrmConfig,
      origin: { lat: params.trip.route.originLat, lng: params.trip.route.originLng },
      waypoints: [
        { lat: params.candidate.pickupLat, lng: params.candidate.pickupLng },
        { lat: params.candidate.dropoffLat, lng: params.candidate.dropoffLng },
      ],
      destination: { lat: params.trip.route.destinationLat, lng: params.trip.route.destinationLng },
      baselineDistanceMeters: params.trip.route.distanceMeters,
      expectedHeadingDegrees: params.trip.route.headingDegrees,
      maxHeadingDeltaDegrees: params.osrmConfig.maxHeadingDeltaDegrees ?? params.maxHeadingDeltaDegrees,
    },
  });

  if (params.dedupCache) {
    const ttlMs = Math.min(120_000, Math.max(5_000, params.dedupTtlMs ?? 45_000));
    if (params.dedupCache.size >= 64) {
      const oldestKey = params.dedupCache.keys().next().value;
      if (oldestKey !== undefined) params.dedupCache.delete(oldestKey);
    }
    params.dedupCache.set(dedupKey, { expiresAtMs: nowMs + ttlMs, result: osrmResult });
  }

  const verified = osrmResult.check.verified;
  const reasons = verified ? [] : [osrmResult.urlRejectedReason ?? osrmResult.check.reason];
  return Object.freeze({
    ...baseFlags, eligible: verified,
    stage: verified ? ('VERIFIED_MANUAL_DECISION_REQUIRED' as const) : ('OSRM_REJECTED' as const),
    reasons: Object.freeze(reasons),
    localEvaluation, osrmResult, auditEvent: osrmResult.auditEvent, osrmInvoked: true,
  });
}

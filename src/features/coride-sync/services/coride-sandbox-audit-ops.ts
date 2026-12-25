import type {
  CorideAuditEventRecord,
  ManualShortTripJoinDecision,
  OsrmCheckInput,
  OsrmCheckResult,
} from '../types';
import type {
  PrivateTripRecoveryDecision,
  PrivateTripRecoveryInput,
  TripEndTimerDecision,
  TripEndTimerInput,
} from '../phase4-types';
import {
  evaluateOfflinePrivateTripRecovery,
  evaluateTripEndTimerPopup,
} from './coride-operational-controls';
import {
  evaluateManualShortTripJoinFromTripGeometry,
  verifyRouteViaOsrmSafely,
} from './osrm-and-manual-join';
import { CORIDE_SOVEREIGN_DOCTRINE_VERSION } from './coride-sovereign-doctrine';
import type { SemiVirtualCorideStore } from './semi-virtual-store';

export interface AuditedOsrmVerificationParams {
  actorId: string | null;
  tripId: string;
  osrmInput: OsrmCheckInput;
}

export interface AuditedOsrmVerificationResult {
  check: OsrmCheckResult;
  auditEvent: CorideAuditEventRecord;
}

/**
 * Verifies road-network route via OSRM safely and ALWAYS appends the outcome & reason
 * to `coride_audit_events` inside the isolated sandbox store (`autoAcceptAllowed` is always `false`).
 */
export function verifyOsrmAndAudit(
  store: SemiVirtualCorideStore,
  params: AuditedOsrmVerificationParams,
): AuditedOsrmVerificationResult {
  const check = verifyRouteViaOsrmSafely(params.osrmInput);
  const auditEvent = store.recordAuditEvent({
    actorId: params.actorId,
    actionType: check.auditEvent.actionType,
    entityType: 'coride_trip',
    entityId: params.tripId,
    outcome: check.outcome,
    payload: {
      reason: check.reason,
      verified: check.verified,
      autoAcceptAllowed: false,
      distanceMeters: check.distanceMeters ?? null,
      durationSeconds: check.durationSeconds ?? null,
      detourRatio: check.detourRatio ?? null,
      headingDeltaDegrees: check.headingDeltaDegrees ?? null,
    },
  });
  return { check, auditEvent };
}

export interface AtomicManualShortTripJoinInput {
  captainId: string;
  tripId: string;
  passengerRequestId: string;
  passengerId?: string;
  passengerLat: number;
  passengerLng: number;
  passengerH3: string;
  passengerHeadingDegrees: number;
  dropoffLat?: number;
  dropoffLng?: number;
  captainCurrentProgress?: number;
  passengerConsentRecorded: boolean;
  captainAcknowledgmentRecorded: boolean;
  activatedAt: string;
  idempotencyKey: string;
}

export type AtomicManualShortTripJoinOutcome =
  | { ok: true; idempotentReplay: boolean; platformImposedDiscountPercent: 0; autoSyncAllowed: false; reservationId: string; remainingSeats: number; decision: ManualShortTripJoinDecision; auditEvent: CorideAuditEventRecord }
  | { ok: false; code: string; failedConditions: string[]; platformImposedDiscountPercent: 0; autoSyncAllowed: false; auditEvent: CorideAuditEventRecord };

interface ManualShortTripJoinLedgerEntry {
  captainId: string; tripId: string; passengerRequestId: string; passengerId?: string;
  passengerH3: string; result: Extract<AtomicManualShortTripJoinOutcome, { ok: true }>;
}

export class ManualShortTripJoinIdempotencyLedger {
  private readonly entries = new Map<string, ManualShortTripJoinLedgerEntry & { recordedAtMs: number }>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  constructor(options: { maxEntries?: number; ttlMs?: number } = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 1000));
    this.ttlMs = Math.max(1, Math.floor(options.ttlMs ?? 72 * 60 * 60 * 1000));
  }
  get(key: string, nowMs = Date.now()): ManualShortTripJoinLedgerEntry | undefined {
    const found = this.entries.get(key);
    if (!found) return undefined;
    if (nowMs - found.recordedAtMs > this.ttlMs) { this.entries.delete(key); return undefined; }
    return found;
  }
  set(key: string, value: ManualShortTripJoinLedgerEntry, nowMs = Date.now()) {
    for (const [k, v] of this.entries) { if (nowMs - v.recordedAtMs > this.ttlMs) this.entries.delete(k); }
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { ...value, recordedAtMs: nowMs });
  }
  get size(): number { return this.entries.size; }
}

/**
 * Executes Manual Short-Trip Join (150m rule) atomically in the semi-virtual sandbox:
 * - Enforces Idempotency-Key captain/trip/request/payload ownership, captain state & user_blocks parity.
 * - Derives trip activity, corridor reference, metric distance <= 150m, and forward direction from authoritative trip geometry.
 * - Enforces BOTH passenger consent AND captain acknowledgment (`&&`) + exact H3 match + 0% system discounts.
 */
export function executeManualShortTripJoinAtomic(
  store: SemiVirtualCorideStore,
  ledger: ManualShortTripJoinIdempotencyLedger,
  input: AtomicManualShortTripJoinInput,
): AtomicManualShortTripJoinOutcome {
  const rejectJoin = (
    code: string,
    failedConditions: string[] = [code],
    entityId = input.tripId,
    extra: Record<string, unknown> = {},
  ): Extract<AtomicManualShortTripJoinOutcome, { ok: false }> => {
    const auditEvent = store.recordAuditEvent({
      actorId: input.captainId,
      actionType: 'MANUAL_SHORT_TRIP_JOIN_150M',
      entityType: 'coride_trip',
      entityId,
      outcome: `REJECTED_${code}`,
      payload: {
        passengerRequestId: input.passengerRequestId, ...extra, autoSyncAllowed: false, platformImposedDiscountPercent: 0,
        platformCommissionPercent: 0, penalizesUsers: false, intervenesInDisputes: false, doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
      },
    });
    return { ok: false, code, failedConditions, platformImposedDiscountPercent: 0, autoSyncAllowed: false, auditEvent };
  };

  const key = input.idempotencyKey.trim();
  const cached = key ? ledger.get(key) : undefined;
  if (cached) {
    if (
      cached.captainId !== input.captainId ||
      cached.tripId !== input.tripId ||
      cached.passengerRequestId !== input.passengerRequestId
    ) {
      return rejectJoin('IDEMPOTENCY_KEY_CONFLICT');
    }
    if (cached.passengerH3 !== input.passengerH3 || (cached.passengerId ?? null) !== (input.passengerId ?? null)) {
      return rejectJoin('IDEMPOTENCY_PAYLOAD_MISMATCH');
    }
    return { ...cached.result, idempotentReplay: true };
  }

  const trip = store.getTrip(input.tripId);
  if (!trip || trip.captainId !== input.captainId) {
    return rejectJoin(!trip ? 'TRIP_NOT_FOUND' : 'UNAUTHORIZED_CAPTAIN', undefined, input.tripId, {
      activatedAt: input.activatedAt,
    });
  }

  const capState = store.getCaptainState(input.captainId);
  if (
    !capState ||
    capState.isPrivateOffplatform ||
    capState.vehicleState === 'OFFLINE_PRIVATE_TRIP' ||
    capState.vehicleState === 'COMPLETED'
  ) {
    return rejectJoin('MASTER_TRIP_NOT_ACTIVE', ['MASTER_TRIP_NOT_ACTIVE'], trip.id, {
      activatedAt: input.activatedAt,
    });
  }

  if (trip.availablePassengerSeats < 1) {
    return rejectJoin('INSUFFICIENT_SEATS', ['INSUFFICIENT_SEATS'], trip.id, {
      activatedAt: input.activatedAt,
    });
  }

  const effectivePassengerId = (input.passengerId ?? input.passengerRequestId).trim();
  if (effectivePassengerId) {
    if (effectivePassengerId === input.captainId) {
      return rejectJoin('SELF_RESERVATION_FORBIDDEN', ['SELF_RESERVATION_FORBIDDEN'], trip.id, { passengerId: effectivePassengerId });
    }
    if (store.isBlockedPair(input.captainId, effectivePassengerId)) {
      return rejectJoin('BLOCKED_PAIR', ['BLOCKED_PAIR'], trip.id, { passengerId: effectivePassengerId });
    }
  }

  const decision = evaluateManualShortTripJoinFromTripGeometry({
    trip,
    passengerRequestId: input.passengerRequestId,
    passengerLat: input.passengerLat,
    passengerLng: input.passengerLng,
    passengerH3: input.passengerH3,
    passengerHeadingDegrees: input.passengerHeadingDegrees,
    dropoffLat: input.dropoffLat,
    dropoffLng: input.dropoffLng,
    captainCurrentProgress: input.captainCurrentProgress,
    passengerConsentRecorded: input.passengerConsentRecorded,
    captainAcknowledgmentRecorded: input.captainAcknowledgmentRecorded,
    activatedAt: input.activatedAt,
    idempotencyKey: input.idempotencyKey,
  });

  if (!decision.allowed) {
    const code = decision.failedConditions[0] ?? 'MANUAL_SHORT_TRIP_JOIN_REJECTED';
    return rejectJoin(code, decision.failedConditions, trip.id, {
      passengerLat: input.passengerLat,
      passengerLng: input.passengerLng,
      passengerH3: input.passengerH3,
      measuredDistanceMeters: decision.measuredDistanceMeters ?? null,
      measuredHeadingDeltaDegrees: decision.measuredHeadingDeltaDegrees ?? null,
      failedConditions: decision.failedConditions,
      activatedAt: input.activatedAt,
    });
  }

  const seatCommit = store.commitManualJoinSeatAtomic({
    tripId: trip.id, captainId: input.captainId, passengerId: effectivePassengerId,
    passengerRequestId: input.passengerRequestId, activatedAt: input.activatedAt, idempotencyKey: key,
    passengerLat: input.passengerLat, passengerLng: input.passengerLng, passengerH3: input.passengerH3,
  });
  if (!seatCommit.ok) {
    return rejectJoin(seatCommit.code, [seatCommit.code], trip.id, { passengerId: input.passengerId ?? null, activatedAt: input.activatedAt });
  }

  const auditEvent = store.recordAuditEvent({
    actorId: input.captainId, actionType: 'MANUAL_SHORT_TRIP_JOIN_150M', entityType: 'coride_trip', entityId: trip.id, outcome: 'ACTIVATED',
    payload: {
      reservationId: seatCommit.reservationId, remainingSeats: seatCommit.remainingSeats,
      passengerRequestId: input.passengerRequestId, passengerId: input.passengerId ?? null,
      passengerLat: input.passengerLat, passengerLng: input.passengerLng, passengerH3: input.passengerH3,
      measuredDistanceMeters: decision.measuredDistanceMeters ?? null, measuredHeadingDeltaDegrees: decision.measuredHeadingDeltaDegrees ?? null,
      activatedAt: input.activatedAt, idempotencyKey: key, autoSyncAllowed: false, platformImposedDiscountPercent: 0, platformCommissionPercent: 0,
      penalizesUsers: false, intervenesInDisputes: false, doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
    },
  });

  const committed: Extract<AtomicManualShortTripJoinOutcome, { ok: true }> = {
    ok: true, idempotentReplay: false, platformImposedDiscountPercent: 0, autoSyncAllowed: false,
    reservationId: seatCommit.reservationId, remainingSeats: seatCommit.remainingSeats, decision, auditEvent,
  };
  ledger.set(key, {
    captainId: input.captainId, tripId: trip.id, passengerRequestId: input.passengerRequestId,
    passengerId: input.passengerId, passengerH3: input.passengerH3, result: committed,
  });
  return committed;
}

/**
 * Evaluates OFFLINE_PRIVATE_TRIP recovery on reconnect/session-reopen and ALWAYS appends
 * an immutable audit event to `coride_audit_events` in the semi-virtual sandbox store.
 */
export function recordOfflinePrivateTripRecoveryAudit(
  store: SemiVirtualCorideStore,
  input: PrivateTripRecoveryInput,
): { decision: PrivateTripRecoveryDecision; auditEvent: CorideAuditEventRecord } {
  const decision = evaluateOfflinePrivateTripRecovery(input);
  const auditEvent = store.recordAuditEvent({
    actorId: input.captainId,
    actionType: decision.auditActionType,
    entityType: 'coride_captain_state',
    entityId: input.captainId,
    outcome: decision.auditOutcome,
    payload: {
      trigger: input.trigger,
      previousState: input.currentState,
      nextState: decision.nextState,
      confirmation: input.confirmation,
      suspensionHoldActive: decision.suspensionHoldActive,
      canReturnAvailable: decision.canReturnAvailable,
      autoCancelled: false,
      autoEnded: false,
      autoReturnedToRadar: false,
      recordedAt: input.recordedAt,
      reason: decision.reason,
      platformCommissionPercent: 0,
      penalizesUsers: false,
      doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
    },
  });
  return { decision, auditEvent };
}

/**
 * Evaluates the 10-minute coordinate-derived end-trip timer popup and appends the non-forced
 * verification outcome to `coride_audit_events` (`silentForcedTermination: false`, `otherPassengersEnded: false`).
 */
export function recordTripEndTimerAudit(
  store: SemiVirtualCorideStore,
  params: { actorId: string | null; timerInput: TripEndTimerInput },
): { decision: TripEndTimerDecision; auditEvent: CorideAuditEventRecord } {
  const decision = evaluateTripEndTimerPopup(params.timerInput);
  const auditEvent = store.recordAuditEvent({
    actorId: params.actorId,
    actionType: decision.auditActionType,
    entityType: 'coride_trip',
    entityId: params.timerInput.tripId,
    outcome: decision.auditOutcome,
    payload: {
      requestId: decision.requestId,
      elapsedMs: decision.elapsedMs,
      thresholdMinutes: decision.thresholdMinutes,
      chimeEnabled: decision.chimeEnabled,
      showEndTripPopup: decision.showEndTripPopup,
      deliveryChannel: decision.deliveryChannel,
      silentForcedTermination: false,
      otherPassengersEnded: false,
      platformImposedDiscountPercent: 0,
      platformImposedPenaltyAmount: 0,
      platformCommissionPercent: 0,
      penalizesUsers: false,
      intervenesInDisputes: false,
      doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
      coordinateH3Cell: params.timerInput.coordinateH3Cell ?? null,
      reason: decision.reason,
    },
  });
  return { decision, auditEvent };
}

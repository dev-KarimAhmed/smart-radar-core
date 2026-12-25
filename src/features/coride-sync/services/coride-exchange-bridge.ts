import {
  CORIDE_SCHEDULED_MAX_HOURS,
  CORIDE_SCHEDULED_MIN_HOURS,
  type CaptainVehicleState,
} from '../types';
import type { AutonomousMutualConsentRecord } from './coride-ad-exchange';
import {
  buildNeutralPendingClosureAuditEvent,
  isValidAtomicSequence,
  isValidRiderAtomicId,
  resolvePendingCaptainConsentsOptionB,
  type NeutralPendingClosureAuditEvent,
  type PendingCaptainOfferLink,
  type PendingOfferResolutionDecision,
  type RiderAtomicReference,
  type RiderRequestSpatiotemporalSnapshot,
} from './coride-rider-atomic-tracker';
import {
  validateAndFreezeSharedDiscountMatrix,
  type SharedRideDiscountMatrix,
} from './coride-seat-capacity-and-matrix';
import { buildCorideDoctrineEnvelope, type CorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { evaluateVehicleStateTransition } from './phase4-state-and-schedule';
import { containsForbiddenClientPricingKey, isCompleteConsentSnapshot } from './strict-payload-guard';

export type CorideServerOperationMode =
  | 'PRIVATE_EXISTING_SYSTEM'
  | 'INSTANT_CO_RIDE_SYNC'
  | 'SCHEDULED_SYNC_POOL';

export interface ClassifyCorideOperationModeInput {
  requestedPath: 'PRIVATE_TRIP' | 'SHARED_OR_SYNC';
  desiredDepartureAt?: string | null;
  nowMs?: number;
  isShortTrip?: boolean;
  captainVehicleState?: CaptainVehicleState | null;
}

export type ClassifyCorideOperationModeResult =
  | { allowed: true; mode: CorideServerOperationMode; handledByCorideSync: boolean; reason: string }
  | { allowed: false; reason: string };

/**
 * Deterministic zero-LLM classifier separating private, instant co-ride, and 6-72h scheduled sync.
 * Browser-safe so client contracts never import server HTTP route handlers (RC-CORIDE-05).
 */
export function classifyCorideOperationMode(
  input: ClassifyCorideOperationModeInput,
): ClassifyCorideOperationModeResult {
  if (input.requestedPath === 'PRIVATE_TRIP') {
    return {
      allowed: true,
      mode: 'PRIVATE_EXISTING_SYSTEM',
      handledByCorideSync: false,
      reason: 'PRIVATE_TRIP_ISOLATED_OUTSIDE_CORIDE_SYNC',
    };
  }
  if (input.captainVehicleState === 'OFFLINE_PRIVATE_TRIP' || input.captainVehicleState === 'COMPLETED') {
    return { allowed: false, reason: 'CAPTAIN_NOT_AVAILABLE_FOR_SYNC' };
  }
  const departureRaw = typeof input.desiredDepartureAt === 'string' ? input.desiredDepartureAt.trim() : '';
  if (departureRaw) {
    const depMs = Date.parse(departureRaw);
    if (!Number.isFinite(depMs)) return { allowed: false, reason: 'INVALID_DESIRED_DEPARTURE_AT' };
    const leadHours = (depMs - (input.nowMs ?? Date.now())) / 3_600_000;
    if (leadHours >= CORIDE_SCHEDULED_MIN_HOURS && leadHours <= CORIDE_SCHEDULED_MAX_HOURS) {
      return {
        allowed: true,
        mode: 'SCHEDULED_SYNC_POOL',
        handledByCorideSync: true,
        reason: 'SCHEDULED_SYNC_6_TO_72H_WINDOW',
      };
    }
    return { allowed: false, reason: 'OUTSIDE_SCHEDULED_SYNC_WINDOW_6_TO_72H' };
  }
  if (input.isShortTrip) {
    return { allowed: false, reason: 'SHORT_TRIP_MANUAL_JOIN_ONLY_AFTER_START' };
  }
  return {
    allowed: true,
    mode: 'INSTANT_CO_RIDE_SYNC',
    handledByCorideSync: true,
    reason: 'INSTANT_SHARED_SYNC_ELIGIBLE',
  };
}

export interface ExchangeConsentBridgeInput {
  tripId: string;
  passengerId: string;
  agreementVersion: string;
  baseFareBeforeDiscount: number;
  consentRecord: AutonomousMutualConsentRecord;
  atomicRef?: RiderAtomicReference | null;
}

export type ExchangeConsentBridgeResult =
  | {
      ok: true;
      consentSnapshot: Readonly<Record<string, unknown>>;
      riderAtomicId: string | null;
      riderAtomicSeq: number | null;
      adExchangeConsentId: string;
      doctrine: CorideDoctrineEnvelope;
    }
  | { ok: false; code: string };

/**
 * RC-CORIDE-03: Binds AutonomousMutualConsentRecord + RiderAtomicReference into a strict,
 * frozen reservation consent snapshot compatible with b11 SQL columns (0% neutrality, zero LLM).
 */
export function buildConsentSnapshotWithExchangeBridge(
  input: ExchangeConsentBridgeInput,
): ExchangeConsentBridgeResult {
  if (input.consentRecord.riderId !== input.passengerId) {
    return { ok: false, code: 'CONSENT_PASSENGER_MISMATCH' };
  }
  if (input.consentRecord.status !== 'MUTUALLY_CONSENTED_NON_BINDING') {
    return { ok: false, code: 'CONSENT_NOT_MUTUAL' };
  }
  if (!Number.isFinite(input.baseFareBeforeDiscount) || input.baseFareBeforeDiscount < 0) {
    return { ok: false, code: 'INVALID_BASE_FARE' };
  }

  let riderAtomicId: string | null = null;
  let riderAtomicSeq: number | null = null;
  if (input.atomicRef) {
    if (!isValidRiderAtomicId(input.atomicRef.riderAtomicId) || !isValidAtomicSequence(input.atomicRef.atomicSeq)) {
      return { ok: false, code: 'INVALID_RIDER_ATOMIC_REFERENCE' };
    }
    riderAtomicId = input.atomicRef.riderAtomicId;
    riderAtomicSeq = input.atomicRef.atomicSeq;
  } else if (input.consentRecord.riderAtomicId && isValidRiderAtomicId(input.consentRecord.riderAtomicId)) {
    riderAtomicId = input.consentRecord.riderAtomicId;
    riderAtomicSeq = isValidAtomicSequence(input.consentRecord.riderAtomicSeq)
      ? input.consentRecord.riderAtomicSeq
      : null;
  }

  const snapshot: Record<string, unknown> = {
    explicitlyConsented: true,
    agreementVersion: input.agreementVersion.trim(),
    consentRecordedAt: input.consentRecord.recordedAt,
    baseFareBeforeDiscount: input.baseFareBeforeDiscount,
    passengerId: input.passengerId,
    tripId: input.tripId,
    adExchangeConsentId: input.consentRecord.consentExchangeId,
    ...(riderAtomicId ? { riderAtomicId } : {}),
    ...(riderAtomicSeq !== null ? { riderAtomicSeq } : {}),
  };

  if (
    containsForbiddenClientPricingKey(snapshot) ||
    !isCompleteConsentSnapshot(snapshot, input.passengerId, input.tripId)
  ) {
    return { ok: false, code: 'INVALID_CONSENT_SNAPSHOT' };
  }

  return {
    ok: true,
    consentSnapshot: Object.freeze(snapshot),
    riderAtomicId,
    riderAtomicSeq,
    adExchangeConsentId: input.consentRecord.consentExchangeId,
    doctrine: buildCorideDoctrineEnvelope(),
  };
}

export interface SharedMatrixTripBindingResult {
  ok: true;
  sharedDiscountMatrix: SharedRideDiscountMatrix;
  doctrine: CorideDoctrineEnvelope;
}

/**
 * RC-CORIDE-03: Validates and freezes the captain's optional SxS shared discount matrix (0% default)
 * for persistence in coride_trips.shared_discount_matrix (b11.sql).
 */
export function buildTripSharedDiscountMatrixBinding(params: {
  passengerSeatCapacity: number;
  cells: readonly (readonly (number | null)[])[];
}): SharedMatrixTripBindingResult | { ok: false; code: string } {
  try {
    const frozen = validateAndFreezeSharedDiscountMatrix(params.cells, params.passengerSeatCapacity);
    return {
      ok: true,
      sharedDiscountMatrix: frozen,
      doctrine: buildCorideDoctrineEnvelope(),
    };
  } catch {
    return { ok: false, code: 'INVALID_SHARED_DISCOUNT_MATRIX' };
  }
}

export interface PrivateTripMutualExclusionInput {
  captainId: string;
  event: 'PRIVATE_TRIP_STARTED' | 'PRIVATE_TRIP_ENDED';
  currentCorideState: CaptainVehicleState;
  activeCorideReservationsCount: number;
  remainingBoardedCoridePassengers: number;
  captainConfirmedReadiness?: boolean;
}

export type PrivateTripMutualExclusionResult =
  | {
      allowed: true;
      targetRpc: 'public.coride_set_captain_state_atomic';
      rpcPayload: Readonly<{
        p_captain_id: string;
        p_target_state: CaptainVehicleState;
        p_active_trip_id: null;
        p_is_private_offplatform: boolean;
        p_captain_confirmed_readiness: boolean;
        p_captain_ended_private_trip: boolean;
      }>;
      reason: string;
    }
  | { allowed: false; reason: string };

/**
 * RC-CORIDE-06: Pure deterministic mutual-exclusion bridge payload builder for human Staging wiring.
 * Synchronizes existing private-trip transitions with coride_captain_states without touching private-trip code.
 */
export function buildPrivateTripMutualExclusionTransition(
  input: PrivateTripMutualExclusionInput,
): PrivateTripMutualExclusionResult {
  const targetState: CaptainVehicleState =
    input.event === 'PRIVATE_TRIP_STARTED' ? 'OFFLINE_PRIVATE_TRIP' : 'AVAILABLE';

  const decision = evaluateVehicleStateTransition({
    currentState: input.currentCorideState,
    targetState,
    activeReservationsCount: input.activeCorideReservationsCount,
    remainingBoardedPassengers: input.remainingBoardedCoridePassengers,
    captainConfirmedReadiness: input.captainConfirmedReadiness,
    captainExplicitlyEndedPrivateTrip: input.event === 'PRIVATE_TRIP_ENDED',
  });

  if (!decision.allowed) {
    return { allowed: false, reason: decision.reason };
  }

  return {
    allowed: true,
    targetRpc: 'public.coride_set_captain_state_atomic',
    rpcPayload: Object.freeze({
      p_captain_id: input.captainId,
      p_target_state: targetState,
      p_active_trip_id: null,
      p_is_private_offplatform: targetState === 'OFFLINE_PRIVATE_TRIP',
      p_captain_confirmed_readiness: Boolean(input.captainConfirmedReadiness),
      p_captain_ended_private_trip: input.event === 'PRIVATE_TRIP_ENDED',
    }),
    reason: decision.reason,
  };
}

export interface NeutralClosureAuditBatchInput {
  activeRequest: RiderRequestSpatiotemporalSnapshot;
  pendingOffers: readonly PendingCaptainOfferLink[];
  selectedCaptainId?: string;
  selectedAdId?: string;
  nowMs?: number;
  recordedAt?: string;
  offerTtlMs?: number;
  overlapBufferMs?: number;
}

export interface NeutralClosureAuditBatchResult {
  readonly decisions: readonly PendingOfferResolutionDecision[];
  readonly closedDecisions: readonly PendingOfferResolutionDecision[];
  readonly auditEvents: readonly NeutralPendingClosureAuditEvent[];
  readonly closedCount: number;
  readonly keptCount: number;
  readonly doctrine: CorideDoctrineEnvelope;
}

/**
 * F4-05 Option-B Bridge: Evaluates pending captain offers upon reservation commit and builds
 * an immutable PII-free batch of neutral technical closure audit events (0% penalty, zero LLM).
 */
export function resolveAndBuildNeutralClosureAuditBatch(
  input: NeutralClosureAuditBatchInput,
): NeutralClosureAuditBatchResult {
  const decisions = resolvePendingCaptainConsentsOptionB({
    activeRequest: input.activeRequest,
    pendingOffers: input.pendingOffers,
    selectedCaptainId: input.selectedCaptainId,
    selectedAdId: input.selectedAdId,
    nowMs: input.nowMs,
    offerTtlMs: input.offerTtlMs,
    overlapBufferMs: input.overlapBufferMs,
  });
  const recordedAt = input.recordedAt ?? new Date(input.nowMs ?? Date.now()).toISOString();
  const closedDecisions = Object.freeze(decisions.filter((d) => d.action === 'CLOSE_PENDING_NEUTRAL'));
  const auditEvents = Object.freeze(closedDecisions.map((d) => buildNeutralPendingClosureAuditEvent(d, recordedAt)));
  return Object.freeze({
    decisions,
    closedDecisions,
    auditEvents,
    closedCount: closedDecisions.length,
    keptCount: decisions.length - closedDecisions.length,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

export function buildScheduledReminderWindowRpcPayload(params: {
  workerId: string;
  batchLimit?: number;
}) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(params.batchLimit ?? 25)));
  const worker = params.workerId.trim() || 'coride-in-app-reminder-worker';
  return Object.freeze({
    targetRpc: 'public.coride_advance_scheduled_reminder_window_atomic' as const,
    deliveryChannel: 'IN_APP_ONLY' as const,
    externalNotificationCostMinor: 0 as const,
    rpcPayload: Object.freeze({ p_batch_limit: safeLimit, p_worker_id: worker }),
  });
}

export function buildTripEndTimerAuditRpcPayload(params: {
  captainId: string;
  tripId: string;
  passengerRequestId: string;
  elapsedMinutes: number;
  chimeTriggered: boolean;
  popupShown: boolean;
}) {
  return Object.freeze({
    targetRpc: 'public.coride_record_trip_end_timer_audit_atomic' as const,
    deliveryChannel: 'POPUP_MODAL_ONLY' as const,
    silentForcedTermination: false as const,
    rpcPayload: Object.freeze({
      p_captain_id: params.captainId,
      p_trip_id: params.tripId,
      p_passenger_request_id: params.passengerRequestId,
      p_elapsed_minutes: Math.max(0, Math.round(params.elapsedMinutes * 100) / 100),
      p_chime_triggered: Boolean(params.chimeTriggered),
      p_popup_shown: Boolean(params.popupShown),
    }),
  });
}


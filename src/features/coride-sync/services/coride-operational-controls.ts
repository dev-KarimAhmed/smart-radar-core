import {
  CORIDE_H3_INSTANT_RING_K,
  CORIDE_H3_RESOLUTION,
  CORIDE_MAX_SERVER_CANDIDATES,
  CORIDE_MIN_SERVER_CANDIDATES,
} from '../types';
import type {
  PrivateTripRecoveryDecision,
  PrivateTripRecoveryInput,
  TripEndTimerDecision,
  TripEndTimerInput,
  UiDeterministicOptionsResult,
} from '../phase4-types';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { evaluateVehicleStateTransition } from './phase4-state-and-schedule';

/** Maximum deterministic UI display options for departure/opportunity browsing (PII-free, non-binding). */
export const CORIDE_UI_MAX_DISPLAY_OPTIONS = 9 as const;

/** Mandatory 10-minute trip-end verification prompt threshold (non-forced popup modal). */
export const CORIDE_TRIP_END_PROMPT_MINUTES = 10 as const;
export const CORIDE_TRIP_END_PROMPT_MS = CORIDE_TRIP_END_PROMPT_MINUTES * 60 * 1000;

const CORIDE_PII_SANITIZE_MAX_DEPTH = 8 as const;

const FORBIDDEN_PRE_COMMIT_PII_KEYS = new Set<string>([
  'phone', 'phonenumber', 'mobile', 'mobilenumber', 'whatsapp', 'whatsappnumber', 'contact', 'contactphone', 'contactemail', 'email', 'emailaddress',
  'fullname', 'name', 'firstname', 'lastname', 'username', 'displayname', 'profilephoto',
  'ridername', 'passengername', 'captainname', 'riderphone', 'passengerphone', 'captainphone',
  'passengerid', 'requesterid', 'userid', 'nationalid', 'serialid', 'avatarurl', 'exactaddress', 'addresstext', 'homeaddress',
]);

function stripPreCommitPiiRecursive(value: unknown, depth = 0): unknown {
  if (depth > CORIDE_PII_SANITIZE_MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const cleaned = stripPreCommitPiiRecursive(item, depth + 1);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
      if (FORBIDDEN_PRE_COMMIT_PII_KEYS.has(normalizedKey)) continue;
      const cleanedVal = stripPreCommitPiiRecursive(entryVal, depth + 1);
      if (cleanedVal !== undefined) clean[key] = cleanedVal;
    }
    return clean;
  }
  return value;
}

/**
 * Enforces the resolved UI 9-options display ceiling vs. the 3-5 PII-free server batch invariant:
 * - Caps UI deterministic options at 9 maximum with recursive depth-bounded PII stripping (maxDepth=8, Fail-Closed).
 * - Strips camelCase, snake_case, and kebab-case PII keys while preserving non-PII candidateId / displaySequence.
 * - Zero LLM usage; never creates a confirmed booking, platform discount, or financial obligation.
 */
export function prepareUiDeterministicOptionsDisplay<T extends Record<string, unknown>>(
  rawOptions: readonly T[],
): UiDeterministicOptionsResult<T> {
  const sanitized = (Array.isArray(rawOptions) ? rawOptions : [])
    .filter((option) => option !== null && typeof option === 'object' && !Array.isArray(option))
    .slice(0, CORIDE_UI_MAX_DISPLAY_OPTIONS)
    .map((option) => (stripPreCommitPiiRecursive(option, 0) ?? {}) as T);

  return {
    options: sanitized,
    cappedCount: sanitized.length,
    maxUiDisplayOptions: CORIDE_UI_MAX_DISPLAY_OPTIONS,
    serverBatchRange: Object.freeze({
      min: CORIDE_MIN_SERVER_CANDIDATES,
      max: CORIDE_MAX_SERVER_CANDIDATES,
    }),
    piiStripped: true,
    llmUsed: false,
    createsConfirmedBooking: false,
    imposesFinancialObligation: false,
    platformImposedDiscountPercent: 0,
    doctrine: buildCorideDoctrineEnvelope(),
  };
}

/**
 * Verifies a server-side candidate batch strictly obeys the 3..5 PII-free ceiling (never > 5).
 */
export function assertServerBatchWithinConstitutionalBounds(candidateCount: number): {
  valid: boolean;
  withinTargetRange: boolean;
  maxAllowed: typeof CORIDE_MAX_SERVER_CANDIDATES;
  minTarget: typeof CORIDE_MIN_SERVER_CANDIDATES;
} {
  const isNonNegInt = Number.isInteger(candidateCount) && candidateCount >= 0;
  return {
    valid: isNonNegInt && candidateCount <= CORIDE_MAX_SERVER_CANDIDATES,
    withinTargetRange:
      isNonNegInt &&
      candidateCount >= CORIDE_MIN_SERVER_CANDIDATES &&
      candidateCount <= CORIDE_MAX_SERVER_CANDIDATES,
    maxAllowed: CORIDE_MAX_SERVER_CANDIDATES,
    minTarget: CORIDE_MIN_SERVER_CANDIDATES,
  };
}

/**
 * Declares the authoritative H3 Resolution 9 appearance & pre-filtering policy:
 * - Resolution 9 with k=1 ring on server; ring C (k=2) excluded in instant scan.
 * - H3 NEVER replaces actual route/detour/heading/OSRM verification; zero LLM.
 */
export function getCorideH3SpatialAppearancePolicy() {
  return Object.freeze({
    h3Resolution: CORIDE_H3_RESOLUTION,
    instantRingK: CORIDE_H3_INSTANT_RING_K,
    ringCExcludedInInstantScan: true as const,
    h3AloneReplacesOsrmOrGeometry: false as const,
    llmUsed: false as const,
    serverBatchMin: CORIDE_MIN_SERVER_CANDIDATES,
    serverBatchMax: CORIDE_MAX_SERVER_CANDIDATES,
    uiMaxDisplayOptions: CORIDE_UI_MAX_DISPLAY_OPTIONS,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/**
 * Deterministic operational recovery for disconnect / forgotten end of `OFFLINE_PRIVATE_TRIP`:
 * - Disconnect, reopen, or timeout NEVER auto-cancels, auto-ends, or auto-returns to radar/AVAILABLE.
 * - Keeps captain in operational verification hold until:
 *   (1) explicit `COMPLETED_OR_ENDED` confirmation,
 *   (2) zero active reservations, boarded passengers, or operational blockers, AND
 *   (3) explicit `captainConfirmedReadiness === true`.
 */
export function evaluateOfflinePrivateTripRecovery(
  input: PrivateTripRecoveryInput,
): PrivateTripRecoveryDecision {
  const baseFailClosed = {
    nextState: input.currentState,
    suspensionHoldActive: true,
    requiresExplicitConfirmationPrompt: true,
    canCreateNewTrip: false,
    canAcceptNewRequests: false,
    canReturnAvailable: false,
    autoCancelled: false as const,
    autoEnded: false as const,
    autoReturnedToRadar: false as const,
    platformImposedRestriction: false as const,
    penalizesUsers: false as const,
    auditActionType: 'OFFLINE_PRIVATE_TRIP_RECOVERY' as const,
    doctrine: buildCorideDoctrineEnvelope(),
  };

  if (
    !input.captainId.trim() ||
    !Number.isFinite(Date.parse(input.recordedAt)) ||
    !Number.isInteger(input.activeReservationsCount) ||
    input.activeReservationsCount < 0 ||
    !Number.isInteger(input.remainingBoardedPassengers) ||
    input.remainingBoardedPassengers < 0
  ) {
    return {
      ...baseFailClosed,
      auditOutcome: 'REJECTED_INVALID_RECOVERY_INPUT',
      reason: 'INVALID_RECOVERY_INPUT_FAIL_CLOSED',
    };
  }

  const hasBlockers =
    input.activeReservationsCount > 0 ||
    input.remainingBoardedPassengers > 0 ||
    Boolean(input.hasOperationalBlocker);

  if (input.currentState !== 'OFFLINE_PRIVATE_TRIP') {
    const canReturn =
      !hasBlockers &&
      input.captainConfirmedReadiness &&
      (input.currentState === 'AVAILABLE' ||
        evaluateVehicleStateTransition({
          currentState: input.currentState,
          targetState: 'AVAILABLE',
          activeReservationsCount: input.activeReservationsCount,
          remainingBoardedPassengers: input.remainingBoardedPassengers,
          captainConfirmedReadiness: input.captainConfirmedReadiness,
        }).allowed);

    return {
      ...baseFailClosed,
      nextState: canReturn ? 'AVAILABLE' : input.currentState,
      suspensionHoldActive: !canReturn,
      requiresExplicitConfirmationPrompt: !canReturn,
      canCreateNewTrip: canReturn,
      canAcceptNewRequests: canReturn,
      canReturnAvailable: canReturn,
      auditOutcome: canReturn ? 'VERIFIED_AVAILABLE' : 'OPERATIONAL_HOLD_PRESERVED',
      reason: canReturn ? 'NO_ACTIVE_BLOCKERS_AND_READINESS_CONFIRMED' : 'STATE_PRESERVED_PENDING_VERIFICATION',
    };
  }

  if (input.confirmation === 'PENDING_CONFIRMATION') {
    return {
      ...baseFailClosed,
      auditOutcome: 'SUSPENDED_AWAITING_EXPLICIT_CONFIRMATION',
      reason: 'REQUIRES_EXPLICIT_PRIVATE_TRIP_STATUS_CONFIRMATION',
    };
  }

  if (input.confirmation === 'STILL_ONGOING') {
    return {
      ...baseFailClosed,
      requiresExplicitConfirmationPrompt: false,
      auditOutcome: 'CONFIRMED_STILL_ONGOING',
      reason: 'PRIVATE_TRIP_STILL_IN_PROGRESS',
    };
  }

  if (hasBlockers && !input.voluntaryCaptainOverride) {
    return {
      ...baseFailClosed,
      requiresExplicitConfirmationPrompt: false,
      advisoryNotices: ['ACTIVE_AD_OR_LEG_ADVISORY_PRESENT'],
      auditOutcome: 'BLOCKED_BY_ACTIVE_OBLIGATIONS',
      reason: 'CANNOT_RETURN_AVAILABLE_WITH_ACTIVE_OBLIGATIONS_OR_BLOCKER',
    };
  }

  if (!input.captainConfirmedReadiness) {
    return {
      ...baseFailClosed,
      requiresExplicitConfirmationPrompt: false,
      auditOutcome: 'ENDED_AWAITING_READINESS_CONFIRMATION',
      reason: 'CAPTAIN_READINESS_CONFIRMATION_REQUIRED',
    };
  }

  const transition = evaluateVehicleStateTransition({
    currentState: 'OFFLINE_PRIVATE_TRIP',
    targetState: 'AVAILABLE',
    activeReservationsCount: input.voluntaryCaptainOverride ? 0 : input.activeReservationsCount,
    remainingBoardedPassengers: input.voluntaryCaptainOverride ? 0 : input.remainingBoardedPassengers,
    captainConfirmedReadiness: true,
    captainExplicitlyEndedPrivateTrip: true,
    voluntaryCaptainOverride: input.voluntaryCaptainOverride,
  });

  if (!transition.allowed) {
    return {
      ...baseFailClosed,
      auditOutcome: 'TRANSITION_DENIED_FAIL_CLOSED',
      reason: transition.reason,
    };
  }

  return {
    ...baseFailClosed,
    nextState: 'AVAILABLE',
    suspensionHoldActive: false,
    requiresExplicitConfirmationPrompt: false,
    canCreateNewTrip: true,
    canAcceptNewRequests: true,
    canReturnAvailable: true,
    auditOutcome: 'RECOVERED_TO_AVAILABLE_WITH_READINESS',
    reason: 'PRIVATE_TRIP_ENDED_AND_READINESS_CONFIRMED',
  };
}

/**
 * Evaluates the 10-minute coordinate-derived reference timer for End-Trip Popup verification:
 * - After >= 10 minutes past `deviceReferenceTimeMs` without recorded end: activates chime + Popup Modal.
 * - NEVER triggers silent forced termination, NEVER ends other passengers, and imposes 0% discounts/penalties.
 */
export function evaluateTripEndTimerPopup(input: TripEndTimerInput): TripEndTimerDecision {
  const base = {
    tripId: input.tripId,
    requestId: input.requestId,
    thresholdMinutes: CORIDE_TRIP_END_PROMPT_MINUTES,
    deliveryChannel: 'POPUP_MODAL_ONLY' as const,
    silentForcedTermination: false as const,
    otherPassengersEnded: false as const,
    platformImposedDiscountPercent: 0 as const,
    platformImposedPenaltyAmount: 0 as const,
    auditActionType: 'TRIP_END_10M_POPUP_CHECK' as const,
    doctrine: buildCorideDoctrineEnvelope(),
  };

  if (
    !input.tripId.trim() ||
    !input.requestId.trim() ||
    !Number.isFinite(input.deviceReferenceTimeMs) ||
    !Number.isFinite(input.currentTimeMs) ||
    input.currentTimeMs < input.deviceReferenceTimeMs
  ) {
    return {
      ...base,
      elapsedMs: 0,
      thresholdReached: false,
      chimeEnabled: false,
      showEndTripPopup: false,
      auditOutcome: 'INVALID_TIMESTAMP_FAIL_CLOSED',
      reason: 'INVALID_DEVICE_REFERENCE_OR_CURRENT_TIME',
    };
  }

  if (input.hasRecordedEnd) {
    return {
      ...base,
      elapsedMs: input.currentTimeMs - input.deviceReferenceTimeMs,
      thresholdReached: false,
      chimeEnabled: false,
      showEndTripPopup: false,
      auditOutcome: 'END_ALREADY_RECORDED',
      reason: 'LEG_END_ALREADY_RECORDED',
    };
  }

  const elapsedMs = input.currentTimeMs - input.deviceReferenceTimeMs;
  if (elapsedMs >= CORIDE_TRIP_END_PROMPT_MS) {
    return {
      ...base,
      elapsedMs,
      thresholdReached: true,
      chimeEnabled: true,
      showEndTripPopup: true,
      auditOutcome: 'PROMPT_USER_END_TRIP_POPUP',
      reason: 'ELAPSED_10_MINUTES_PROMPT_DIRECT_USER_CONFIRMATION',
    };
  }

  return {
    ...base,
    elapsedMs,
    thresholdReached: false,
    chimeEnabled: false,
    showEndTripPopup: false,
    auditOutcome: 'BELOW_10M_THRESHOLD',
    reason: 'WAIT_FOR_10_MINUTE_REFERENCE_THRESHOLD',
  };
}

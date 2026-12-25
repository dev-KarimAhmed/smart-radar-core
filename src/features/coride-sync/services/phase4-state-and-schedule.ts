import { CORIDE_SCHEDULED_MAX_HOURS, CORIDE_SCHEDULED_MIN_HOURS } from '../types';
import type {
  DisconnectPreservationDecision,
  IntakeStopDecision,
  IntakeStopInput,
  ScheduledPoolLifecycleDecision,
  ScheduledPoolStage,
  VehicleTransitionDecision,
  VehicleTransitionInput,
} from '../phase4-types';
import type { CaptainVehicleState } from '../types';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';

/**
 * Strict Vehicle & Off-Platform Private Trip State Machine:
 * AVAILABLE -> RESERVED -> ON_TRIP -> COMPLETED -> AVAILABLE
 * Independent state: OFFLINE_PRIVATE_TRIP (removes captain from search until explicitly ended).
 */
export function evaluateVehicleStateTransition(
  input: VehicleTransitionInput,
): VehicleTransitionDecision {
  const {
    currentState,
    targetState,
    activeReservationsCount,
    remainingBoardedPassengers,
    captainConfirmedReadiness,
    captainExplicitlyEndedPrivateTrip,
  } = input;

  if (
    !Number.isInteger(activeReservationsCount) ||
    activeReservationsCount < 0 ||
    !Number.isInteger(remainingBoardedPassengers) ||
    remainingBoardedPassengers < 0
  ) {
    return { allowed: false, nextState: currentState, reason: 'INVALID_PASSENGER_COUNTS' };
  }

  if (currentState === targetState) {
    return { allowed: true, nextState: currentState, reason: 'NO_OP_SAME_STATE' };
  }

  if (input.voluntaryCaptainOverride && (targetState === 'AVAILABLE' || targetState === 'OFFLINE_PRIVATE_TRIP')) {
    if (remainingBoardedPassengers > 0) {
      return { allowed: false, nextState: currentState, reason: 'BOARDED_PASSENGERS_MUST_DROPOFF_FIRST' };
    }
    return { allowed: true, nextState: targetState, reason: 'CAPTAIN_VOLUNTARY_AD_STATUS_UPDATE' };
  }

  switch (currentState) {
    case 'AVAILABLE':
      if (targetState === 'RESERVED' || targetState === 'OFFLINE_PRIVATE_TRIP') {
        return { allowed: true, nextState: targetState, reason: 'VALID_TRANSITION' };
      }
      return { allowed: false, nextState: currentState, reason: 'INVALID_FROM_AVAILABLE' };

    case 'RESERVED':
      if (targetState === 'ON_TRIP') {
        if (activeReservationsCount > 0 || remainingBoardedPassengers > 0) {
          return { allowed: true, nextState: 'ON_TRIP', reason: 'VALID_TRANSITION' };
        }
        return { allowed: false, nextState: currentState, reason: 'NO_ACTIVE_PASSENGERS_TO_START_TRIP' };
      }
      if ((targetState === 'AVAILABLE' || targetState === 'OFFLINE_PRIVATE_TRIP') && activeReservationsCount === 0) {
        return { allowed: true, nextState: targetState, reason: 'VALID_TRANSITION_NO_ACTIVE_RESERVATIONS' };
      }
      return { allowed: false, nextState: currentState, reason: 'ACTIVE_RESERVATIONS_PREVENT_TRANSITION' };

    case 'ON_TRIP':
      if (targetState === 'COMPLETED' && remainingBoardedPassengers === 0 && activeReservationsCount === 0) {
        return { allowed: true, nextState: 'COMPLETED', reason: 'ALL_PASSENGERS_DROPPED_OFF' };
      }
      return {
        allowed: false,
        nextState: currentState,
        reason: remainingBoardedPassengers > 0 ? 'MUST_DROP_OFF_ALL_PASSENGERS_FIRST' : 'ACTIVE_RESERVATIONS_STILL_PENDING',
      };

    case 'COMPLETED':
      if (
        targetState === 'AVAILABLE' &&
        activeReservationsCount === 0 &&
        remainingBoardedPassengers === 0 &&
        Boolean(captainConfirmedReadiness)
      ) {
        return { allowed: true, nextState: 'AVAILABLE', reason: 'CAPTAIN_CONFIRMED_READINESS' };
      }
      return { allowed: false, nextState: currentState, reason: 'READINESS_CONFIRMATION_REQUIRED' };

    case 'OFFLINE_PRIVATE_TRIP':
      if (targetState !== 'AVAILABLE') {
        return { allowed: false, nextState: currentState, reason: 'PRIVATE_TRIP_REQUIRES_EXPLICIT_END' };
      }
      if (!captainExplicitlyEndedPrivateTrip) {
        return { allowed: false, nextState: currentState, reason: 'PRIVATE_TRIP_REQUIRES_EXPLICIT_END' };
      }
      if (activeReservationsCount > 0 || remainingBoardedPassengers > 0) {
        return { allowed: false, nextState: currentState, reason: 'ACTIVE_OBLIGATIONS_PREVENT_TRANSITION' };
      }
      if (!captainConfirmedReadiness) {
        return { allowed: false, nextState: currentState, reason: 'READINESS_CONFIRMATION_REQUIRED' };
      }
      return { allowed: true, nextState: 'AVAILABLE', reason: 'CAPTAIN_EXPLICITLY_ENDED_PRIVATE_TRIP' };
  }
}

/**
 * Constitutional disconnect/timeout preservation guarantee (PEND-CORIDE-02):
 * Network drop or forgotten trip end NEVER auto-cancels, auto-completes, or returns captain to radar by timeout.
 */
export function preserveStateOnDisconnectOrTimeout(
  currentState: CaptainVehicleState,
): DisconnectPreservationDecision {
  return {
    preservedState: currentState,
    autoCancelled: false,
    autoCompleted: false,
    autoReturnedToRadar: false,
    requiresOperationalVerification: true,
  };
}

/**
 * Stops accepting NEW sync requests strictly on real operational conditions (CR-CORIDE-02).
 * Never mutates already confirmed reservations and never applies hardcoded 75% auto-cutoff (PEND-CORIDE-04).
 */
export function shouldStopAcceptingNewRequests(input: IntakeStopInput): IntakeStopDecision {
  const captainDeclaredReasons: string[] = [];
  const advisorySignals: string[] = [];
  if (typeof input.availableSeats !== 'number' || !Number.isFinite(input.availableSeats) || input.availableSeats <= 0) {
    captainDeclaredReasons.push('NO_AVAILABLE_SEATS');
  }
  if (input.tripClosedOrEnded) captainDeclaredReasons.push('TRIP_CLOSED_OR_ENDED');
  if (!input.hasSafeValidSegment) advisorySignals.push('NO_SAFE_VALID_SEGMENT');
  if (input.captainPausedIntake) captainDeclaredReasons.push('CAPTAIN_PAUSED_INTAKE');
  if (!input.routeFeasibilitySatisfied) advisorySignals.push('ROUTE_FEASIBILITY_NOT_MET');
  const reasons = [...captainDeclaredReasons, ...advisorySignals];

  return {
    stopAcceptingNewRequests: reasons.length > 0,
    reasons,
    captainDeclaredReasons,
    advisorySignals,
    platformImposedRestriction: false,
    existingReservationsUnaffected: true,
    hardcoded75PercentCutoffApplied: false,
    doctrine: buildCorideDoctrineEnvelope(),
  };
}

/**
 * Validates that a NEW scheduled pool request enters strictly within the 6..72 hour lead window.
 */
export function validateScheduledPoolEntryWindow(minutesUntilDeparture: number): boolean {
  if (!Number.isFinite(minutesUntilDeparture)) return false;
  const minMinutes = CORIDE_SCHEDULED_MIN_HOURS * 60;
  const maxMinutes = CORIDE_SCHEDULED_MAX_HOURS * 60;
  return minutesUntilDeparture >= minMinutes && minutesUntilDeparture <= maxMinutes;
}

/**
 * Resolves the exact constitutional stage of an ALREADY-POOLED scheduled request as departure approaches:
 * - > 90m and <= 72h (4320m):  POOL_COLLECTION_6_TO_72H (stays pooled, no premature rider confirm)
 * - 60m .. 90m (inclusive):    RIDER_CONFIRMATION_90_TO_60M
 * - 45m < t < 60m:             AWAITING_CAPTAIN_LOCK_WINDOW (post-rider-confirm handoff buffer)
 * - 30m .. 45m (inclusive):    CAPTAIN_LOCK_45_TO_30M
 * - 0m <= t < 30m:             READY_FOR_ACTUAL_DEPARTURE
 * - < 0m or > 4320m:           OUT_OF_WINDOW
 */
export function resolveScheduledWindowStage(
  minutesUntilDeparture: number,
): ScheduledPoolStage | 'OUT_OF_WINDOW' {
  const maxMinutes = CORIDE_SCHEDULED_MAX_HOURS * 60;
  if (!Number.isFinite(minutesUntilDeparture) || minutesUntilDeparture < 0 || minutesUntilDeparture > maxMinutes) {
    return 'OUT_OF_WINDOW';
  }
  if (minutesUntilDeparture < 30) {
    return 'READY_FOR_ACTUAL_DEPARTURE';
  }
  if (minutesUntilDeparture <= 45) {
    return 'CAPTAIN_LOCK_45_TO_30M';
  }
  if (minutesUntilDeparture < 60) {
    return 'AWAITING_CAPTAIN_LOCK_WINDOW';
  }
  if (minutesUntilDeparture <= 90) {
    return 'RIDER_CONFIRMATION_90_TO_60M';
  }
  return 'POOL_COLLECTION_6_TO_72H';
}

/**
 * Deterministic scheduled pool lifecycle evaluator (6-72h -> 90-60m rider confirm -> 45-30m captain lock -> departure).
 * Enforces: zero early captain freeze, pool presence != confirmed booking, pricing at actual departure, unified 72h purge.
 */
export function evaluateScheduledPoolTransition(params: {
  minutesUntilDeparture: number;
  riderConfirmed: boolean;
  captainLocked: boolean;
}): ScheduledPoolLifecycleDecision {
  const stage = resolveScheduledWindowStage(params.minutesUntilDeparture);
  const nonBindingBase = {
    freezeCaptainEarly: false as const,
    platformLocksCaptain: false as const,
    platformEnforcesCommitment: false as const,
    penalizesWithdrawal: false as const,
    intervenesInDisputes: false as const,
    subjectTo72hPurge: true as const,
    doctrine: buildCorideDoctrineEnvelope(),
  };

  if (stage === 'OUT_OF_WINDOW') {
    return {
      ...nonBindingBase,
      stage,
      nextPoolStatus: 'EXPIRED',
      createsConfirmedReservationYet: false,
      pricingComputedAtActualDeparture: false,
      reason: 'DEPARTURE_OUT_OF_WINDOW',
    };
  }

  if (stage === 'POOL_COLLECTION_6_TO_72H') {
    return {
      ...nonBindingBase,
      stage,
      nextPoolStatus: 'POOLED',
      createsConfirmedReservationYet: false,
      pricingComputedAtActualDeparture: false,
      reason: 'COLLECTING_WITHOUT_EARLY_CAPTAIN_FREEZE',
    };
  }

  if (stage === 'RIDER_CONFIRMATION_90_TO_60M') {
    return {
      ...nonBindingBase,
      stage,
      nextPoolStatus: 'RIDER_CONFIRM_WINDOW',
      createsConfirmedReservationYet: false,
      pricingComputedAtActualDeparture: false,
      reason: params.riderConfirmed ? 'RIDER_CONFIRMED_AWAITING_LOCK_WINDOW' : 'AWAITING_RIDER_CONFIRMATION',
    };
  }

  if (stage === 'AWAITING_CAPTAIN_LOCK_WINDOW') {
    if (!params.riderConfirmed) {
      return {
        ...nonBindingBase,
        stage,
        nextPoolStatus: 'EXPIRED',
        createsConfirmedReservationYet: false,
        pricingComputedAtActualDeparture: false,
        reason: 'RIDER_MISSED_60M_CONFIRMATION_CUTOFF',
      };
    }
    return {
      ...nonBindingBase,
      stage,
      nextPoolStatus: 'RIDER_CONFIRM_WINDOW',
      createsConfirmedReservationYet: false,
      pricingComputedAtActualDeparture: false,
      reason: 'RIDER_CONFIRMED_WAITING_FOR_45M_CAPTAIN_LOCK',
    };
  }

  if (stage === 'CAPTAIN_LOCK_45_TO_30M') {
    if (!params.riderConfirmed) {
      return {
        ...nonBindingBase,
        stage,
        nextPoolStatus: 'EXPIRED',
        createsConfirmedReservationYet: false,
        pricingComputedAtActualDeparture: false,
        reason: 'CANNOT_LOCK_CAPTAIN_WITHOUT_RIDER_CONFIRMATION',
      };
    }
    return {
      ...nonBindingBase,
      stage,
      nextPoolStatus: params.captainLocked ? 'CONFIRMED' : 'CAPTAIN_LOCK_WINDOW',
      createsConfirmedReservationYet: params.captainLocked,
      pricingComputedAtActualDeparture: false,
      reason: params.captainLocked ? 'CAPTAIN_LOCKED_AND_CONFIRMED' : 'AWAITING_CAPTAIN_LOCK',
    };
  }

  // READY_FOR_ACTUAL_DEPARTURE (0 <= t < 30m)
  const confirmed = params.riderConfirmed && params.captainLocked;
  return {
    ...nonBindingBase,
    stage,
    nextPoolStatus: confirmed ? 'CONFIRMED' : 'EXPIRED',
    createsConfirmedReservationYet: confirmed,
    pricingComputedAtActualDeparture: confirmed,
    reason: confirmed ? 'READY_FOR_ACTUAL_DEPARTURE_PRICING' : 'UNCONFIRMED_BEFORE_30M_CUTOFF',
  };
}

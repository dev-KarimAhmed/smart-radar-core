import { createBrowserSafeUuid } from '../browser-safe-utils';
import type {
  ActiveRidePassengerLeg, BoardingPopupRecipientFare, BoardingSequenceStep,
  BoardingStartEvaluation, DropoffContinuityDecision, FrozenAgreementSnapshot,
  PassengerConsentRecord, SovereignPricingRule, TripStartPopupTarget,
} from '../phase4-types';
import {
  computeDropoffMinorAwareFare, freezeRuleMinorUnitFields,
  resolveBoardingStepWithDropoffHistory, resolveFirstPassengerRequestId,
} from './coride-boarding-helpers';

function assertFiniteNonNegative(value: number, fieldName: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${fieldName} must be a finite non-negative number`);
  return value;
}

/** Freezes captain sovereign pricing & optional share discount in exact minor units (0% platform discount/penalty). */
export function freezeCaptainPricingSnapshot(params: {
  tripId: string;
  rule: SovereignPricingRule;
  agreementId?: string;
}): FrozenAgreementSnapshot {
  const { tripId, rule } = params;
  if (!tripId.trim()) throw new RangeError('tripId is required');
  if (!rule.captainId.trim()) throw new RangeError('rule.captainId is required');
  if (!rule.agreementVersion.trim()) throw new RangeError('rule.agreementVersion is required');
  if (!Number.isFinite(Date.parse(rule.frozenAt))) throw new RangeError('rule.frozenAt must be a valid ISO timestamp');

  assertFiniteNonNegative(rule.perKmRate, 'perKmRate');
  assertFiniteNonNegative(rule.perMinuteRate, 'perMinuteRate');
  assertFiniteNonNegative(rule.minimumFare, 'minimumFare');
  if (rule.shortTripMaxMeters !== null) assertFiniteNonNegative(rule.shortTripMaxMeters, 'shortTripMaxMeters');
  if (rule.optionalShareDiscountPercent !== null) {
    if (!Number.isFinite(rule.optionalShareDiscountPercent) || rule.optionalShareDiscountPercent < 0 || rule.optionalShareDiscountPercent > 100) {
      throw new RangeError('optionalShareDiscountPercent must be within [0..100] or null');
    }
  }
  const minorFields = freezeRuleMinorUnitFields(rule);
  const frozenRule: Readonly<SovereignPricingRule> = Object.freeze({
    ...rule,
    currencyCode: minorFields.currencyCode,
    minorUnitsPerMajor: minorFields.minorUnitsPerMajor,
  });
  return Object.freeze({
    agreementId: params.agreementId?.trim() || createBrowserSafeUuid(),
    tripId: tripId.trim(),
    rule: frozenRule,
    frozenAt: frozenRule.frozenAt,
    immutable: true as const,
    ...minorFields,
    agreementChannel: 'VERBAL_OFF_SYSTEM' as const,
    platformImposedDiscountPercent: 0 as const,
    platformImposedPenaltyAmount: 0 as const,
  });
}

export const DEFAULT_MINOR_UNITS_PER_MAJOR = 1000 as const;

function resolveMinorUnitsPerMajor(minorUnitsPerMajor: number = DEFAULT_MINOR_UNITS_PER_MAJOR): number {
  if (!Number.isInteger(minorUnitsPerMajor) || minorUnitsPerMajor < 1) {
    throw new RangeError('minorUnitsPerMajor must be a positive integer');
  }
  return minorUnitsPerMajor;
}

/**
 * Converts a non-negative major-currency amount into exact integer minor units (default: 1000 fils = 1 JOD).
 */
export function toMinorCurrencyUnits(
  majorAmount: number,
  minorUnitsPerMajor: number = DEFAULT_MINOR_UNITS_PER_MAJOR,
): number {
  const safe = assertFiniteNonNegative(majorAmount, 'majorAmount');
  const scale = resolveMinorUnitsPerMajor(minorUnitsPerMajor);
  return Math.round(safe * scale + Number.EPSILON);
}

/**
 * Converts integer minor currency units back to a clean decimal major-currency number.
 */
export function fromMinorCurrencyUnits(
  minorUnits: number,
  minorUnitsPerMajor: number = DEFAULT_MINOR_UNITS_PER_MAJOR,
): number {
  if (!Number.isInteger(minorUnits) || minorUnits < 0) {
    throw new RangeError('minorUnits must be a non-negative integer');
  }
  const scale = resolveMinorUnitsPerMajor(minorUnitsPerMajor);
  return minorUnits / scale;
}

/**
 * Calculates base trip fare strictly from saved route geometry & captain's sovereign pricing card
 * using exact integer minor-unit arithmetic (default 1000 minor units / JOD fils).
 * Shown pre-boarding WITHOUT discount; Passenger 1 pays 100% if no distinct second request joins.
 */
export function calculateBaseTripFare(params: {
  distanceMeters: number;
  durationSeconds: number;
  rule: Pick<SovereignPricingRule, 'perKmRate' | 'perMinuteRate' | 'minimumFare'>;
  minorUnitsPerMajor?: number;
}): number {
  const dist = assertFiniteNonNegative(params.distanceMeters, 'distanceMeters');
  const dur = assertFiniteNonNegative(params.durationSeconds, 'durationSeconds');
  const scale = resolveMinorUnitsPerMajor(params.minorUnitsPerMajor);

  const perKmMinor = toMinorCurrencyUnits(params.rule.perKmRate, scale);
  const perMinMinor = toMinorCurrencyUnits(params.rule.perMinuteRate, scale);
  const minFareMinor = toMinorCurrencyUnits(params.rule.minimumFare, scale);

  const distanceFareMinor = Math.round((dist * perKmMinor) / 1000);
  const durationFareMinor = Math.round((dur * perMinMinor) / 60);
  const finalMinor = Math.max(minFareMinor, distanceFareMinor + durationFareMinor);
  return fromMinorCurrencyUnits(finalMinor, scale);
}

/**
 * Applies the captain's OPTIONAL share discount ONLY when at least 2 distinct active requests share the ride.
 * Uses integer minor-unit arithmetic to eliminate floating-point rounding drift.
 * Never imposes any platform discount or unfunded captain deficit (CR-CORIDE-01).
 */
export function applyOptionalShareDiscount(params: {
  baseFare: number;
  optionalDiscountPercent: number | null;
  activeDistinctRequestsCount: number;
  minorUnitsPerMajor?: number;
}): number {
  const scale = resolveMinorUnitsPerMajor(params.minorUnitsPerMajor);
  const baseMinor = toMinorCurrencyUnits(params.baseFare, scale);
  const discount = params.optionalDiscountPercent ?? 0;
  if (params.activeDistinctRequestsCount < 2 || !Number.isFinite(discount) || discount <= 0) {
    return fromMinorCurrencyUnits(baseMinor, scale);
  }
  const boundedDiscountBps = Math.round(Math.min(Math.max(discount, 0), 100) * 100);
  const discountedMinor = Math.round((baseMinor * (10_000 - boundedDiscountBps)) / 10_000);
  return fromMinorCurrencyUnits(Math.max(0, discountedMinor), scale);
}

/** Reference log of pre-boarding base fare without discount (0%); boarding never enforces an electronic consent gate. */
export function recordPassengerConsent(params: {
  passengerId: string;
  tripId: string;
  agreementVersion: string;
  consentRecordedAt: string;
  explicitlyConsented: boolean;
  baseFareBeforeDiscount: number;
  minimumFare?: number;
  minorUnitsPerMajor?: number;
}): PassengerConsentRecord {
  if (!params.explicitlyConsented) throw new Error('EXPLICIT_PASSENGER_CONSENT_REQUIRED');
  if (!params.passengerId.trim() || !params.tripId.trim() || !params.agreementVersion.trim()) {
    throw new RangeError('passengerId, tripId, and agreementVersion are required');
  }
  if (!Number.isFinite(Date.parse(params.consentRecordedAt))) {
    throw new RangeError('consentRecordedAt must be a valid ISO timestamp');
  }
  const scale = resolveMinorUnitsPerMajor(params.minorUnitsPerMajor);
  const baseMinor = toMinorCurrencyUnits(params.baseFareBeforeDiscount, scale);
  if (params.minimumFare !== undefined && baseMinor < toMinorCurrencyUnits(params.minimumFare, scale)) {
    throw new Error('INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM');
  }
  return Object.freeze({
    passengerId: params.passengerId.trim(),
    tripId: params.tripId.trim(),
    agreementVersion: params.agreementVersion.trim(),
    consentRecordedAt: params.consentRecordedAt,
    explicitlyConsented: true as const,
    baseFareBeforeDiscount: fromMinorCurrencyUnits(baseMinor, scale),
    baseFareBeforeDiscountMinor: baseMinor,
    minorUnitsPerMajor: (scale === 100 ? 100 : 1000) as 100 | 1000,
    preBoardingDiscountPercent: 0 as const,
    agreementChannel: 'REFERENCE_LOG' as const,
  });
}

/**
 * Resolves the exact constitutional "Start Trip" boarding sequence + captain chime + popup targeting
 * generalized for 1..N passengers (supports 4+ passenger vehicles cleanly):
 * - Step 1 (Passenger 1): chime enabled, NO popup, Passenger 1 fare remains unchanged (100% base fare).
 * - Step 2 (Passenger 2): chime enabled, POPUP (not push notification) to PASSENGER_1 and PASSENGER_2.
 * - Step >= 3 (Passenger N): chime enabled, POPUP ONLY to PASSENGER_N showing route-based discounted fare.
 */
export function resolveTripStartSequence(step: BoardingSequenceStep): TripStartPopupTarget {
  if (!Number.isInteger(step) || step < 1) {
    throw new RangeError('BoardingSequenceStep must be an integer >= 1');
  }
  if (step === 1) {
    return {
      triggerStep: 1,
      captainChimeEnabled: true,
      deliveryChannel: 'POPUP_MODAL_ONLY',
      popupTargets: [],
      passenger1FareUnchangedOnOwnStart: true,
      showsDiscountedFareFromRoutes: false,
    };
  }
  if (step === 2) {
    return {
      triggerStep: 2,
      captainChimeEnabled: true,
      deliveryChannel: 'POPUP_MODAL_ONLY',
      popupTargets: ['PASSENGER_1', 'PASSENGER_2'],
      passenger1FareUnchangedOnOwnStart: false,
      showsDiscountedFareFromRoutes: true,
    };
  }
  return {
    triggerStep: step,
    captainChimeEnabled: true,
    deliveryChannel: 'POPUP_MODAL_ONLY',
    popupTargets: [`PASSENGER_${step}`],
    passenger1FareUnchangedOnOwnStart: false,
    showsDiscountedFareFromRoutes: true,
  };
}

/** Evaluates actual boarding order (with Step 3 Drift fix & verbal off-system agreement — zero electronic consent gate). */
export function evaluatePassengerBoardingStart(params: {
  legs: readonly ActiveRidePassengerLeg[];
  startingRequestId: string;
  frozenAgreement: FrozenAgreementSnapshot;
  minorUnitsPerMajor?: number;
}): BoardingStartEvaluation {
  const { legs, startingRequestId, frozenAgreement } = params;
  const effectiveScale = resolveMinorUnitsPerMajor(
    params.minorUnitsPerMajor ?? frozenAgreement.minorUnitsPerMajor ?? frozenAgreement.rule.minorUnitsPerMajor,
  );
  const targetLeg = legs.find((l) => l.requestId === startingRequestId && !l.boarded && !l.droppedOff);
  if (!targetLeg) throw new Error('UNBOARDED_PASSENGER_NOT_FOUND');

  const activeBoardedLegs = legs.filter((l) => l.boarded && !l.droppedOff);
  const { actualStep, projectedDistinct, everBoardedDistinctAfter } =
    resolveBoardingStepWithDropoffHistory(legs, targetLeg.requestId);
  const decision = resolveTripStartSequence(actualStep);

  const toRecipientSummary = (leg: ActiveRidePassengerLeg): BoardingPopupRecipientFare => {
    const baseFare = calculateBaseTripFare({
      distanceMeters: leg.distanceMeters, durationSeconds: leg.durationSeconds,
      rule: frozenAgreement.rule, minorUnitsPerMajor: effectiveScale,
    });
    const fareAfterDiscount = applyOptionalShareDiscount({
      baseFare, optionalDiscountPercent: frozenAgreement.rule.optionalShareDiscountPercent,
      activeDistinctRequestsCount: projectedDistinct, minorUnitsPerMajor: effectiveScale,
    });
    return { requestId: leg.requestId, passengerId: leg.passengerId, baseFare, fareAfterDiscount };
  };

  let popupRecipients: BoardingPopupRecipientFare[] = [];
  if (decision.popupTargets.length > 0 && projectedDistinct >= 2) {
    if (actualStep === 2) {
      const seen = new Set<string>();
      for (const leg of [...activeBoardedLegs, targetLeg]) {
        if (!seen.has(leg.requestId)) { seen.add(leg.requestId); popupRecipients.push(toRecipientSummary(leg)); }
      }
    } else {
      popupRecipients = [toRecipientSummary(targetLeg)];
    }
  }

  return {
    actualStep,
    projectedDistinctActiveRequests: projectedDistinct,
    everBoardedDistinctRequests: everBoardedDistinctAfter,
    decision,
    popupRecipients,
    agreementChannel: 'VERBAL_OFF_SYSTEM',
    systemConsentGateEnforced: false,
  };
}

/** Evaluates passenger dropoff continuity with optional first-passenger-until-last guard & split-segment continuity. */
export function evaluatePassengerDropoffContinuity(params: {
  legs: readonly ActiveRidePassengerLeg[];
  droppingRequestId?: string;
  droppingPassengerId?: string;
  frozenAgreement: FrozenAgreementSnapshot;
  captainConfirmedReadiness?: boolean;
  minorUnitsPerMajor?: number;
  enforceFirstPassengerStaysUntilLastDropoff?: boolean;
}): DropoffContinuityDecision {
  const { legs, droppingRequestId, droppingPassengerId, frozenAgreement } = params;
  const effectiveScale = resolveMinorUnitsPerMajor(
    params.minorUnitsPerMajor ?? frozenAgreement.minorUnitsPerMajor ?? frozenAgreement.rule.minorUnitsPerMajor,
  );
  const targetLeg = droppingRequestId
    ? legs.find((l) => l.requestId === droppingRequestId && l.boarded && !l.droppedOff)
    : legs.find((l) => l.passengerId === droppingPassengerId && l.boarded && !l.droppedOff);
  if (!targetLeg) throw new Error('ACTIVE_BOARDED_PASSENGER_NOT_FOUND');

  const activeBeforeDropoff = legs.filter((l) => l.boarded && !l.droppedOff);
  const distinctRequestsDuringLeg = new Set(activeBeforeDropoff.map((l) => l.requestId)).size;
  const remainingActive = activeBeforeDropoff.filter((l) => l.requestId !== targetLeg.requestId);
  const remainingDistinctRequests = new Set(remainingActive.map((l) => l.requestId)).size;
  const pendingUnboarded = legs.filter((l) => !l.boarded && !l.droppedOff && l.requestId !== targetLeg.requestId);
  const hasRemainingObligations = remainingActive.length > 0 || pendingUnboarded.length > 0;

  const firstPassengerId = resolveFirstPassengerRequestId(legs);
  if (params.enforceFirstPassengerStaysUntilLastDropoff && firstPassengerId === targetLeg.requestId && hasRemainingObligations) {
    throw new Error('FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF');
  }

  const baseFare = calculateBaseTripFare({
    distanceMeters: targetLeg.distanceMeters, durationSeconds: targetLeg.durationSeconds,
    rule: frozenAgreement.rule, minorUnitsPerMajor: effectiveScale,
  });
  const droppedPassengerFare = computeDropoffMinorAwareFare({
    targetLeg, rule: frozenAgreement.rule, distinctRequestsDuringLeg, scale: effectiveScale, baseFareMajor: baseFare,
    applyDiscountMajor: (bf, cnt) => applyOptionalShareDiscount({
      baseFare: bf, optionalDiscountPercent: frozenAgreement.rule.optionalShareDiscountPercent,
      activeDistinctRequestsCount: cnt, minorUnitsPerMajor: effectiveScale,
    }),
  });

  return {
    droppedRequestId: targetLeg.requestId,
    droppedPassengerId: targetLeg.passengerId,
    droppedPassengerFare,
    otherPassengersEnded: false,
    masterTripRemainsActive: hasRemainingObligations,
    remainingActivePassengersCount: remainingActive.length,
    remainingDistinctActiveRequestsCount: remainingDistinctRequests,
    pendingUnboardedPassengersCount: pendingUnboarded.length,
    discountContinuesForRemaining: remainingDistinctRequests >= 2 && (frozenAgreement.rule.optionalShareDiscountPercent ?? 0) > 0,
    captainCanReturnAvailable: !hasRemainingObligations && Boolean(params.captainConfirmedReadiness),
    firstPassengerRemainsOnboard: firstPassengerId !== null && remainingActive.some((l) => l.requestId === firstPassengerId),
    systemConsentGateEnforced: false,
  };
}

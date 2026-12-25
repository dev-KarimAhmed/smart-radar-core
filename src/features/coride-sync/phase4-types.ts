import type { CaptainPricingSnapshot, CaptainVehicleState, ScheduledPoolStatus } from './types';
import type { CorideDoctrineEnvelope } from './services/coride-sovereign-doctrine';

/**
 * Sovereign Captain Pricing Rule extending the single-source CaptainPricingSnapshot (Law 99: zero duplicate pricing models).
 * Digital Advertising Network Doctrine (OP-CORIDE-0027): Platform provides captain pricing venues;
 * imposes 0 prices, 0% commission, 0% mandatory discount, 0 penalties, and 0 dispute intervention.
 */
export type SovereignPricingRule = CaptainPricingSnapshot & {
  agreementVersion: string;
};

export interface FrozenAgreementSnapshot {
  readonly agreementId: string;
  readonly tripId: string;
  readonly rule: Readonly<SovereignPricingRule>;
  readonly frozenAt: string;
  readonly immutable: true;
  readonly currencyCode?: string;
  readonly minorUnitsPerMajor?: 100 | 1000;
  readonly perKmRateMinor?: number;
  readonly perMinuteRateMinor?: number;
  readonly minimumFareMinor?: number;
  readonly agreementChannel?: 'VERBAL_OFF_SYSTEM';
  readonly platformImposedDiscountPercent: 0;
  readonly platformImposedPenaltyAmount: 0;
}

export interface PassengerConsentRecord {
  readonly passengerId: string;
  readonly tripId: string;
  readonly agreementVersion: string;
  readonly consentRecordedAt: string;
  readonly explicitlyConsented: true;
  readonly baseFareBeforeDiscount: number;
  readonly baseFareBeforeDiscountMinor?: number;
  readonly minorUnitsPerMajor?: 100 | 1000;
  readonly preBoardingDiscountPercent?: 0;
  readonly agreementChannel?: 'VERBAL_OFF_SYSTEM' | 'REFERENCE_LOG';
}

export type BoardingSequenceStep = number;

export type BoardingPopupRecipient = `PASSENGER_${number}`;

export interface TripStartPopupTarget {
  triggerStep: BoardingSequenceStep;
  captainChimeEnabled: true;
  deliveryChannel: 'POPUP_MODAL_ONLY';
  popupTargets: BoardingPopupRecipient[];
  passenger1FareUnchangedOnOwnStart: boolean;
  showsDiscountedFareFromRoutes: boolean;
}

export interface ActiveRidePassengerLeg {
  requestId: string;
  passengerId: string;
  distanceMeters: number;
  durationSeconds: number;
  boarded: boolean;
  droppedOff: boolean;
  isFirstPassenger?: boolean;
  boardingOrder?: number;
  sharedOverlapOccurred?: boolean;
  soloDistanceMeters?: number;
  sharedDistanceMeters?: number;
  soloDurationSeconds?: number;
  sharedDurationSeconds?: number;
}

export interface BoardingPopupRecipientFare {
  requestId: string;
  passengerId: string;
  baseFare: number;
  fareAfterDiscount: number;
}

export interface BoardingStartEvaluation {
  actualStep: BoardingSequenceStep;
  projectedDistinctActiveRequests: number;
  everBoardedDistinctRequests?: number;
  decision: TripStartPopupTarget;
  popupRecipients: BoardingPopupRecipientFare[];
  agreementChannel?: 'VERBAL_OFF_SYSTEM';
  systemConsentGateEnforced?: false;
}

export interface DropoffContinuityDecision {
  droppedRequestId: string;
  droppedPassengerId: string;
  droppedPassengerFare: number;
  otherPassengersEnded: false;
  masterTripRemainsActive: boolean;
  remainingActivePassengersCount: number;
  remainingDistinctActiveRequestsCount: number;
  pendingUnboardedPassengersCount: number;
  discountContinuesForRemaining: boolean;
  captainCanReturnAvailable: boolean;
  firstPassengerRemainsOnboard?: boolean;
  systemConsentGateEnforced?: false;
}

export interface VehicleTransitionInput {
  currentState: CaptainVehicleState;
  targetState: CaptainVehicleState;
  activeReservationsCount: number;
  remainingBoardedPassengers: number;
  captainConfirmedReadiness?: boolean;
  captainExplicitlyEndedPrivateTrip?: boolean;
  /** Voluntary captain override allowing free ad-visibility management without platform operational lockout. */
  voluntaryCaptainOverride?: boolean;
}

export interface VehicleTransitionDecision {
  allowed: boolean;
  nextState: CaptainVehicleState;
  reason: string;
}

export interface DisconnectPreservationDecision {
  preservedState: CaptainVehicleState;
  autoCancelled: false;
  autoCompleted: false;
  autoReturnedToRadar: false;
  requiresOperationalVerification: true;
}

export interface IntakeStopInput {
  availableSeats: number;
  tripClosedOrEnded: boolean;
  hasSafeValidSegment: boolean;
  captainPausedIntake: boolean;
  routeFeasibilitySatisfied: boolean;
}

export interface IntakeStopDecision {
  stopAcceptingNewRequests: boolean;
  reasons: string[];
  captainDeclaredReasons?: string[];
  advisorySignals?: string[];
  platformImposedRestriction?: false;
  existingReservationsUnaffected: true;
  /** CR-CORIDE-02 / PEND-CORIDE-04: 75% auto-cutoff stays explicitly disabled pending High Command decision. */
  hardcoded75PercentCutoffApplied: false;
  doctrine?: CorideDoctrineEnvelope;
}

export type ScheduledPoolStage =
  | 'POOL_COLLECTION_6_TO_72H'
  | 'RIDER_CONFIRMATION_90_TO_60M'
  | 'AWAITING_CAPTAIN_LOCK_WINDOW'
  | 'CAPTAIN_LOCK_45_TO_30M'
  | 'READY_FOR_ACTUAL_DEPARTURE';

export interface ScheduledPoolLifecycleDecision {
  stage: ScheduledPoolStage | 'OUT_OF_WINDOW';
  nextPoolStatus: ScheduledPoolStatus;
  freezeCaptainEarly: false;
  platformLocksCaptain?: false;
  platformEnforcesCommitment?: false;
  penalizesWithdrawal?: false;
  intervenesInDisputes?: false;
  createsConfirmedReservationYet: boolean;
  pricingComputedAtActualDeparture: boolean;
  subjectTo72hPurge: true;
  reason: string;
  doctrine?: CorideDoctrineEnvelope;
}

export type PrivateTripRecoveryTrigger = 'RECONNECT' | 'SESSION_REOPEN' | 'TIMEOUT_CHECK';
export type PrivateTripRecoveryConfirmation =
  | 'PENDING_CONFIRMATION'
  | 'COMPLETED_OR_ENDED'
  | 'STILL_ONGOING';

export interface PrivateTripRecoveryInput {
  captainId: string;
  currentState: CaptainVehicleState;
  trigger: PrivateTripRecoveryTrigger;
  confirmation: PrivateTripRecoveryConfirmation;
  activeReservationsCount: number;
  remainingBoardedPassengers: number;
  hasOperationalBlocker?: boolean;
  captainConfirmedReadiness: boolean;
  voluntaryCaptainOverride?: boolean;
  recordedAt: string;
}

export interface PrivateTripRecoveryDecision {
  nextState: CaptainVehicleState;
  suspensionHoldActive: boolean;
  requiresExplicitConfirmationPrompt: boolean;
  canCreateNewTrip: boolean;
  canAcceptNewRequests: boolean;
  canReturnAvailable: boolean;
  autoCancelled: false;
  autoEnded: false;
  autoReturnedToRadar: false;
  platformImposedRestriction?: false;
  penalizesUsers?: false;
  advisoryNotices?: string[];
  auditActionType: 'OFFLINE_PRIVATE_TRIP_RECOVERY';
  auditOutcome: string;
  reason: string;
  doctrine?: CorideDoctrineEnvelope;
}

export interface TripEndTimerInput {
  tripId: string;
  requestId: string;
  deviceReferenceTimeMs: number;
  currentTimeMs: number;
  hasRecordedEnd: boolean;
  coordinateH3Cell?: string;
}

export interface TripEndTimerDecision {
  tripId: string;
  requestId: string;
  thresholdMinutes: 10;
  elapsedMs: number;
  thresholdReached: boolean;
  chimeEnabled: boolean;
  showEndTripPopup: boolean;
  deliveryChannel: 'POPUP_MODAL_ONLY';
  silentForcedTermination: false;
  otherPassengersEnded: false;
  platformImposedDiscountPercent: 0;
  platformImposedPenaltyAmount: 0;
  auditActionType: 'TRIP_END_10M_POPUP_CHECK';
  auditOutcome:
    | 'END_ALREADY_RECORDED'
    | 'BELOW_10M_THRESHOLD'
    | 'PROMPT_USER_END_TRIP_POPUP'
    | 'INVALID_TIMESTAMP_FAIL_CLOSED';
  reason: string;
  doctrine?: CorideDoctrineEnvelope;
}

export interface UiDeterministicOptionsResult<T extends Record<string, unknown>> {
  options: T[];
  cappedCount: number;
  maxUiDisplayOptions: 9;
  serverBatchRange: { readonly min: 3; readonly max: 5 };
  piiStripped: true;
  llmUsed: false;
  createsConfirmedBooking: false;
  imposesFinancialObligation: false;
  platformImposedDiscountPercent: 0;
  doctrine?: CorideDoctrineEnvelope;
}

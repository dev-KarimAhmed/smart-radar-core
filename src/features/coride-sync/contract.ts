export * from './types';
export {
  getUtf8ByteLength,
  createBrowserSafeUuid,
  canonicalizeForComparison,
  areConsentSnapshotsEquivalent,
  safeFiniteNumber,
  safeNonNegativeInt,
  isValidOptionalDiscountPercent,
} from './browser-safe-utils';
export {
  isCorideSyncEnabled,
  isCorideSyncEnabledFromEnv,
  isAllowedCorideRole,
  isCaptainCorideRole,
  isHealthMonitorCorideRole,
  isValidCorideIdempotencyKey,
  isValidCorideConsentSnapshot,
  isValidRequestedSeatCount,
  evaluateCorideApiGate,
} from './services/coride-gate';
export {
  FORBIDDEN_CLIENT_PRICING_KEYS,
  containsForbiddenClientPricingKey,
  isCompleteConsentSnapshot,
  validateAndFreezeCaptainPricingSnapshot,
  validateStrictReservationPayload,
  readBoundedJsonBody,
  type PassengerConsentSnapshotShape,
  type StrictReservationPayloadInput,
  type StrictReservationGuardResult,
  type BoundedJsonResult,
} from './services/strict-payload-guard';
export {
  CORIDE_MAX_CORRIDOR_H3_CELLS,
  CORIDE_MAX_ROUTE_VERTICES,
  isValidGeoCoordinate,
  computeCorideH3Cell,
  getCoarsePreCommitPointFromH3,
  getCorideInstantSearchCells,
  isCellWithinCorideInstantDisk,
  isValidCorideH3Cell,
  buildCorridorH3Cells,
  isCandidateWithinCorridorH3Set,
  isCandidateWithinCorridorH3,
} from './services/h3-spatial';
export {
  haversineMeters,
  angularHeadingDeltaDegrees,
  computeSegmentBearingDegrees,
  decodePolylineToPoints,
  computeRoadGeometryInitialBearing,
  buildCorridorProjectionIndex,
  projectPointOntoIndexedCorridor,
  projectPointOntoCorridor,
  computeRouteGeometrySignature,
  type CorridorProjection,
  type CorridorProjectionIndex,
} from './services/route-geometry';
export {
  stripCandidatePII,
  selectServerCandidatesWithoutPII,
  evaluateCandidateLocallyForCaptain,
  rankCandidatesLocallyForCaptain,
  validateRestorableSession,
  saveCaptainSessionSnapshot,
  restoreCaptainSessionSnapshot,
  type ServerRawCandidateRecord,
  type ServerPreFilterParams,
  type LocalCaptainMatchParams,
  type RankedLocalCaptainCandidate,
  type LocalCaptainBatchRankResult,
  type CaptainActiveSessionSnapshot,
  type RestorableCaptainSession,
  type SessionStorageAdapter,
} from './services/phase3-matcher';
export {
  verifyRouteViaOsrmSafely,
  evaluateManualShortTripJoin,
  evaluateManualShortTripJoinFromTripGeometry,
  type GeometryManualShortTripJoinInput,
} from './services/osrm-and-manual-join';
export * from './phase4-types';
export {
  DEFAULT_MINOR_UNITS_PER_MAJOR,
  toMinorCurrencyUnits,
  fromMinorCurrencyUnits,
  freezeCaptainPricingSnapshot,
  calculateBaseTripFare,
  applyOptionalShareDiscount,
  recordPassengerConsent,
  resolveTripStartSequence,
  evaluatePassengerBoardingStart,
  evaluatePassengerDropoffContinuity,
} from './services/phase4-pricing-and-boarding';
export {
  freezeRuleMinorUnitFields,
  resolveBoardingStepWithDropoffHistory,
  resolveFirstPassengerRequestId,
  computeDropoffMinorAwareFare,
  type FrozenRuleMinorFields,
  type BoardingStepResolution,
} from './services/coride-boarding-helpers';
export {
  evaluateVehicleStateTransition,
  preserveStateOnDisconnectOrTimeout,
  shouldStopAcceptingNewRequests,
  validateScheduledPoolEntryWindow,
  resolveScheduledWindowStage,
  evaluateScheduledPoolTransition,
} from './services/phase4-state-and-schedule';
export {
  CORIDE_UI_MAX_DISPLAY_OPTIONS,
  CORIDE_TRIP_END_PROMPT_MINUTES,
  CORIDE_TRIP_END_PROMPT_MS,
  prepareUiDeterministicOptionsDisplay,
  assertServerBatchWithinConstitutionalBounds,
  getCorideH3SpatialAppearancePolicy,
  evaluateOfflinePrivateTripRecovery,
  evaluateTripEndTimerPopup,
} from './services/coride-operational-controls';
export {
  CORIDE_SOVEREIGN_DOCTRINE_VERSION,
  CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE,
  getCorideSovereignAdNetworkDoctrine,
  buildCorideDoctrineEnvelope,
  assertCorideDoctrineCompliantMetadata,
  type CorideNetworkModel,
  type CorideInteractionModel,
  type CorideDoctrineEnvelope,
  type CorideSovereignAdNetworkDoctrine,
  type CorideDoctrineComplianceResult,
} from './services/coride-sovereign-doctrine';
export {
  publishCaptainAvailabilityAd,
  createRiderAdRequest,
  listCaptainPriceExchangeOffers,
  recordAutonomousMutualConsent,
  withdrawAdOrConsentWithoutPenalty,
  type CaptainAdVisibility,
  type CaptainAvailabilityAd,
  type RiderAdRequest,
  type CaptainPriceExchangeOfferView,
  type CaptainPriceExchangeResult,
  type AutonomousMutualConsentRecord,
  type PenaltyFreeWithdrawalReceipt,
} from './services/coride-ad-exchange';
export {
  CORIDE_NEUTRAL_CLOSURE_LABELS_AR,
  DEFAULT_ROUTE_MATCH_THRESHOLDS,
  DEFAULT_TIME_OVERLAP_BUFFER_MS,
  DEFAULT_PENDING_OFFER_TTL_MS,
  isValidRiderAtomicId,
  isValidAtomicSequence,
  createRiderAtomicReference,
  advanceRiderAtomicSequence,
  extractRiderSpatiotemporalSnapshot,
  compareRiderRequestRoutes,
  compareRiderRequestTimeWindows,
  resolvePendingCaptainConsentsOptionB,
  buildNeutralPendingClosureAuditEvent,
  type NeutralPendingClosureReason,
  type PendingOfferResolutionAction,
  type RiderAtomicReference,
  type RiderRequestSpatiotemporalSnapshot,
  type RouteComparisonResult,
  type TimeWindowComparisonResult,
  type PendingCaptainOfferLink,
  type PendingOfferResolutionDecision,
  type NeutralPendingClosureAuditEvent,
} from './services/coride-rider-atomic-tracker';
export {
  CORIDE_MIN_VEHICLE_SEATS,
  CORIDE_MAX_VEHICLE_SEATS,
  RIDER_ORDINAL_LABELS_AR,
  isValidVehicleSeatCapacity,
  assertCaptainVehicleSeatCapacityConfigured,
  buildZeroSharedDiscountMatrix,
  validateAndFreezeSharedDiscountMatrix,
  lookupMatrixSharedDiscountPercent,
  calculateSharedDistanceSegmentFare,
  computeSequentialRemainingSeats,
  filterEligibleVehiclesBySeatCapacity,
  evaluateAtomicSequentialSeatStep,
  type VehicleSeatCapacityGateInput,
  type VehicleSeatCapacityGateResult,
  type SharedRideDiscountMatrix,
  type SharedDistanceFareBreakdown,
  type SequentialSeatAllocation,
  type SequentialRemainingSeatsState,
  type SequentialSeatStepDecision,
} from './services/coride-seat-capacity-and-matrix';
export {
  isStrictUuid,
  validateStrictReleasePayload,
  validateStrictManualJoinPayload,
  validateStrictScheduledPoolPayload,
  type StrictReleasePayloadResult,
  type StrictManualJoinPayloadResult,
  type StrictScheduledPoolPayloadResult,
} from './services/coride-route-validators';
export {
  classifyCorideOperationMode,
  buildConsentSnapshotWithExchangeBridge,
  buildTripSharedDiscountMatrixBinding,
  buildPrivateTripMutualExclusionTransition,
  resolveAndBuildNeutralClosureAuditBatch,
  buildScheduledReminderWindowRpcPayload,
  buildTripEndTimerAuditRpcPayload,
  type CorideServerOperationMode,
  type ClassifyCorideOperationModeInput,
  type ClassifyCorideOperationModeResult,
  type ExchangeConsentBridgeInput,
  type ExchangeConsentBridgeResult,
  type SharedMatrixTripBindingResult,
  type PrivateTripMutualExclusionInput,
  type PrivateTripMutualExclusionResult,
  type NeutralClosureAuditBatchInput,
  type NeutralClosureAuditBatchResult,
} from './services/coride-exchange-bridge';
export {
  TripModeSelectorModal,
  TripModeSelector,
  type TripModeSelectorModalProps,
  type TripModeSelectorProps,
  type TripModeExplanationTopic,
} from './components/TripModeSelectorModal';
export {
  BoardingSequenceController,
  type BoardingSequenceControllerProps,
  type BoardingPassengerItem,
} from './components/BoardingSequenceController';
export {
  ManualShortTripJoinButton,
  type ManualShortTripJoinButtonProps,
} from './components/ManualShortTripJoinButton';
export {
  ScheduledSyncWindowCard,
  type ScheduledSyncWindowCardProps,
} from './components/ScheduledSyncWindowCard';
export {
  SharedRideDiscountAccordion,
  type SharedRideDiscountAccordionProps,
} from './components/SharedRideDiscountAccordion';
export {
  CORIDE_STATEMENT_ARABIC_LABELS,
  resolveCurrencyFormatConfig,
  formatMinorCurrencyArabic,
  calculateUnifiedLegFareBreakdown,
  computeCanonicalStatementDigest,
  buildReconciledSovereignStatement,
  formatStatementTextSummaryArabic,
  type CurrencyFormatConfig,
  type UnifiedLegFareInput,
  type UnifiedLegFareBreakdown,
  type CorideStatementLegInput,
  type CorideStatementLineItem,
  type ReconciledCorideStatement,
} from './services/coride-statement-engine';
export {
  CorideSovereignStatementCard,
  type CorideSovereignStatementCardProps,
} from './components/CorideSovereignStatementCard';
export {
  ActiveSessionOpportunitiesCard,
  type ActiveSessionOpportunitiesCardProps,
  type ActiveSessionOsrmUiStatus,
} from './components/ActiveSessionOpportunitiesCard';
export {
  CaptainPricingFreezeCard,
  type CaptainPricingFreezeCardProps,
  type CaptainPricingCardViewerRole,
} from './components/CaptainPricingFreezeCard';
export {
  CaptainVehicleStateAndTimerCard,
  type CaptainVehicleStateAndTimerCardProps,
} from './components/CaptainVehicleStateAndTimerCard';
export {
  createCorideApiClient,
  type CorideApiClientConfig,
  type CorideApiClientResult,
  type CorideApiMutationOpts,
  type CorideApiQueryOpts,
  type CorideApiClient,
} from './services/coride-api-client';
export {
  CORIDE_OVERLAP_LABELS_AR,
  createIndependentRiderRouteRecord,
  computeMergedCorridorOverlapSettlement,
  toStatementLegFromOverlapSettlement,
  formatOverlapSettlementSummaryArabic,
  type IndependentRiderRouteInput,
  type IndependentRiderRouteRecord,
  type AtomicCorridorIntervalSlice,
  type RiderOverlapSettlement,
  type MergedCorridorOverlapResult,
} from './services/coride-overlap-route-engine';



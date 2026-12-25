/**
 * Co-Ride Sync Sector — Unified Types & Governance Constants (Batch 1 + 1.5 + Phase 3).
 * Reference: CORIDE-DECISIVE-REF-V1.0 (OP-CORIDE-0004) & Law 99 Deduplication Gate.
 * Strictly isolated from private trips, captain core status, and WhatsApp Groups (?wg=).
 */

export const CORIDE_SYNC_FEATURE_FLAG_ENV = {
  client: 'NEXT_PUBLIC_CORIDE_SYNC_ENABLED',
  server: 'CORIDE_SYNC_ENABLED',
} as const;

export const CORIDE_H3_RESOLUTION = 9 as const;
export const CORIDE_H3_INSTANT_RING_K = 1 as const;
export const CORIDE_SCHEDULED_MIN_HOURS = 6 as const;
export const CORIDE_SCHEDULED_MAX_HOURS = 72 as const;
export const CORIDE_INSTANT_CIRCLE_METERS = 500 as const;
export const CORIDE_MANUAL_SHORT_TRIP_MAX_METERS = 150 as const;
export const CORIDE_BACKTRACK_METRIC_TOLERANCE_METERS = 25 as const;
export const CORIDE_MIN_SERVER_CANDIDATES = 3 as const;
export const CORIDE_MAX_SERVER_CANDIDATES = 5 as const;
export const CORIDE_MAX_SEATS_SANITY_CAP = 8 as const;
export const CORIDE_MAX_CONSENT_JSON_BYTES = 4096 as const;

export const CORIDE_TABLES = {
  CAPTAIN_STATES: 'coride_captain_states',
  TRIPS: 'coride_trips',
  LEGS: 'coride_legs',
  SCHEDULED_POOL: 'coride_scheduled_pool',
  RESERVATIONS: 'coride_reservations',
  AUDIT_EVENTS: 'coride_audit_events',
  USER_BLOCKS: 'public.user_blocks',
} as const;

export type CoridePathMode = 'PRIVATE_TRIP' | 'LIVE_SHARED' | 'SCHEDULED_SYNC';
export type CorideTripStatus = 'DRAFT' | 'OPEN' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export type CaptainVehicleState = 'AVAILABLE' | 'RESERVED' | 'ON_TRIP' | 'COMPLETED' | 'OFFLINE_PRIVATE_TRIP';
export type CommitmentStage =
  | 'CANDIDATE' | 'OFFER_ACCEPTED' | 'RESERVED' | 'ARRIVED_PICKUP' | 'ON_TRIP' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
export type ScheduledPoolStatus =
  | 'POOLED' | 'RIDER_CONFIRM_WINDOW' | 'CAPTAIN_LOCK_WINDOW' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface RouteGeometrySnapshot {
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  originH3: string;
  destinationH3: string;
  /** Deduplicated H3 Resolution 9 cells along the polyline + k=1 rings A & B (Batch 1.5). */
  corridorH3Cells: string[];
  /** Ordered master corridor vertices derived once from saved polyline/route geometry. */
  corridorPoints?: LatLngPoint[];
  polyline: string;
  /** Deterministic route fingerprint computed once at trip creation (G5-B). */
  routeSignature?: string;
  source: string;
  version: string;
  distanceMeters: number;
  durationSeconds: number;
  headingDegrees: number;
}

export interface CaptainPricingSnapshot {
  captainId: string;
  perKmRate: number;
  perMinuteRate: number;
  minimumFare: number;
  shortTripMaxMeters: number | null;
  /** Optional discount explicitly chosen by the captain (CR-CORIDE-01: zero platform-imposed rate). */
  optionalShareDiscountPercent: number | null;
  frozenAt: string;
  /** Optional agreement version identifier frozen at offer/acceptance time (Phase 4). */
  agreementVersion?: string;
  currencyCode?: string; minorUnitsPerMajor?: 100 | 1000;
}

/**
 * Single authoritative PII-free candidate contract (Law 99: zero duplicate candidate interfaces).
 * Guaranteed stripped of phone, email, fullName, serialId, and profile metadata pre-commit.
 */
export interface CandidateSummaryWithoutPII {
  candidateId: string;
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
}

export interface LocalMatchEvaluation {
  candidateId: string;
  eligible: boolean;
  score: number;
  pickupProgress: number;
  dropoffProgress: number;
  detourMeters: number;
  headingDeltaDegrees: number;
  stopOrderValid: boolean;
  noBacktracking: boolean;
  reasons: string[];
}

export interface OsrmCheckInput {
  reachable: boolean;
  timedOut: boolean;
  routeDistanceMeters?: number;
  routeDurationSeconds?: number;
  baselineDistanceMeters?: number;
  maxDetourRatio?: number;
  expectedHeadingDegrees?: number;
  routeHeadingDegrees?: number;
  maxHeadingDeltaDegrees?: number;
}

export type OsrmCheckOutcome =
  | 'VERIFIED'
  | 'REJECTED_UNAVAILABLE'
  | 'REJECTED_TIMEOUT'
  | 'REJECTED_INVALID_ROUTE'
  | 'REJECTED_EXCESSIVE_DETOUR'
  | 'REJECTED_HEADING_MISMATCH';

export interface OsrmCheckResult {
  verified: boolean;
  autoAcceptAllowed: false;
  outcome: OsrmCheckOutcome;
  reason: string;
  distanceMeters?: number;
  durationSeconds?: number;
  detourRatio?: number;
  headingDeltaDegrees?: number;
  auditEvent: {
    actionType: 'OSRM_ROUTE_VERIFICATION';
    outcome: OsrmCheckOutcome;
    reason: string;
    autoAcceptAllowed: false;
  };
}

/** Single authoritative Manual Short-Trip Join contract (150m corridor, 4 mandatory conditions). */
export interface ManualShortTripJoinInput {
  tripId: string;
  passengerRequestId: string;
  isMasterTripActive: boolean;
  hasMasterRouteReference: boolean;
  passengerLat: number;
  passengerLng: number;
  passengerH3: string;
  distanceToMasterCorridorMeters: number;
  directionAlignedWithoutReverse: boolean;
  passengerConsentRecorded: boolean;
  captainAcknowledgmentRecorded: boolean;
  activatedAt: string;
  idempotencyKey: string;
  dropoffLat?: number; dropoffLng?: number;
}

export interface ManualShortTripJoinDecision {
  allowed: boolean;
  failedConditions: string[];
  platformImposedDiscountPercent: 0;
  autoSyncAllowed?: false;
  measuredDistanceMeters?: number;
  measuredHeadingDeltaDegrees?: number;
}

export interface CorideCaptainStateRecord {
  captainId: string;
  vehicleState: CaptainVehicleState;
  activeTripId: string | null;
  isPrivateOffplatform: boolean;
  lastVerifiedAt: string;
  updatedAt: string;
}

export interface CorideTripRecord {
  id: string;
  captainId: string;
  status: CorideTripStatus;
  route: RouteGeometrySnapshot;
  /** PEND-CORIDE-01: temporary sandbox capacity input until bound to real vehicle seat capacity in DB. */
  passengerSeatCapacity: number;
  availablePassengerSeats: number;
  pricingSnapshot: CaptainPricingSnapshot;
  isPrivateOffplatform: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CorideReservationRecord {
  id: string;
  tripId: string;
  passengerId: string;
  seatsReserved: number;
  commitmentStage: CommitmentStage;
  passengerConsentSnapshot: Record<string, unknown>;
  idempotencyKey: string;
  riderAtomicId?: string | null;
  riderAtomicSeq?: number | null;
  adExchangeConsentId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CorideScheduledPoolRecord {
  id: string;
  requesterId: string;
  desiredDepartureAt: string;
  expiresAt: string;
  nextTransitionAt: string | null;
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  originH3: string;
  destinationH3: string;
  requestedSeats: number;
  poolStatus: ScheduledPoolStatus;
  riderConfirmedAt: string | null;
  captainLockedAt: string | null;
  riderAtomicId?: string | null;
  riderAtomicSeq?: number | null;
  adExchangeConsentId?: string | null;
  createdAt: string;
}

export interface CorideAuditEventRecord {
  readonly id: string;
  readonly actorId: string | null;
  readonly actionType: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly outcome: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly occurredAt: string;
}

export interface GuardDecision {
  allowed: boolean;
  statusCode: number;
  reason: string;
}

export type AtomicReserveErrorCode =
  | 'UNAUTHORIZED_CALLER'
  | 'INVALID_SEATS'
  | 'INVALID_CONSENT_SNAPSHOT'
  | 'INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM'
  | 'INVALID_RIDER_ATOMIC_REF'
  | 'DUPLICATE_RIDER_ATOMIC_REF'
  | 'MISSING_IDEMPOTENCY_KEY'
  | 'INVALID_IDEMPOTENCY_KEY'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  | 'DUPLICATE_ACTIVE_RESERVATION'
  | 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION'
  | 'TRIP_NOT_FOUND'
  | 'SELF_RESERVATION_FORBIDDEN'
  | 'PASSENGER_IS_ACTIVE_CAPTAIN'
  | 'CAPTAIN_ON_PRIVATE_TRIP'
  | 'CAPTAIN_BOUND_TO_ANOTHER_TRIP'
  | 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS'
  | 'TRIP_NOT_ACCEPTING_REQUESTS'
  | 'BLOCKED_PAIR'
  | 'INSUFFICIENT_SEATS';

export type AtomicReserveResult =
  | { ok: true; idempotentReplay: boolean; reservationId: string; remainingSeats: number }
  | { ok: false; code: AtomicReserveErrorCode };

export type AtomicReleaseResult =
  | { ok: true; idempotentReplay: boolean; reservationId: string; remainingSeats: number; newStage: CommitmentStage }
  | {
      ok: false;
      code:
        | 'UNAUTHORIZED_CALLER' | 'RESERVATION_NOT_FOUND' | 'INVALID_STAGE_TRANSITION'
        | 'MISSING_IDEMPOTENCY_KEY' | 'INVALID_IDEMPOTENCY_KEY'
        | 'IDEMPOTENCY_KEY_CONFLICT' | 'IDEMPOTENCY_PAYLOAD_MISMATCH';
    };

export interface CreateMasterTripInput {
  id?: string;
  captainId: string;
  status?: CorideTripStatus;
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  corridorPoints?: LatLngPoint[];
  polyline: string;
  routeSource: string;
  routeVersion: string;
  distanceMeters: number;
  durationSeconds: number;
  headingDegrees: number;
  /** PEND-CORIDE-01: temporary sandbox capacity input until bound to real vehicle DB capacity. */
  passengerSeatCapacity: number;
  pricingSnapshot: CaptainPricingSnapshot;
  isPrivateOffplatform?: boolean;
}

export interface ReserveSeatAtomicInput {
  callerId: string | null;
  isServiceRole?: boolean;
  tripId: string;
  passengerId: string;
  seatsRequested: number;
  consentSnapshot: Record<string, unknown>;
  idempotencyKey: string;
}

export interface ReleaseSeatAtomicInput {
  callerId: string | null;
  isServiceRole?: boolean;
  reservationId: string;
  targetStage: 'CANCELLED' | 'NO_SHOW' | 'COMPLETED';
  idempotencyKey: string;
}

export interface EnqueueScheduledPoolInput {
  requesterId: string;
  desiredDepartureAt: string;
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  requestedSeats: number;
  riderAtomicId?: string | null;
  riderAtomicSeq?: number | null;
  adExchangeConsentId?: string | null;
  nowMs?: number;
}

import type { CaptainPricingSnapshot, CaptainVehicleState, CorideTripStatus } from '../types';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import type { CorideRouteOutcome, CorideSandboxRouteDeps } from './coride-api-handlers';

export type CorideLiveExecutorHttpStatus = 200 | 201 | 400 | 403 | 404 | 409 | 503;

const ALLOWED_LIVE_STATUSES = new Set<number>([200, 201, 400, 403, 404, 409, 503]);
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export interface CorideLiveExecutorOutcome {
  status: CorideLiveExecutorHttpStatus;
  body: Record<string, unknown>;
}

export interface CreateTripLiveInput {
  captainId: string;
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  originH3: string;
  destinationH3: string;
  corridorH3Cells: string[];
  polyline: string;
  routeSource: 'OSRM' | 'FALLBACK_HAVERSINE';
  routeVersion: string;
  distanceMeters: number;
  durationSeconds: number;
  headingDegrees: number;
  passengerSeatCapacity: number;
  pricingSnapshot: Readonly<CaptainPricingSnapshot>;
  sharedDiscountMatrix: Record<string, unknown>;
  isPrivateOffplatform: boolean;
  idempotencyKey: string;
}

export interface TransitionTripStatusLiveInput {
  tripId: string;
  captainId: string;
  targetStatus: CorideTripStatus;
  idempotencyKey: string;
}

export interface BoardPassengerLiveInput {
  tripId: string;
  reservationId: string;
  captainId: string;
  pickupLat: number;
  pickupLng: number;
  dropoffLat: number;
  dropoffLng: number;
  legDistanceMeters: number;
  legDurationSeconds: number;
  boardedAt: string;
  idempotencyKey: string;
}

export interface DropoffPassengerLiveInput {
  tripId: string;
  reservationId: string;
  captainId: string;
  soloDistanceMeters: number;
  sharedDistanceMeters: number;
  soloDurationSeconds: number;
  sharedDurationSeconds: number;
  appliedDiscountPercent: number;
  enforceFirstPassengerUntilLast: boolean;
  completedAt: string;
  idempotencyKey: string;
}

export interface UpsertLegStatementLiveInput {
  tripId: string;
  reservationId: string;
  passengerId: string;
  captainId: string;
  pickupOrder: number;
  dropoffOrder: number;
  pickupLat: number;
  pickupLng: number;
  dropoffLat: number;
  dropoffLng: number;
  soloDistanceMeters: number;
  sharedDistanceMeters: number;
  soloDurationSeconds: number;
  sharedDurationSeconds: number;
  appliedDiscountPercent: number;
  tripStartedAt: string;
  tripCompletedAt: string;
  idempotencyKey: string;
}

export interface LockScheduledCaptainLiveInput {
  poolId: string;
  captainId: string;
  tripId: string;
  reservationId?: string | null;
  idempotencyKey: string;
}

/**
 * Pure loose-coupling server execution port (zero live DB client or network imports).
 * Production/Staging callers inject concrete RPC/OSRM adapters ONLY when liveDbBound === true;
 * otherwise every handler remains strictly Fail-Closed with HTTP 501 SANDBOX_MODE_LIVE_DB_UNBOUND.
 */
export interface CorideLiveExecutorPort {
  createTrip?: (input: CreateTripLiveInput) => Promise<CorideLiveExecutorOutcome>;
  transitionTripStatus?: (input: TransitionTripStatusLiveInput) => Promise<CorideLiveExecutorOutcome>;
  boardPassenger?: (input: BoardPassengerLiveInput) => Promise<CorideLiveExecutorOutcome>;
  dropoffPassenger?: (input: DropoffPassengerLiveInput) => Promise<CorideLiveExecutorOutcome>;
  upsertLegStatement?: (input: UpsertLegStatementLiveInput) => Promise<CorideLiveExecutorOutcome>;
  matchCandidates?: (input: { tripId: string; captainId: string; maxCount?: number }) => Promise<CorideLiveExecutorOutcome>;
  reserveSeat?: (input: {
    tripId: string;
    passengerId: string;
    seatsRequested: number;
    consentSnapshot: Record<string, unknown>;
    idempotencyKey: string;
  }) => Promise<CorideLiveExecutorOutcome>;
  releaseSeat?: (input: {
    reservationId: string;
    actorId: string;
    targetStage: 'CANCELLED' | 'NO_SHOW';
    idempotencyKey: string;
  }) => Promise<CorideLiveExecutorOutcome>;
  manualShortTripJoin?: (input: Record<string, unknown>) => Promise<CorideLiveExecutorOutcome>;
  setCaptainState?: (input: {
    captainId: string;
    action: 'TRANSITION_STATE' | 'RECOVER_OFFLINE_PRIVATE_TRIP';
    currentState: CaptainVehicleState;
    targetState?: CaptainVehicleState;
    activeTripId?: string | null;
    captainConfirmedReadiness?: boolean;
    captainExplicitlyEndedPrivateTrip?: boolean;
    recoveryConfirmation?: string;
    voluntaryCaptainOverride?: boolean;
    idempotencyKey: string;
  }) => Promise<CorideLiveExecutorOutcome>;
  recordTripEndTimer?: (input: {
    captainId: string;
    tripId: string;
    passengerRequestId: string;
    plannedEndAt: string;
    hasRecordedEnd: boolean;
    elapsedMinutes?: number;
    chimeTriggered?: boolean;
    popupShown?: boolean;
    idempotencyKey: string;
  }) => Promise<CorideLiveExecutorOutcome>;
  enqueueScheduledPool?: (input: Record<string, unknown>) => Promise<CorideLiveExecutorOutcome>;
  confirmScheduledRider?: (input: { poolId: string; requesterId: string; idempotencyKey: string }) => Promise<CorideLiveExecutorOutcome>;
  lockScheduledCaptain?: (input: LockScheduledCaptainLiveInput) => Promise<CorideLiveExecutorOutcome>;
  cancelScheduledPool?: (input: { poolId: string; actorId: string; reason?: string; idempotencyKey: string }) => Promise<CorideLiveExecutorOutcome>;
  advanceScheduledReminders?: (input: { actorId: string; batchLimit: number; idempotencyKey: string }) => Promise<CorideLiveExecutorOutcome>;
  getParticipantStatement?: (input: { actorId: string; actorRole?: string; tripId?: string; limit?: number }) => Promise<CorideLiveExecutorOutcome>;
  verifyOsrmRoute?: (input: {
    tripId: string;
    captainId: string;
    candidateId: string;
    pickupLat: number;
    pickupLng: number;
    dropoffLat: number;
    dropoffLng: number;
    pickupH3: string;
    dropoffH3: string;
    requestedSeats: number;
  }) => Promise<CorideLiveExecutorOutcome>;
}

/**
 * Fail-Closed dispatcher: delegates to injected `executor` ONLY when `deps.liveDbBound === true`
 * and the specific executor method is present; otherwise returns the exact 501 Sandbox outcome.
 */
export async function dispatchLiveOrSandbox501<TInput>(opts: {
  deps: Pick<CorideSandboxRouteDeps, 'liveDbBound'>;
  executor?: (input: TInput) => Promise<CorideLiveExecutorOutcome>;
  payload: TInput;
  targetRpc: string;
  sandboxBody: Record<string, unknown>;
}): Promise<CorideRouteOutcome> {
  if (opts.deps.liveDbBound !== true || typeof opts.executor !== 'function') {
    return { status: 501, headers: { ...NO_STORE_HEADERS }, body: opts.sandboxBody };
  }
  try {
    const res = await opts.executor(opts.payload);
    const safeStatus = ALLOWED_LIVE_STATUSES.has(res.status) ? res.status : 503;
    return {
      status: safeStatus,
      headers: { ...NO_STORE_HEADERS },
      body: {
        ...res.body,
        liveDbConnected: true,
        targetRpc: opts.targetRpc,
        doctrine: buildCorideDoctrineEnvelope(),
      },
    };
  } catch {
    return {
      status: 503,
      headers: { ...NO_STORE_HEADERS },
      body: {
        ok: false,
        reason: 'LIVE_EXECUTOR_ERROR',
        liveDbConnected: true,
        targetRpc: opts.targetRpc,
        doctrine: buildCorideDoctrineEnvelope(),
      },
    };
  }
}

import type { LatLngPoint } from '../types';
import type {
  CorideLiveExecutorHttpStatus,
  CorideLiveExecutorOutcome,
  CorideLiveExecutorPort,
} from './coride-live-executor-port';
import { fetchAndVerifyOsrmRouteSafely } from './osrm-server-adapter';
import {
  normalizeCorideRpcPayloadToCamelCase,
  resolveCorideRpcErrorStatus,
} from './coride-rpc-response-mapper';

export interface CorideRpcTransportResult {
  data: unknown;
  error: { message?: string; code?: string } | null;
}

/** Pure injected transport supplied by Staging/Prod caller (zero live DB SDK imports inside sector). */
export type CorideRpcTransport = (fnName: string, params: Record<string, unknown>) => Promise<CorideRpcTransportResult>;

export type CorideOsrmLiveVerifier = (
  input: Parameters<NonNullable<CorideLiveExecutorPort['verifyOsrmRoute']>>[0],
) => Promise<CorideLiveExecutorOutcome>;

export interface CorideOsrmAdapterConfig {
  baseUrl: string;
  allowedHosts: readonly string[];
  allowHttpOnAllowlistedHost?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  resolveTripRouteContext?: (tripId: string) => Promise<{
    origin: LatLngPoint;
    destination: LatLngPoint;
    baselineDistanceMeters?: number;
    maxDetourRatio?: number;
    expectedHeadingDegrees?: number;
    maxHeadingDeltaDegrees?: number;
  } | null>;
}

export interface CorideRpcAdapterDeps {
  callRpc: CorideRpcTransport;
  osrmVerifier?: CorideOsrmLiveVerifier;
  osrmConfig?: CorideOsrmAdapterConfig;
  workerId?: string;
}

/** Single source of truth for exact SQL RPC parameter names & order across migrations init..b21. */
export const CORIDE_RPC_SIGNATURE_MANIFEST = Object.freeze({
  coride_create_trip_atomic: Object.freeze([
    'p_captain_id', 'p_origin_lat', 'p_origin_lng', 'p_destination_lat', 'p_destination_lng',
    'p_origin_h3', 'p_destination_h3', 'p_corridor_h3_cells', 'p_polyline', 'p_route_source',
    'p_route_version', 'p_distance_meters', 'p_duration_seconds', 'p_heading_degrees',
    'p_passenger_seat_capacity', 'p_pricing_snapshot', 'p_shared_discount_matrix',
    'p_is_private_offplatform', 'p_idempotency_key',
  ] as const),
  coride_transition_trip_status_atomic: Object.freeze(['p_trip_id', 'p_captain_id', 'p_target_status'] as const),
  coride_board_passenger_atomic: Object.freeze([
    'p_trip_id', 'p_reservation_id', 'p_captain_id', 'p_pickup_lat', 'p_pickup_lng',
    'p_dropoff_lat', 'p_dropoff_lng', 'p_leg_distance_meters', 'p_leg_duration_seconds', 'p_boarded_at',
  ] as const),
  coride_dropoff_passenger_atomic: Object.freeze([
    'p_trip_id', 'p_reservation_id', 'p_captain_id', 'p_solo_distance_meters', 'p_shared_distance_meters',
    'p_solo_duration_seconds', 'p_shared_duration_seconds', 'p_applied_discount_percent',
    'p_enforce_first_passenger_until_last', 'p_completed_at',
  ] as const),
  coride_upsert_leg_statement_atomic: Object.freeze([
    'p_trip_id', 'p_reservation_id', 'p_passenger_id', 'p_pickup_order', 'p_dropoff_order',
    'p_pickup_lat', 'p_pickup_lng', 'p_dropoff_lat', 'p_dropoff_lng', 'p_solo_distance_meters',
    'p_shared_distance_meters', 'p_solo_duration_seconds', 'p_shared_duration_seconds',
    'p_applied_discount_percent', 'p_trip_started_at', 'p_trip_completed_at', 'p_captain_id',
  ] as const),
  coride_match_candidates_h3_atomic: Object.freeze(['p_trip_id', 'p_captain_id', 'p_max_count'] as const),
  coride_reserve_seat_atomic: Object.freeze([
    'p_trip_id', 'p_passenger_id', 'p_seats_requested', 'p_consent_snapshot', 'p_idempotency_key',
  ] as const),
  coride_release_seat_atomic: Object.freeze([
    'p_reservation_id', 'p_actor_id', 'p_target_stage', 'p_idempotency_key',
  ] as const),
  coride_manual_join_with_location_atomic: Object.freeze([
    'p_trip_id', 'p_captain_id', 'p_passenger_id', 'p_passenger_request_id', 'p_passenger_lat',
    'p_passenger_lng', 'p_passenger_h3', 'p_measured_distance_meters', 'p_direction_aligned',
    'p_both_consented_and_acked', 'p_activated_at', 'p_idempotency_key',
  ] as const),
  coride_set_captain_state_atomic: Object.freeze([
    'p_captain_id', 'p_target_state', 'p_active_trip_id', 'p_is_private_offplatform',
    'p_captain_confirmed_readiness', 'p_captain_ended_private_trip', 'p_recovery_confirmation', 'p_voluntary_override',
  ] as const),
  coride_record_trip_end_timer_audit_atomic: Object.freeze([
    'p_captain_id', 'p_trip_id', 'p_passenger_request_id', 'p_elapsed_minutes', 'p_chime_triggered', 'p_popup_shown',
  ] as const),
  coride_enqueue_scheduled_pool_atomic: Object.freeze([
    'p_requester_id', 'p_desired_departure_at', 'p_origin_lat', 'p_origin_lng', 'p_destination_lat',
    'p_destination_lng', 'p_origin_h3', 'p_destination_h3', 'p_requested_seats', 'p_idempotency_key',
    'p_rider_atomic_id', 'p_rider_atomic_seq', 'p_ad_exchange_consent_id',
  ] as const),
  coride_confirm_scheduled_rider_atomic: Object.freeze(['p_pool_id', 'p_requester_id'] as const),
  coride_lock_scheduled_captain_atomic: Object.freeze(['p_pool_id', 'p_captain_id', 'p_trip_id', 'p_reservation_id'] as const),
  coride_cancel_scheduled_pool_atomic: Object.freeze(['p_pool_id', 'p_requester_id'] as const),
  coride_advance_scheduled_reminder_window_atomic: Object.freeze(['p_batch_limit', 'p_worker_id'] as const),
  coride_get_participant_statement_atomic: Object.freeze(['p_actor_id', 'p_actor_role', 'p_trip_id', 'p_limit'] as const),
} as const);

export type CorideRpcFunctionName = keyof typeof CORIDE_RPC_SIGNATURE_MANIFEST;

const ALLOWED_STATEMENT_ROLES = new Set(['CAPTAIN', 'DRIVER', 'RIDER', 'ADMIN', 'OWNER']);

/** Deterministic Fail-Closed mapper from raw SQL RPC transport result to camelCase HTTP outcome without leaking DB errors. */
export function mapCorideRpcResultToHttpOutcome(
  res: CorideRpcTransportResult,
  opts?: { createdOnSuccess?: boolean },
): CorideLiveExecutorOutcome {
  if (res.error) return { status: 503, body: { ok: false, reason: 'LIVE_RPC_TRANSPORT_ERROR' } };
  if (!res.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
    return { status: 503, body: { ok: false, reason: 'INVALID_LIVE_RPC_RESPONSE' } };
  }
  const payload = res.data as Record<string, unknown>;
  if (payload.ok === true) {
    const status: CorideLiveExecutorHttpStatus = opts?.createdOnSuccess && payload.idempotent_replay !== true ? 201 : 200;
    const normalized = normalizeCorideRpcPayloadToCamelCase(payload);
    return { status, body: { ...normalized, ok: true } };
  }
  if (payload.ok === false) {
    const code = typeof payload.code === 'string' && payload.code.trim() ? payload.code.trim() : 'LIVE_RPC_REJECTED';
    const normalized = normalizeCorideRpcPayloadToCamelCase(payload);
    return { status: resolveCorideRpcErrorStatus(code), body: { ...normalized, ok: false, reason: code } };
  }
  return { status: 503, body: { ok: false, reason: 'INVALID_LIVE_RPC_RESPONSE' } };
}

async function invokeRpc(
  callRpc: CorideRpcTransport,
  fnName: CorideRpcFunctionName,
  params: Record<string, unknown>,
  opts?: { createdOnSuccess?: boolean },
): Promise<CorideLiveExecutorOutcome> {
  try {
    return mapCorideRpcResultToHttpOutcome(await callRpc(fnName, params), opts);
  } catch {
    return { status: 503, body: { ok: false, reason: 'LIVE_RPC_TRANSPORT_ERROR' } };
  }
}

/** Pure loose-coupling adapter implementing all 18 `CorideLiveExecutorPort` methods over an injected RPC transport. */
export function createCorideRpcExecutorAdapter(deps: CorideRpcAdapterDeps): Required<CorideLiveExecutorPort> {
  const { callRpc } = deps;
  return {
    createTrip: (i) => invokeRpc(callRpc, 'coride_create_trip_atomic', {
      p_captain_id: i.captainId, p_origin_lat: i.originLat, p_origin_lng: i.originLng,
      p_destination_lat: i.destinationLat, p_destination_lng: i.destinationLng,
      p_origin_h3: i.originH3, p_destination_h3: i.destinationH3, p_corridor_h3_cells: i.corridorH3Cells,
      p_polyline: i.polyline, p_route_source: i.routeSource, p_route_version: i.routeVersion,
      p_distance_meters: i.distanceMeters, p_duration_seconds: i.durationSeconds,
      p_heading_degrees: i.headingDegrees, p_passenger_seat_capacity: i.passengerSeatCapacity,
      p_pricing_snapshot: i.pricingSnapshot, p_shared_discount_matrix: i.sharedDiscountMatrix,
      p_is_private_offplatform: i.isPrivateOffplatform, p_idempotency_key: i.idempotencyKey,
    }, { createdOnSuccess: true }),

    transitionTripStatus: (i) => invokeRpc(callRpc, 'coride_transition_trip_status_atomic', {
      p_trip_id: i.tripId, p_captain_id: i.captainId, p_target_status: i.targetStatus,
    }),

    boardPassenger: (i) => invokeRpc(callRpc, 'coride_board_passenger_atomic', {
      p_trip_id: i.tripId, p_reservation_id: i.reservationId, p_captain_id: i.captainId,
      p_pickup_lat: i.pickupLat, p_pickup_lng: i.pickupLng, p_dropoff_lat: i.dropoffLat, p_dropoff_lng: i.dropoffLng,
      p_leg_distance_meters: i.legDistanceMeters, p_leg_duration_seconds: i.legDurationSeconds, p_boarded_at: i.boardedAt,
    }),

    dropoffPassenger: (i) => invokeRpc(callRpc, 'coride_dropoff_passenger_atomic', {
      p_trip_id: i.tripId, p_reservation_id: i.reservationId, p_captain_id: i.captainId,
      p_solo_distance_meters: i.soloDistanceMeters, p_shared_distance_meters: i.sharedDistanceMeters,
      p_solo_duration_seconds: i.soloDurationSeconds, p_shared_duration_seconds: i.sharedDurationSeconds,
      p_applied_discount_percent: i.appliedDiscountPercent,
      p_enforce_first_passenger_until_last: i.enforceFirstPassengerUntilLast, p_completed_at: i.completedAt,
    }),

    upsertLegStatement: (i) => invokeRpc(callRpc, 'coride_upsert_leg_statement_atomic', {
      p_trip_id: i.tripId, p_reservation_id: i.reservationId, p_passenger_id: i.passengerId,
      p_pickup_order: i.pickupOrder, p_dropoff_order: i.dropoffOrder, p_pickup_lat: i.pickupLat,
      p_pickup_lng: i.pickupLng, p_dropoff_lat: i.dropoffLat, p_dropoff_lng: i.dropoffLng,
      p_solo_distance_meters: i.soloDistanceMeters, p_shared_distance_meters: i.sharedDistanceMeters,
      p_solo_duration_seconds: i.soloDurationSeconds, p_shared_duration_seconds: i.sharedDurationSeconds,
      p_applied_discount_percent: i.appliedDiscountPercent, p_trip_started_at: i.tripStartedAt,
      p_trip_completed_at: i.tripCompletedAt, p_captain_id: i.captainId,
    }),

    matchCandidates: (i) => invokeRpc(callRpc, 'coride_match_candidates_h3_atomic', {
      p_trip_id: i.tripId, p_captain_id: i.captainId, p_max_count: i.maxCount ?? 5,
    }),

    reserveSeat: (i) => invokeRpc(callRpc, 'coride_reserve_seat_atomic', {
      p_trip_id: i.tripId, p_passenger_id: i.passengerId, p_seats_requested: i.seatsRequested,
      p_consent_snapshot: i.consentSnapshot, p_idempotency_key: i.idempotencyKey,
    }, { createdOnSuccess: true }),

    releaseSeat: (i) => invokeRpc(callRpc, 'coride_release_seat_atomic', {
      p_reservation_id: i.reservationId, p_actor_id: i.actorId,
      p_target_stage: i.targetStage, p_idempotency_key: i.idempotencyKey,
    }),

    manualShortTripJoin: async (i) => {
      const passengerId = typeof i.passengerId === 'string' ? i.passengerId.trim() : '';
      if (!passengerId) return { status: 400, body: { ok: false, reason: 'MISSING_PASSENGER_ID' } };
      return invokeRpc(callRpc, 'coride_manual_join_with_location_atomic', {
        p_trip_id: i.tripId, p_captain_id: i.captainId, p_passenger_id: passengerId,
        p_passenger_request_id: i.passengerRequestId, p_passenger_lat: i.passengerLat,
        p_passenger_lng: i.passengerLng, p_passenger_h3: i.passengerH3,
        p_measured_distance_meters: i.distanceToMasterCorridorMeters,
        p_direction_aligned: i.directionAlignedWithoutReverse === true,
        p_both_consented_and_acked: i.passengerConsentRecorded === true && i.captainAcknowledgmentRecorded === true,
        p_activated_at: i.activatedAt, p_idempotency_key: i.idempotencyKey,
      });
    },

    setCaptainState: (i) => {
      const isRecovery = i.action === 'RECOVER_OFFLINE_PRIVATE_TRIP';
      const sqlRecovery = isRecovery && (i.recoveryConfirmation === 'COMPLETED_OR_ENDED' || i.recoveryConfirmation === 'STILL_ONGOING')
        ? i.recoveryConfirmation : null;
      const targetState = isRecovery
        ? (i.recoveryConfirmation === 'COMPLETED_OR_ENDED' ? 'AVAILABLE' : 'OFFLINE_PRIVATE_TRIP')
        : (i.targetState ?? i.currentState);
      return invokeRpc(callRpc, 'coride_set_captain_state_atomic', {
        p_captain_id: i.captainId, p_target_state: targetState, p_active_trip_id: i.activeTripId ?? null,
        p_is_private_offplatform: targetState === 'OFFLINE_PRIVATE_TRIP',
        p_captain_confirmed_readiness: i.captainConfirmedReadiness === true,
        p_captain_ended_private_trip: i.captainExplicitlyEndedPrivateTrip === true || sqlRecovery === 'COMPLETED_OR_ENDED',
        p_recovery_confirmation: sqlRecovery, p_voluntary_override: i.voluntaryCaptainOverride === true,
      });
    },

    recordTripEndTimer: (i) => invokeRpc(callRpc, 'coride_record_trip_end_timer_audit_atomic', {
      p_captain_id: i.captainId, p_trip_id: i.tripId, p_passenger_request_id: i.passengerRequestId,
      p_elapsed_minutes: i.elapsedMinutes ?? 0,
      p_chime_triggered: i.chimeTriggered === true, p_popup_shown: i.popupShown === true,
    }),

    enqueueScheduledPool: (i) => invokeRpc(callRpc, 'coride_enqueue_scheduled_pool_atomic', {
      p_requester_id: i.requesterId, p_desired_departure_at: i.desiredDepartureAt,
      p_origin_lat: i.originLat, p_origin_lng: i.originLng, p_destination_lat: i.destinationLat,
      p_destination_lng: i.destinationLng, p_origin_h3: i.originH3, p_destination_h3: i.destinationH3,
      p_requested_seats: i.requestedSeats, p_idempotency_key: i.idempotencyKey,
      p_rider_atomic_id: typeof i.riderAtomicId === 'string' ? i.riderAtomicId : null,
      p_rider_atomic_seq: typeof i.riderAtomicSeq === 'number' ? i.riderAtomicSeq : null,
      p_ad_exchange_consent_id: typeof i.adExchangeConsentId === 'string' ? i.adExchangeConsentId : null,
    }, { createdOnSuccess: true }),

    confirmScheduledRider: (i) => invokeRpc(callRpc, 'coride_confirm_scheduled_rider_atomic', {
      p_pool_id: i.poolId, p_requester_id: i.requesterId,
    }),

    lockScheduledCaptain: (i) => invokeRpc(callRpc, 'coride_lock_scheduled_captain_atomic', {
      p_pool_id: i.poolId, p_captain_id: i.captainId, p_trip_id: i.tripId, p_reservation_id: i.reservationId ?? null,
    }),

    cancelScheduledPool: (i) => invokeRpc(callRpc, 'coride_cancel_scheduled_pool_atomic', {
      p_pool_id: i.poolId, p_requester_id: i.actorId,
    }),

    advanceScheduledReminders: (i) => invokeRpc(callRpc, 'coride_advance_scheduled_reminder_window_atomic', {
      p_batch_limit: i.batchLimit, p_worker_id: deps.workerId ?? i.actorId,
    }),

    getParticipantStatement: async (i) => {
      const actorRole = typeof i.actorRole === 'string' ? i.actorRole.trim().toUpperCase() : '';
      if (!ALLOWED_STATEMENT_ROLES.has(actorRole)) return { status: 400, body: { ok: false, reason: 'INVALID_ACTOR_SCOPE' } };
      return invokeRpc(callRpc, 'coride_get_participant_statement_atomic', {
        p_actor_id: i.actorId, p_actor_role: actorRole, p_trip_id: i.tripId ?? null, p_limit: i.limit ?? 20,
      });
    },

    verifyOsrmRoute: async (i) => {
      if (deps.osrmVerifier) {
        const res = await deps.osrmVerifier(i);
        return { status: res.status, body: { ...res.body, autoAcceptAllowed: false, llmUsed: false, piiStripped: true } };
      }
      if (!deps.osrmConfig) {
        return { status: 503, body: { ok: false, reason: 'OSRM_ADAPTER_UNBOUND', verified: false, autoAcceptAllowed: false, llmUsed: false, piiStripped: true } };
      }
      const ctx = deps.osrmConfig.resolveTripRouteContext ? await deps.osrmConfig.resolveTripRouteContext(i.tripId) : null;
      const pickup: LatLngPoint = { lat: i.pickupLat, lng: i.pickupLng };
      const dropoff: LatLngPoint = { lat: i.dropoffLat, lng: i.dropoffLng };
      const res = await fetchAndVerifyOsrmRouteSafely({
        baseUrl: deps.osrmConfig.baseUrl, allowedHosts: deps.osrmConfig.allowedHosts,
        allowHttpOnAllowlistedHost: deps.osrmConfig.allowHttpOnAllowlistedHost,
        timeoutMs: deps.osrmConfig.timeoutMs, fetchImpl: deps.osrmConfig.fetchImpl,
        origin: ctx ? ctx.origin : pickup, destination: ctx ? ctx.destination : dropoff,
        waypoints: ctx ? [pickup, dropoff] : undefined,
        baselineDistanceMeters: ctx?.baselineDistanceMeters, maxDetourRatio: ctx?.maxDetourRatio,
        expectedHeadingDegrees: ctx?.expectedHeadingDegrees, maxHeadingDeltaDegrees: ctx?.maxHeadingDeltaDegrees,
      });
      return {
        status: res.check.verified ? 200 : 503,
        body: {
          ok: res.check.verified, verified: res.check.verified, reason: res.urlRejectedReason ?? res.check.reason,
          autoAcceptAllowed: false, llmUsed: false, piiStripped: true, check: res.check, polyline: res.polyline,
        },
      };
    },
  };
}

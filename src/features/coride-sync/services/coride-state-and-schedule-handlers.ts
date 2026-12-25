import type { CaptainVehicleState, CorideScheduledPoolRecord } from '../types';
import type { PrivateTripRecoveryConfirmation, ScheduledPoolLifecycleDecision } from '../phase4-types';
import { CORIDE_NO_STORE_HEADERS, type CorideRouteOutcome, type CorideSandboxRouteDeps } from './coride-api-handlers';
import {
  evaluateCorideApiGate, isAllowedCorideRole, isCaptainCorideRole,
  isCorideSyncEnabledFromEnv, isHealthMonitorCorideRole, isValidCorideIdempotencyKey,
} from './coride-gate';
import { evaluateOfflinePrivateTripRecovery, evaluateTripEndTimerPopup } from './coride-operational-controls';
import { isStrictUuid } from './coride-route-validators';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import {
  evaluateScheduledPoolTransition, evaluateVehicleStateTransition, resolveScheduledWindowStage,
} from './phase4-state-and-schedule';
import { dispatchLiveOrSandbox501 } from './coride-live-executor-port';
import { containsForbiddenClientPricingKey, readBoundedJsonBody } from './strict-payload-guard';

const VEHICLE_STATES = new Set<CaptainVehicleState>(['AVAILABLE', 'RESERVED', 'ON_TRIP', 'COMPLETED', 'OFFLINE_PRIVATE_TRIP']);
const RECOVERY_CHOICES = new Set<PrivateTripRecoveryConfirmation>(['COMPLETED_OR_ENDED', 'STILL_ONGOING', 'PENDING_CONFIRMATION']);

export type CaptainStateRouteAction = 'TRANSITION_STATE' | 'RECOVER_OFFLINE_PRIVATE_TRIP' | 'TRIP_END_10M_TIMER_CHECK';
export type ScheduledPoolRouteAction = 'CONFIRM_RIDER' | 'LOCK_CAPTAIN' | 'CANCEL_POOL' | 'ADVANCE_REMINDERS';

export interface ValidatedCaptainStateAction {
  valid: boolean;
  errorCode?: string;
  action?: CaptainStateRouteAction;
  currentState?: CaptainVehicleState;
  targetState?: CaptainVehicleState;
  activeTripId?: string | null;
  activeReservationsCount?: number;
  remainingBoardedPassengers?: number;
  captainConfirmedReadiness?: boolean;
  captainExplicitlyEndedPrivateTrip?: boolean;
  voluntaryCaptainOverride?: boolean;
  recoveryConfirmation?: PrivateTripRecoveryConfirmation;
  passengerRequestId?: string;
  plannedEndAt?: string;
  hasRecordedEnd?: boolean;
}

export interface ValidatedScheduledPoolAction {
  valid: boolean;
  errorCode?: string;
  action?: ScheduledPoolRouteAction;
  poolId?: string;
  tripId?: string;
  reservationId?: string;
  autoCreateReservation?: boolean;
  minutesUntilDeparture?: number;
  riderConfirmed?: boolean;
  captainLocked?: boolean;
  batchLimit?: number;
  reason?: string;
}

const outcome = (status: number, body: Record<string, unknown>, extra?: Record<string, string>): CorideRouteOutcome => ({
  status,
  headers: { ...CORIDE_NO_STORE_HEADERS, ...(extra ?? {}) },
  body,
});

const asNonNegInt = (value: unknown, fallback = 0): number | null =>
  value === undefined ? fallback : typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;

export function validateCaptainStateActionPayload(input: { body: Record<string, unknown>; idempotencyKey: unknown }): ValidatedCaptainStateAction {
  if (typeof input.idempotencyKey !== 'string' || !isValidCorideIdempotencyKey(input.idempotencyKey)) return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  if (containsForbiddenClientPricingKey(input.body)) return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  const b = input.body;
  const rawAction = typeof b.action === 'string' ? b.action.trim().toUpperCase() : '';
  if (rawAction === 'TRANSITION_STATE') {
    const currentState = typeof b.currentState === 'string' ? b.currentState.trim().toUpperCase() : '';
    const targetState = typeof b.targetState === 'string' ? b.targetState.trim().toUpperCase() : '';
    if (!VEHICLE_STATES.has(currentState as CaptainVehicleState) || !VEHICLE_STATES.has(targetState as CaptainVehicleState)) {
      return { valid: false, errorCode: 'INVALID_VEHICLE_STATE' };
    }
    const activeCount = asNonNegInt(b.activeReservationsCount, 0);
    const boardedCount = asNonNegInt(b.remainingBoardedPassengers, 0);
    if (activeCount === null || boardedCount === null) return { valid: false, errorCode: 'INVALID_PASSENGER_COUNTS' };
    if (b.activeTripId !== undefined && b.activeTripId !== null && !isStrictUuid(b.activeTripId)) return { valid: false, errorCode: 'INVALID_TRIP_ID' };
    return {
      valid: true, action: 'TRANSITION_STATE', currentState: currentState as CaptainVehicleState, targetState: targetState as CaptainVehicleState,
      activeTripId: typeof b.activeTripId === 'string' ? b.activeTripId.trim() : null,
      activeReservationsCount: activeCount, remainingBoardedPassengers: boardedCount,
      captainConfirmedReadiness: b.captainConfirmedReadiness === true,
      captainExplicitlyEndedPrivateTrip: b.captainExplicitlyEndedPrivateTrip === true,
      voluntaryCaptainOverride: b.voluntaryCaptainOverride === true,
    };
  }
  if (rawAction === 'RECOVER_OFFLINE_PRIVATE_TRIP') {
    const currentState = typeof b.currentState === 'string' ? b.currentState.trim().toUpperCase() : '';
    const recovery = typeof b.recoveryConfirmation === 'string' ? b.recoveryConfirmation.trim().toUpperCase() : '';
    if (!VEHICLE_STATES.has(currentState as CaptainVehicleState)) return { valid: false, errorCode: 'INVALID_VEHICLE_STATE' };
    if (!RECOVERY_CHOICES.has(recovery as PrivateTripRecoveryConfirmation)) return { valid: false, errorCode: 'INVALID_RECOVERY_CONFIRMATION' };
    const activeCount = asNonNegInt(b.activeReservationsCount, 0);
    const boardedCount = asNonNegInt(b.remainingBoardedPassengers, 0);
    if (activeCount === null || boardedCount === null) return { valid: false, errorCode: 'INVALID_PASSENGER_COUNTS' };
    return {
      valid: true, action: 'RECOVER_OFFLINE_PRIVATE_TRIP', currentState: currentState as CaptainVehicleState,
      recoveryConfirmation: recovery as PrivateTripRecoveryConfirmation,
      captainConfirmedReadiness: b.captainConfirmedReadiness === true,
      activeReservationsCount: activeCount, remainingBoardedPassengers: boardedCount,
    };
  }
  if (rawAction === 'TRIP_END_10M_TIMER_CHECK') {
    const tripId = typeof b.tripId === 'string' ? b.tripId.trim() : '';
    const passengerRequestId = typeof b.passengerRequestId === 'string' ? b.passengerRequestId.trim() : '';
    const plannedEndAt = typeof b.plannedEndAt === 'string' ? b.plannedEndAt.trim() : '';
    if (!isStrictUuid(tripId) || !passengerRequestId || !Number.isFinite(Date.parse(plannedEndAt))) {
      return { valid: false, errorCode: 'INVALID_TIMER_CHECK_PAYLOAD' };
    }
    return {
      valid: true, action: 'TRIP_END_10M_TIMER_CHECK', activeTripId: tripId,
      passengerRequestId, plannedEndAt, hasRecordedEnd: b.hasRecordedEnd === true || b.tripStillActive === false,
    };
  }
  return { valid: false, errorCode: 'INVALID_CAPTAIN_STATE_ACTION' };
}

export function validateScheduledPoolActionPayload(input: { body: Record<string, unknown>; idempotencyKey: unknown; nowMs?: number; hasAuthoritativePoolResolver?: boolean }): ValidatedScheduledPoolAction {
  if (typeof input.idempotencyKey !== 'string' || !isValidCorideIdempotencyKey(input.idempotencyKey)) return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  if (containsForbiddenClientPricingKey(input.body)) return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  const b = input.body;
  const rawAction = typeof b.action === 'string' ? b.action.trim().toUpperCase() : '';
  if (rawAction === 'ADVANCE_REMINDERS') {
    const limit = b.batchLimit === undefined ? 25 : b.batchLimit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) return { valid: false, errorCode: 'INVALID_BATCH_LIMIT' };
    return { valid: true, action: 'ADVANCE_REMINDERS', batchLimit: limit };
  }
  if (rawAction !== 'CONFIRM_RIDER' && rawAction !== 'LOCK_CAPTAIN' && rawAction !== 'CANCEL_POOL') return { valid: false, errorCode: 'INVALID_SCHEDULED_POOL_ACTION' };
  const poolId = typeof b.poolId === 'string' ? b.poolId.trim() : '';
  if (!isStrictUuid(poolId)) return { valid: false, errorCode: 'INVALID_POOL_ID' };
  let tripId: string | undefined;
  let reservationId: string | undefined;
  const autoCreateReservation = b.autoCreateReservation === true;
  if (rawAction === 'LOCK_CAPTAIN') {
    tripId = typeof b.tripId === 'string' ? b.tripId.trim() : '';
    const rawRes = typeof b.reservationId === 'string' ? b.reservationId.trim() : '';
    if (!isStrictUuid(tripId)) return { valid: false, errorCode: 'INVALID_TRIP_ID' };
    if (rawRes) { if (!isStrictUuid(rawRes)) return { valid: false, errorCode: 'INVALID_RESERVATION_ID' }; reservationId = rawRes; }
    else if (!autoCreateReservation) return { valid: false, errorCode: 'INVALID_RESERVATION_ID' };
  }
  let minutesUntilDeparture: number | undefined;
  if (typeof b.minutesUntilDeparture === 'number' && Number.isFinite(b.minutesUntilDeparture)) minutesUntilDeparture = b.minutesUntilDeparture;
  else if (typeof b.desiredDepartureAt === 'string' && Number.isFinite(Date.parse(b.desiredDepartureAt))) minutesUntilDeparture = (Date.parse(b.desiredDepartureAt) - (input.nowMs ?? Date.now())) / 60_000;
  if (rawAction !== 'CANCEL_POOL' && !input.hasAuthoritativePoolResolver && (minutesUntilDeparture === undefined || minutesUntilDeparture < 0)) return { valid: false, errorCode: 'INVALID_DEPARTURE_TIMING' };
  return {
    valid: true, action: rawAction, poolId, tripId, reservationId, autoCreateReservation, minutesUntilDeparture,
    riderConfirmed: b.riderConfirmed === true, captainLocked: b.captainLocked === true,
    reason: typeof b.reason === 'string' ? b.reason.trim().slice(0, 120) : undefined,
  };
}

async function runGate(
  req: Request,
  deps: CorideSandboxRouteDeps,
  cfg: { prefix: string; captainOnly: boolean },
): Promise<{ ok: true; userId: string; role: string; idempotencyKey: string; body: Record<string, unknown> } | { ok: false; outcome: CorideRouteOutcome }> {
  const env = deps.env ?? (typeof process !== 'undefined' ? process.env : {});
  if (!isCorideSyncEnabledFromEnv(env)) return { ok: false, outcome: outcome(403, { ok: false, reason: 'CORIDE_SYNC_DISABLED' }) };
  const ipLimit = deps.consumeRateLimit(`${cfg.prefix}-ip:${deps.getClientIp(req)}`, 30, 60_000);
  if (!ipLimit.allowed) return { ok: false, outcome: outcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(ipLimit.retryAfterSeconds) }) };
  const auth = await deps.verifyUser(req);
  if (auth.status === 'transient_error') return { ok: false, outcome: outcome(503, { ok: false, reason: 'AUTH_SERVICE_UNAVAILABLE' }) };
  const idempotencyKey = req.headers.get('idempotency-key')?.trim() ?? '';
  const isAuthenticated = auth.status === 'ok';
  const role = isAuthenticated ? (auth.user.role ?? '') : '';
  const roleOk = isAuthenticated ? (cfg.captainOnly ? isCaptainCorideRole(role) : isAllowedCorideRole(role) || isHealthMonitorCorideRole(role)) : false;
  const blocked = isAuthenticated && deps.isBlockedCaller ? Boolean(await deps.isBlockedCaller(auth.user.id)) : false;
  const gate = evaluateCorideApiGate({
    isFeatureEnabled: true, isAuthenticated, isRoleAllowed: roleOk, isBlockedByUserBlocks: blocked,
    hasIdempotencyKey: isValidCorideIdempotencyKey(idempotencyKey), requiresIdempotency: true,
  });
  if (!gate.allowed) return { ok: false, outcome: outcome(gate.statusCode, { ok: false, reason: gate.reason }) };
  const userId = auth.status === 'ok' ? auth.user.id : '';
  const skipUidQuota = Boolean(deps.isKnownIdempotentReplay && (await deps.isKnownIdempotentReplay({ routePrefix: cfg.prefix, userId, idempotencyKey })));
  if (!skipUidQuota) {
    const uidLimit = deps.consumeRateLimit(`${cfg.prefix}-uid:${userId}`, 20, 60_000);
    if (!uidLimit.allowed) return { ok: false, outcome: outcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(uidLimit.retryAfterSeconds) }) };
  }
  const parsed = await readBoundedJsonBody(req, 4096);
  if (!parsed.ok) return { ok: false, outcome: outcome(parsed.statusCode, { ok: false, reason: parsed.reason }) };
  return { ok: true, userId, role, idempotencyKey, body: parsed.data };
}

/** Handler for POST /api/coride-sync/captain-state (Vehicle States, OFFLINE_PRIVATE_TRIP Recovery & 10m Timer). */
export async function handleCaptainStateRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runGate(req, deps, { prefix: 'coride-captain-state', captainOnly: true });
  if (!gate.ok) return gate.outcome;
  const check = validateCaptainStateActionPayload({ body: gate.body, idempotencyKey: gate.idempotencyKey });
  if (!check.valid || !check.action) return outcome(400, { ok: false, reason: check.errorCode ?? 'INVALID_CAPTAIN_STATE_PAYLOAD' });
  const nowMs = deps.nowMs ?? Date.now();

  if (check.action === 'TRANSITION_STATE') {
    const decision = evaluateVehicleStateTransition({
      currentState: check.currentState!, targetState: check.targetState!,
      activeReservationsCount: check.activeReservationsCount ?? 0,
      remainingBoardedPassengers: check.remainingBoardedPassengers ?? 0,
      captainConfirmedReadiness: check.captainConfirmedReadiness,
      captainExplicitlyEndedPrivateTrip: check.captainExplicitlyEndedPrivateTrip,
      voluntaryCaptainOverride: check.voluntaryCaptainOverride,
    });
    if (!decision.allowed) return outcome(409, { ok: false, reason: decision.reason, decision });
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.setCaptainState, targetRpc: 'public.coride_set_captain_state_atomic',
      payload: { captainId: gate.userId, action: 'TRANSITION_STATE', currentState: check.currentState!, targetState: check.targetState!, activeTripId: check.activeTripId ?? null, captainConfirmedReadiness: check.captainConfirmedReadiness, captainExplicitlyEndedPrivateTrip: check.captainExplicitlyEndedPrivateTrip, voluntaryCaptainOverride: check.voluntaryCaptainOverride, idempotencyKey: gate.idempotencyKey },
      sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_set_captain_state_atomic', decision, doctrine: buildCorideDoctrineEnvelope() },
    });
  }

  if (check.action === 'RECOVER_OFFLINE_PRIVATE_TRIP') {
    const recovery = evaluateOfflinePrivateTripRecovery({
      captainId: gate.userId, currentState: check.currentState!, trigger: 'RECONNECT',
      confirmation: check.recoveryConfirmation!, activeReservationsCount: check.activeReservationsCount ?? 0,
      remainingBoardedPassengers: check.remainingBoardedPassengers ?? 0,
      captainConfirmedReadiness: check.captainConfirmedReadiness === true,
      recordedAt: new Date(nowMs).toISOString(),
    });
    if (check.recoveryConfirmation === 'COMPLETED_OR_ENDED' && !recovery.canReturnAvailable) {
      return outcome(409, { ok: false, reason: recovery.reason, recovery });
    }
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.setCaptainState, targetRpc: 'public.coride_set_captain_state_atomic',
      payload: { captainId: gate.userId, action: 'RECOVER_OFFLINE_PRIVATE_TRIP', currentState: check.currentState!, captainConfirmedReadiness: check.captainConfirmedReadiness === true, captainExplicitlyEndedPrivateTrip: check.recoveryConfirmation === 'COMPLETED_OR_ENDED', recoveryConfirmation: check.recoveryConfirmation, idempotencyKey: gate.idempotencyKey },
      sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_set_captain_state_atomic', recovery, doctrine: buildCorideDoctrineEnvelope() },
    });
  }

  const timer = evaluateTripEndTimerPopup({
    tripId: check.activeTripId!, requestId: check.passengerRequestId!,
    deviceReferenceTimeMs: Date.parse(check.plannedEndAt!), currentTimeMs: nowMs,
    hasRecordedEnd: check.hasRecordedEnd === true,
  });
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.recordTripEndTimer, targetRpc: 'public.coride_record_trip_end_timer_audit_atomic',
    payload: { captainId: gate.userId, tripId: check.activeTripId!, passengerRequestId: check.passengerRequestId!, plannedEndAt: check.plannedEndAt!, hasRecordedEnd: check.hasRecordedEnd === true, elapsedMinutes: Math.round(timer.elapsedMs / 60_000), chimeTriggered: timer.chimeEnabled, popupShown: timer.showEndTripPopup, idempotencyKey: gate.idempotencyKey },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_record_trip_end_timer_audit_atomic', timerDecision: timer, doctrine: buildCorideDoctrineEnvelope() },
  });
}

/** Handler for PATCH /api/coride-sync/scheduled-pool (90-60m Rider Confirm, 45-30m Captain Lock, Cancel & In-App Reminders). */
export async function handleScheduledPoolActionRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runGate(req, deps, { prefix: 'coride-scheduled-pool-action', captainOnly: false });
  if (!gate.ok) return gate.outcome;
  const check = validateScheduledPoolActionPayload({
    body: gate.body, idempotencyKey: gate.idempotencyKey, nowMs: deps.nowMs,
    hasAuthoritativePoolResolver: Boolean(deps.resolveScheduledPoolState),
  });
  if (!check.valid || !check.action) return outcome(400, { ok: false, reason: check.errorCode ?? 'INVALID_SCHEDULED_POOL_ACTION' });

  if (check.action === 'LOCK_CAPTAIN' && !isCaptainCorideRole(gate.role)) return outcome(403, { ok: false, reason: 'ROLE_FORBIDDEN' });
  if (check.action === 'ADVANCE_REMINDERS') {
    const normalizedRole = gate.role.trim().toUpperCase();
    if (normalizedRole !== 'ADMIN' && normalizedRole !== 'OWNER') return outcome(403, { ok: false, reason: 'ROLE_FORBIDDEN' });
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.advanceScheduledReminders, targetRpc: 'public.coride_advance_scheduled_reminder_window_atomic',
      payload: { actorId: gate.userId, batchLimit: check.batchLimit!, idempotencyKey: gate.idempotencyKey },
      sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_advance_scheduled_reminder_window_atomic', deliveryChannel: 'IN_APP_ONLY', externalNotificationCostMinor: 0, batchLimit: check.batchLimit, subjectTo72hPurge: true, doctrine: buildCorideDoctrineEnvelope() },
    });
  }
  if (check.action === 'CANCEL_POOL') {
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.cancelScheduledPool, targetRpc: 'public.coride_cancel_scheduled_pool_atomic',
      payload: { poolId: check.poolId!, actorId: gate.userId, reason: check.reason, idempotencyKey: gate.idempotencyKey },
      sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_cancel_scheduled_pool_atomic', penaltyMinor: 0, subjectTo72hPurge: true, doctrine: buildCorideDoctrineEnvelope() },
    });
  }

  let effectiveMins = check.minutesUntilDeparture;
  let effectiveRiderConfirmed = check.riderConfirmed === true;
  if (deps.resolveScheduledPoolState) {
    const poolRow = await deps.resolveScheduledPoolState(check.poolId!);
    if (!poolRow) return outcome(404, { ok: false, reason: 'POOL_NOT_FOUND' });
    const depMs = Date.parse(poolRow.desiredDepartureAt);
    effectiveMins = Number.isFinite(depMs) ? (depMs - (deps.nowMs ?? Date.now())) / 60_000 : -1;
    effectiveRiderConfirmed = Boolean(poolRow.riderConfirmedAt);
  }
  if (effectiveMins === undefined || !Number.isFinite(effectiveMins) || effectiveMins < 0) {
    return outcome(409, { ok: false, reason: 'INVALID_DEPARTURE_TIMING' });
  }
  const stage = resolveScheduledWindowStage(effectiveMins);
  if (check.action === 'CONFIRM_RIDER') {
    if (stage !== 'RIDER_CONFIRMATION_90_TO_60M') return outcome(409, { ok: false, reason: 'OUTSIDE_RIDER_CONFIRM_WINDOW_90_60M', stage });
    const decision = evaluateScheduledPoolTransition({ minutesUntilDeparture: effectiveMins, riderConfirmed: true, captainLocked: false });
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.confirmScheduledRider, targetRpc: 'public.coride_confirm_scheduled_rider_atomic',
      payload: { poolId: check.poolId!, requesterId: gate.userId, idempotencyKey: gate.idempotencyKey },
      sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_confirm_scheduled_rider_atomic', stage, decision, deliveryChannel: 'IN_APP_ONLY', subjectTo72hPurge: true, doctrine: buildCorideDoctrineEnvelope() },
    });
  }

  if (stage !== 'CAPTAIN_LOCK_45_TO_30M') return outcome(409, { ok: false, reason: 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M', stage });
  if (!effectiveRiderConfirmed) return outcome(409, { ok: false, reason: 'RIDER_NOT_CONFIRMED_YET', stage });
  const decision: ScheduledPoolLifecycleDecision = evaluateScheduledPoolTransition({
    minutesUntilDeparture: effectiveMins, riderConfirmed: true, captainLocked: true,
  });
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.lockScheduledCaptain, targetRpc: 'public.coride_lock_scheduled_captain_atomic',
    payload: { poolId: check.poolId!, captainId: gate.userId, tripId: check.tripId!, reservationId: check.reservationId ?? null, idempotencyKey: gate.idempotencyKey },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_lock_scheduled_captain_atomic', stage, decision, deliveryChannel: 'IN_APP_ONLY', subjectTo72hPurge: true, doctrine: buildCorideDoctrineEnvelope() },
  });
}

export interface InAppScheduledReminderEvent {
  poolId: string;
  requesterId: string;
  reminderGate: 'RIDER_CONFIRM_90_60M' | 'CAPTAIN_LOCK_45_30M';
  nextPoolStatus: 'RIDER_CONFIRM_WINDOW' | 'CAPTAIN_LOCK_WINDOW';
  deliveryChannel: 'IN_APP_ONLY';
  externalNotificationCostMinor: 0;
  minutesUntilDeparture: number;
}

/** Deterministic in-memory companion advancing 6-72h scheduled pool reminder gates (90-60m & 45-30m) without external push cost. */
export function evaluateDueScheduledPoolReminderBatch(
  records: readonly CorideScheduledPoolRecord[],
  nowMs: number,
): { updatedRecords: CorideScheduledPoolRecord[]; reminders: InAppScheduledReminderEvent[] } {
  const reminders: InAppScheduledReminderEvent[] = [];
  const updatedRecords = records.map((rec) => {
    const depMs = Date.parse(rec.desiredDepartureAt);
    if (!Number.isFinite(depMs)) return { ...rec };
    const mins = (depMs - nowMs) / 60_000;
    const stage = resolveScheduledWindowStage(mins);
    if (rec.poolStatus === 'POOLED' && stage === 'RIDER_CONFIRMATION_90_TO_60M') {
      reminders.push({
        poolId: rec.id, requesterId: rec.requesterId, reminderGate: 'RIDER_CONFIRM_90_60M',
        nextPoolStatus: 'RIDER_CONFIRM_WINDOW', deliveryChannel: 'IN_APP_ONLY',
        externalNotificationCostMinor: 0, minutesUntilDeparture: Math.round(mins),
      });
      return { ...rec, poolStatus: 'RIDER_CONFIRM_WINDOW' as const, nextTransitionAt: new Date(depMs - 45 * 60_000).toISOString() };
    }
    if (rec.poolStatus === 'RIDER_CONFIRM_WINDOW' && rec.riderConfirmedAt && stage === 'CAPTAIN_LOCK_45_TO_30M') {
      reminders.push({
        poolId: rec.id, requesterId: rec.requesterId, reminderGate: 'CAPTAIN_LOCK_45_30M',
        nextPoolStatus: 'CAPTAIN_LOCK_WINDOW', deliveryChannel: 'IN_APP_ONLY',
        externalNotificationCostMinor: 0, minutesUntilDeparture: Math.round(mins),
      });
      return { ...rec, poolStatus: 'CAPTAIN_LOCK_WINDOW' as const, nextTransitionAt: new Date(depMs - 30 * 60_000).toISOString() };
    }
    return { ...rec };
  });
  return { updatedRecords, reminders };
}

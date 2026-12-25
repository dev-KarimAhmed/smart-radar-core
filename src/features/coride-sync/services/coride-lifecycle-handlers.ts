import {
  CORIDE_MAX_SEATS_SANITY_CAP,
  type CaptainPricingSnapshot,
  type CorideTripStatus,
} from '../types';
import { CORIDE_NO_STORE_HEADERS, type CorideRouteOutcome, type CorideSandboxRouteDeps } from './coride-api-handlers';
import { evaluateCorideApiGate, isCaptainCorideRole, isCorideSyncEnabledFromEnv, isValidCorideIdempotencyKey } from './coride-gate';
import { dispatchLiveOrSandbox501, type BoardPassengerLiveInput, type CreateTripLiveInput, type DropoffPassengerLiveInput, type UpsertLegStatementLiveInput } from './coride-live-executor-port';
import { isStrictUuid } from './coride-route-validators';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { computeCorideH3Cell, isValidCorideH3Cell, isValidGeoCoordinate } from './h3-spatial';
import { containsForbiddenClientPricingKey, readBoundedJsonBody, validateAndFreezeCaptainPricingSnapshot } from './strict-payload-guard';

const ALLOWED_TRIP_STATUSES = new Set<CorideTripStatus>(['OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED']);
const ALLOWED_ROUTE_SOURCES = new Set(['OSRM', 'FALLBACK_HAVERSINE']);
const PLATFORM_FORBIDDEN_KEYS = new Set([
  'platformcommission', 'commissionpercent', 'platformfee', 'disputefee', 'penaltyamount',
  'platformimposeddiscountpercent', 'platformimposedpenaltyamount', 'userrestrictionflag',
  'shadowbanflag', '__proto__', 'prototype', 'constructor',
]);

export type BoardingRouteAction = 'BOARD_PASSENGER' | 'DROPOFF_PASSENGER' | 'UPSERT_LEG_STATEMENT';

const outcome = (status: number, body: Record<string, unknown>, extra?: Record<string, string>): CorideRouteOutcome => ({
  status, headers: { ...CORIDE_NO_STORE_HEADERS, ...(extra ?? {}) }, body,
});

function hasForbiddenPlatformOrProtoKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenPlatformOrProtoKey(item, depth + 1));
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (PLATFORM_FORBIDDEN_KEYS.has(k.toLowerCase().replace(/[_-]/g, ''))) return true;
    if (hasForbiddenPlatformOrProtoKey(v, depth + 1)) return true;
  }
  return false;
}

const isFiniteNonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isFinitePos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isValidIso = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && Number.isFinite(Date.parse(v));

async function runCaptainLifecycleGate(
  req: Request,
  deps: CorideSandboxRouteDeps,
  prefix: string,
  maxBytes: number,
): Promise<{ ok: true; userId: string; idempotencyKey: string; body: Record<string, unknown> } | { ok: false; outcome: CorideRouteOutcome }> {
  const env = deps.env ?? (typeof process !== 'undefined' ? process.env : {});
  if (!isCorideSyncEnabledFromEnv(env)) return { ok: false, outcome: outcome(403, { ok: false, reason: 'CORIDE_SYNC_DISABLED' }) };
  const ipLimit = deps.consumeRateLimit(`${prefix}-ip:${deps.getClientIp(req)}`, 30, 60_000);
  if (!ipLimit.allowed) return { ok: false, outcome: outcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(ipLimit.retryAfterSeconds) }) };
  const auth = await deps.verifyUser(req);
  if (auth.status === 'transient_error') return { ok: false, outcome: outcome(503, { ok: false, reason: 'AUTH_SERVICE_UNAVAILABLE' }) };
  const idempotencyKey = req.headers.get('idempotency-key')?.trim() ?? '';
  const isAuthenticated = auth.status === 'ok';
  const roleOk = isAuthenticated ? isCaptainCorideRole(auth.user.role) : false;
  const blocked = isAuthenticated && deps.isBlockedCaller ? Boolean(await deps.isBlockedCaller(auth.user.id)) : false;
  const decision = evaluateCorideApiGate({
    isFeatureEnabled: true, isAuthenticated, isRoleAllowed: roleOk, isBlockedByUserBlocks: blocked,
    hasIdempotencyKey: isValidCorideIdempotencyKey(idempotencyKey), requiresIdempotency: true,
  });
  if (!decision.allowed) return { ok: false, outcome: outcome(decision.statusCode, { ok: false, reason: decision.reason }) };
  const userId = auth.status === 'ok' ? auth.user.id : '';
  const skipUidQuota = Boolean(deps.isKnownIdempotentReplay && (await deps.isKnownIdempotentReplay({ routePrefix: prefix, userId, idempotencyKey })));
  if (!skipUidQuota) {
    const uidLimit = deps.consumeRateLimit(`${prefix}-uid:${userId}`, 20, 60_000);
    if (!uidLimit.allowed) return { ok: false, outcome: outcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(uidLimit.retryAfterSeconds) }) };
  }
  const parsed = await readBoundedJsonBody(req, maxBytes);
  if (!parsed.ok) return { ok: false, outcome: outcome(parsed.statusCode, { ok: false, reason: parsed.reason }) };
  return { ok: true, userId, idempotencyKey, body: parsed.data };
}

async function verifyCaptainOwnsTrip(tripId: string, captainId: string, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome | null> {
  if (deps.requirePairwiseBlockCheck && !deps.resolveTripCaptainId) return outcome(503, { ok: false, reason: 'CAPTAIN_OWNERSHIP_UNBOUND' });
  if (!deps.resolveTripCaptainId) return null;
  const ownerId = await deps.resolveTripCaptainId(tripId);
  if (!ownerId) return outcome(404, { ok: false, reason: 'TRIP_NOT_FOUND' });
  return ownerId !== captainId ? outcome(403, { ok: false, reason: 'UNAUTHORIZED_CAPTAIN' }) : null;
}

export function validateCreateTripPayload(input: {
  body: Record<string, unknown>;
  captainId: string;
  idempotencyKey: string;
}): { valid: true; normalized: CreateTripLiveInput } | { valid: false; errorCode: string } {
  if (!isValidCorideIdempotencyKey(input.idempotencyKey)) return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  if (hasForbiddenPlatformOrProtoKey(input.body)) return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  const b = input.body;
  if (
    typeof b.originLat !== 'number' || typeof b.originLng !== 'number' ||
    typeof b.destinationLat !== 'number' || typeof b.destinationLng !== 'number' ||
    !isValidGeoCoordinate(b.originLat, b.originLng) || !isValidGeoCoordinate(b.destinationLat, b.destinationLng)
  ) return { valid: false, errorCode: 'INVALID_COORDINATES' };

  const expectedOriginH3 = computeCorideH3Cell(b.originLat, b.originLng);
  const expectedDestH3 = computeCorideH3Cell(b.destinationLat, b.destinationLng);
  const originH3 = typeof b.originH3 === 'string' ? b.originH3.trim() : expectedOriginH3;
  const destinationH3 = typeof b.destinationH3 === 'string' ? b.destinationH3.trim() : expectedDestH3;
  if (!isValidCorideH3Cell(originH3) || originH3 !== expectedOriginH3) return { valid: false, errorCode: 'ORIGIN_H3_MISMATCH' };
  if (!isValidCorideH3Cell(destinationH3) || destinationH3 !== expectedDestH3) return { valid: false, errorCode: 'DESTINATION_H3_MISMATCH' };

  if (!Array.isArray(b.corridorH3Cells) || b.corridorH3Cells.length === 0 || b.corridorH3Cells.length > 2500) {
    return { valid: false, errorCode: 'INVALID_CORRIDOR_H3_CELLS' };
  }
  const corridorH3Cells: string[] = [];
  for (const cell of b.corridorH3Cells) {
    if (typeof cell !== 'string' || !isValidCorideH3Cell(cell.trim())) return { valid: false, errorCode: 'INVALID_CORRIDOR_H3_CELLS' };
    corridorH3Cells.push(cell.trim());
  }
  const polyline = typeof b.polyline === 'string' ? b.polyline.trim() : '';
  if (!polyline || polyline.length > 16384) return { valid: false, errorCode: 'INVALID_POLYLINE' };
  const routeSource = typeof b.routeSource === 'string' ? b.routeSource.trim().toUpperCase() : '';
  if (!ALLOWED_ROUTE_SOURCES.has(routeSource)) return { valid: false, errorCode: 'INVALID_ROUTE_SOURCE' };
  const routeVersion = typeof b.routeVersion === 'string' && b.routeVersion.trim().length > 0 ? b.routeVersion.trim().slice(0, 64) : 'v1';
  if (!isFinitePos(b.distanceMeters) || !isFinitePos(b.durationSeconds)) return { valid: false, errorCode: 'INVALID_ROUTE_METRICS' };
  if (typeof b.headingDegrees !== 'number' || !Number.isFinite(b.headingDegrees) || b.headingDegrees < 0 || b.headingDegrees >= 360) {
    return { valid: false, errorCode: 'INVALID_HEADING_DEGREES' };
  }
  if (
    typeof b.passengerSeatCapacity !== 'number' || !Number.isInteger(b.passengerSeatCapacity) ||
    b.passengerSeatCapacity < 1 || b.passengerSeatCapacity > CORIDE_MAX_SEATS_SANITY_CAP
  ) return { valid: false, errorCode: 'INVALID_SEAT_CAPACITY' };

  if (!b.pricingSnapshot || typeof b.pricingSnapshot !== 'object' || Array.isArray(b.pricingSnapshot)) {
    return { valid: false, errorCode: 'INVALID_PRICING_SNAPSHOT' };
  }
  let frozenPricing: Readonly<CaptainPricingSnapshot>;
  try {
    frozenPricing = validateAndFreezeCaptainPricingSnapshot(b.pricingSnapshot as CaptainPricingSnapshot, input.captainId);
  } catch (err) {
    return { valid: false, errorCode: err instanceof Error ? err.message : 'INVALID_PRICING_SNAPSHOT' };
  }
  const sharedDiscountMatrix =
    b.sharedDiscountMatrix && typeof b.sharedDiscountMatrix === 'object' && !Array.isArray(b.sharedDiscountMatrix)
      ? (b.sharedDiscountMatrix as Record<string, unknown>)
      : {};

  return {
    valid: true,
    normalized: {
      captainId: input.captainId, originLat: b.originLat, originLng: b.originLng,
      destinationLat: b.destinationLat, destinationLng: b.destinationLng,
      originH3, destinationH3, corridorH3Cells, polyline,
      routeSource: routeSource as 'OSRM' | 'FALLBACK_HAVERSINE', routeVersion,
      distanceMeters: b.distanceMeters, durationSeconds: b.durationSeconds, headingDegrees: b.headingDegrees,
      passengerSeatCapacity: b.passengerSeatCapacity, pricingSnapshot: frozenPricing,
      sharedDiscountMatrix, isPrivateOffplatform: b.isPrivateOffplatform === true,
      idempotencyKey: input.idempotencyKey,
    },
  };
}

export function validateTransitionTripStatusPayload(input: {
  body: Record<string, unknown>;
  idempotencyKey: string;
}): { valid: true; tripId: string; targetStatus: CorideTripStatus } | { valid: false; errorCode: string } {
  if (!isValidCorideIdempotencyKey(input.idempotencyKey)) return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  if (containsForbiddenClientPricingKey(input.body)) return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  const tripId = typeof input.body.tripId === 'string' ? input.body.tripId.trim() : '';
  if (!isStrictUuid(tripId)) return { valid: false, errorCode: 'INVALID_TRIP_ID' };
  const targetStatus = typeof input.body.targetStatus === 'string' ? input.body.targetStatus.trim().toUpperCase() : '';
  if (!ALLOWED_TRIP_STATUSES.has(targetStatus as CorideTripStatus)) return { valid: false, errorCode: 'INVALID_TARGET_STATUS' };
  return { valid: true, tripId, targetStatus: targetStatus as CorideTripStatus };
}

export function validateBoardingActionPayload(input: {
  body: Record<string, unknown>;
  captainId: string;
  idempotencyKey: string;
}):
  | { valid: true; action: 'BOARD_PASSENGER'; payload: BoardPassengerLiveInput }
  | { valid: true; action: 'DROPOFF_PASSENGER'; payload: DropoffPassengerLiveInput }
  | { valid: true; action: 'UPSERT_LEG_STATEMENT'; payload: UpsertLegStatementLiveInput }
  | { valid: false; errorCode: string } {
  if (!isValidCorideIdempotencyKey(input.idempotencyKey)) return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  if (containsForbiddenClientPricingKey(input.body)) return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  const b = input.body;
  const action = typeof b.action === 'string' ? b.action.trim().toUpperCase() : '';
  const tripId = typeof b.tripId === 'string' ? b.tripId.trim() : '';
  const reservationId = typeof b.reservationId === 'string' ? b.reservationId.trim() : '';
  if (!isStrictUuid(tripId)) return { valid: false, errorCode: 'INVALID_TRIP_ID' };
  if (!isStrictUuid(reservationId)) return { valid: false, errorCode: 'INVALID_RESERVATION_ID' };

  if (action === 'BOARD_PASSENGER') {
    if (
      typeof b.pickupLat !== 'number' || typeof b.pickupLng !== 'number' ||
      typeof b.dropoffLat !== 'number' || typeof b.dropoffLng !== 'number' ||
      !isValidGeoCoordinate(b.pickupLat, b.pickupLng) || !isValidGeoCoordinate(b.dropoffLat, b.dropoffLng)
    ) return { valid: false, errorCode: 'INVALID_COORDINATES' };
    if (!isFiniteNonNeg(b.legDistanceMeters) || !isFiniteNonNeg(b.legDurationSeconds)) return { valid: false, errorCode: 'INVALID_LEG_METRICS' };
    const boardedAt = b.boardedAt === undefined ? new Date().toISOString() : b.boardedAt;
    if (!isValidIso(boardedAt)) return { valid: false, errorCode: 'INVALID_TIMESTAMP' };
    return {
      valid: true, action: 'BOARD_PASSENGER',
      payload: {
        tripId, reservationId, captainId: input.captainId,
        pickupLat: b.pickupLat, pickupLng: b.pickupLng, dropoffLat: b.dropoffLat, dropoffLng: b.dropoffLng,
        legDistanceMeters: b.legDistanceMeters, legDurationSeconds: b.legDurationSeconds,
        boardedAt, idempotencyKey: input.idempotencyKey,
      },
    };
  }

  if (action === 'DROPOFF_PASSENGER') {
    if (
      !isFiniteNonNeg(b.soloDistanceMeters) || !isFiniteNonNeg(b.sharedDistanceMeters) ||
      !isFiniteNonNeg(b.soloDurationSeconds) || !isFiniteNonNeg(b.sharedDurationSeconds)
    ) return { valid: false, errorCode: 'INVALID_LEG_METRICS' };
    const appliedDiscountPercent = b.appliedDiscountPercent === undefined ? 0 : b.appliedDiscountPercent;
    if (typeof appliedDiscountPercent !== 'number' || !Number.isFinite(appliedDiscountPercent) || appliedDiscountPercent < 0 || appliedDiscountPercent > 100) {
      return { valid: false, errorCode: 'INVALID_APPLIED_DISCOUNT_PERCENT' };
    }
    const completedAt = b.completedAt === undefined ? new Date().toISOString() : b.completedAt;
    if (!isValidIso(completedAt)) return { valid: false, errorCode: 'INVALID_TIMESTAMP' };
    return {
      valid: true, action: 'DROPOFF_PASSENGER',
      payload: {
        tripId, reservationId, captainId: input.captainId,
        soloDistanceMeters: b.soloDistanceMeters, sharedDistanceMeters: b.sharedDistanceMeters,
        soloDurationSeconds: b.soloDurationSeconds, sharedDurationSeconds: b.sharedDurationSeconds,
        appliedDiscountPercent, enforceFirstPassengerUntilLast: b.enforceFirstPassengerUntilLast !== false,
        completedAt, idempotencyKey: input.idempotencyKey,
      },
    };
  }

  if (action === 'UPSERT_LEG_STATEMENT') {
    const passengerId = typeof b.passengerId === 'string' ? b.passengerId.trim() : '';
    if (!isStrictUuid(passengerId)) return { valid: false, errorCode: 'INVALID_PASSENGER_ID' };
    if (
      typeof b.pickupOrder !== 'number' || !Number.isInteger(b.pickupOrder) || b.pickupOrder < 1 ||
      typeof b.dropoffOrder !== 'number' || !Number.isInteger(b.dropoffOrder) || b.dropoffOrder <= b.pickupOrder
    ) return { valid: false, errorCode: 'INVALID_BOARDING_ORDER' };
    if (
      typeof b.pickupLat !== 'number' || typeof b.pickupLng !== 'number' ||
      typeof b.dropoffLat !== 'number' || typeof b.dropoffLng !== 'number' ||
      !isValidGeoCoordinate(b.pickupLat, b.pickupLng) || !isValidGeoCoordinate(b.dropoffLat, b.dropoffLng)
    ) return { valid: false, errorCode: 'INVALID_COORDINATES' };
    if (
      !isFiniteNonNeg(b.soloDistanceMeters) || !isFiniteNonNeg(b.sharedDistanceMeters) ||
      !isFiniteNonNeg(b.soloDurationSeconds) || !isFiniteNonNeg(b.sharedDurationSeconds)
    ) return { valid: false, errorCode: 'INVALID_LEG_METRICS' };
    const appliedDiscountPercent = b.appliedDiscountPercent === undefined ? 0 : b.appliedDiscountPercent;
    if (typeof appliedDiscountPercent !== 'number' || !Number.isFinite(appliedDiscountPercent) || appliedDiscountPercent < 0 || appliedDiscountPercent > 100) {
      return { valid: false, errorCode: 'INVALID_APPLIED_DISCOUNT_PERCENT' };
    }
    if (!isValidIso(b.tripStartedAt) || !isValidIso(b.tripCompletedAt)) return { valid: false, errorCode: 'INVALID_TIMESTAMP' };
    return {
      valid: true, action: 'UPSERT_LEG_STATEMENT',
      payload: {
        tripId, reservationId, passengerId, captainId: input.captainId,
        pickupOrder: b.pickupOrder, dropoffOrder: b.dropoffOrder,
        pickupLat: b.pickupLat, pickupLng: b.pickupLng, dropoffLat: b.dropoffLat, dropoffLng: b.dropoffLng,
        soloDistanceMeters: b.soloDistanceMeters, sharedDistanceMeters: b.sharedDistanceMeters,
        soloDurationSeconds: b.soloDurationSeconds, sharedDurationSeconds: b.sharedDurationSeconds,
        appliedDiscountPercent, tripStartedAt: b.tripStartedAt, tripCompletedAt: b.tripCompletedAt,
        idempotencyKey: input.idempotencyKey,
      },
    };
  }
  return { valid: false, errorCode: 'INVALID_BOARDING_ACTION' };
}

/** Handler for POST /api/coride-sync/trips (Captain-only, b17 coride_create_trip_atomic, Sandbox 501 / Live Port). */
export async function handleCreateTripRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCaptainLifecycleGate(req, deps, 'coride-trips-create', 32_768);
  if (!gate.ok) return gate.outcome;
  const check = validateCreateTripPayload({ body: gate.body, captainId: gate.userId, idempotencyKey: gate.idempotencyKey });
  if (!check.valid) return outcome(400, { ok: false, reason: check.errorCode });
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.createTrip, payload: check.normalized,
    targetRpc: 'public.coride_create_trip_atomic',
    sandboxBody: {
      ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false,
      targetRpc: 'public.coride_create_trip_atomic', agreementChannel: 'VERBAL_OFF_SYSTEM',
      systemConsentGateEnforced: false, platformCommissionPercent: 0, doctrine: buildCorideDoctrineEnvelope(),
    },
  });
}

/** Handler for PATCH /api/coride-sync/trips (Captain-only, b12 coride_transition_trip_status_atomic, Sandbox 501 / Live Port). */
export async function handleTransitionTripStatusRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCaptainLifecycleGate(req, deps, 'coride-trips-status', 4096);
  if (!gate.ok) return gate.outcome;
  const check = validateTransitionTripStatusPayload({ body: gate.body, idempotencyKey: gate.idempotencyKey });
  if (!check.valid) return outcome(400, { ok: false, reason: check.errorCode });
  const ownerErr = await verifyCaptainOwnsTrip(check.tripId, gate.userId, deps);
  if (ownerErr) return ownerErr;
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.transitionTripStatus,
    payload: { tripId: check.tripId, captainId: gate.userId, targetStatus: check.targetStatus, idempotencyKey: gate.idempotencyKey },
    targetRpc: 'public.coride_transition_trip_status_atomic',
    sandboxBody: {
      ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false,
      targetRpc: 'public.coride_transition_trip_status_atomic', targetStatus: check.targetStatus,
      doctrine: buildCorideDoctrineEnvelope(),
    },
  });
}

/** Handler for POST /api/coride-sync/boarding (Captain-only, b17 board/dropoff & b14/b20 leg statement, Sandbox 501 / Live Port). */
export async function handleBoardingActionRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCaptainLifecycleGate(req, deps, 'coride-boarding', 8192);
  if (!gate.ok) return gate.outcome;
  const check = validateBoardingActionPayload({ body: gate.body, captainId: gate.userId, idempotencyKey: gate.idempotencyKey });
  if (!check.valid) return outcome(400, { ok: false, reason: check.errorCode });
  const ownerErr = await verifyCaptainOwnsTrip(check.payload.tripId, gate.userId, deps);
  if (ownerErr) return ownerErr;
  if (check.action === 'BOARD_PASSENGER') {
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.boardPassenger, payload: check.payload,
      targetRpc: 'public.coride_board_passenger_atomic',
      sandboxBody: {
        ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false,
        targetRpc: 'public.coride_board_passenger_atomic', agreementChannel: 'VERBAL_OFF_SYSTEM',
        systemConsentGateEnforced: false, platformCommissionPercent: 0, doctrine: buildCorideDoctrineEnvelope(),
      },
    });
  }
  if (check.action === 'DROPOFF_PASSENGER') {
    return dispatchLiveOrSandbox501({
      deps, executor: deps.liveExecutor?.dropoffPassenger, payload: check.payload,
      targetRpc: 'public.coride_dropoff_passenger_atomic',
      sandboxBody: {
        ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false,
        targetRpc: 'public.coride_dropoff_passenger_atomic', enforceFirstPassengerUntilLast: check.payload.enforceFirstPassengerUntilLast,
        platformCommissionPercent: 0, doctrine: buildCorideDoctrineEnvelope(),
      },
    });
  }
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.upsertLegStatement, payload: check.payload,
    targetRpc: 'public.coride_upsert_leg_statement_atomic',
    sandboxBody: {
      ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false,
      targetRpc: 'public.coride_upsert_leg_statement_atomic', subjectTo72hPurge: true,
      platformCommissionPercent: 0, doctrine: buildCorideDoctrineEnvelope(),
    },
  });
}

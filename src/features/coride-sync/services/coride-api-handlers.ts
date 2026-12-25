import {
  CORIDE_MAX_SEATS_SANITY_CAP,
  CORIDE_SYNC_FEATURE_FLAG_ENV,
  type CorideTripRecord,
} from '../types';
import {
  evaluateCorideApiGate, isAllowedCorideRole, isCaptainCorideRole,
  isCorideSyncEnabledFromEnv, isHealthMonitorCorideRole, isValidCorideIdempotencyKey,
} from './coride-gate';
import {
  isStrictUuid, validateManualJoinExtraGuards, validateStrictManualJoinPayload,
  validateStrictReleasePayload, validateStrictScheduledPoolPayload,
} from './coride-route-validators';
import { evaluateManualShortTripJoinFromTripGeometry } from './osrm-and-manual-join';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { dispatchLiveOrSandbox501, type CorideLiveExecutorPort } from './coride-live-executor-port';
import { containsForbiddenClientPricingKey, readBoundedJsonBody, validateStrictReservationPayload } from './strict-payload-guard';

export const CORIDE_NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export interface CorideRateLimitResult { allowed: boolean; retryAfterSeconds: number; }
export interface CorideScheduledPoolSnapshot { desiredDepartureAt: string; riderConfirmedAt: string | null; poolStatus: string; }

export type CorideAuthCheckResult =
  | { status: 'ok'; user: { id: string; role?: string | null } }
  | { status: 'unauthorized' | 'unauthenticated' }
  | { status: 'transient_error' };

export interface CorideSandboxRouteDeps {
  env?: Record<string, string | undefined>;
  nowMs?: number;
  getClientIp: (req: Request) => string;
  consumeRateLimit: (key: string, max: number, windowMs: number) => CorideRateLimitResult;
  verifyUser: (req: Request) => Promise<CorideAuthCheckResult>;
  /** Deprecated legacy caller hook kept only for test contract compatibility; never a platform ban (0% neutrality). */
  isBlockedCaller?: (userId: string) => Promise<boolean> | boolean;
  isBlockedPair?: (userA: string, userB: string) => Promise<boolean> | boolean;
  resolveTripCaptainId?: (tripId: string) => Promise<string | null> | string | null;
  resolveTripMatchState?: (tripId: string) => Promise<{ captainId: string; passengerSeatCapacity: number; availablePassengerSeats: number } | null> | { captainId: string; passengerSeatCapacity: number; availablePassengerSeats: number } | null;
  resolveTripForManualJoin?: (tripId: string) => Promise<CorideTripRecord | null> | CorideTripRecord | null;
  requireAuthoritativeGeometry?: boolean;
  requirePairwiseBlockCheck?: boolean;
  liveDbBound?: boolean;
  liveExecutor?: CorideLiveExecutorPort;
  resolveScheduledPoolState?: (poolId: string) => Promise<CorideScheduledPoolSnapshot | null> | CorideScheduledPoolSnapshot | null;
  isKnownIdempotentReplay?: (params: { routePrefix: string; userId: string; idempotencyKey: string }) => Promise<boolean> | boolean;
}

export interface CorideRouteOutcome { status: number; headers: Record<string, string>; body: Record<string, unknown>; }

interface RouteGateConfig {
  rateLimitPrefix: string; ipLimitPerMin: number; uidLimitPerMin: number; captainOnly: boolean;
  allowHealthMonitorRoles?: boolean; requiresIdempotency: boolean; parseBody: boolean; maxBodyBytes?: number; includeFlagsOnDisabled?: boolean;
}

function jsonOutcome(status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>): CorideRouteOutcome {
  return { status, headers: { ...CORIDE_NO_STORE_HEADERS, ...(extraHeaders ?? {}) }, body };
}

async function runCorideRouteGate(
  req: Request,
  deps: CorideSandboxRouteDeps,
  cfg: RouteGateConfig,
): Promise<
  | { ok: true; userId: string; role: string; idempotencyKey: string; data: Record<string, unknown> }
  | { ok: false; outcome: CorideRouteOutcome }
> {
  const env = deps.env ?? (typeof process !== 'undefined' ? process.env : {});
  if (!isCorideSyncEnabledFromEnv(env)) {
    const decision = evaluateCorideApiGate({
      isFeatureEnabled: false, isAuthenticated: false, isBlockedByUserBlocks: false,
      hasIdempotencyKey: false, requiresIdempotency: cfg.requiresIdempotency,
    });
    return {
      ok: false,
      outcome: jsonOutcome(
        decision.statusCode,
        cfg.includeFlagsOnDisabled
          ? { ok: false, reason: decision.reason, flags: CORIDE_SYNC_FEATURE_FLAG_ENV }
          : { ok: false, reason: decision.reason },
      ),
    };
  }

  const ip = deps.getClientIp(req);
  const ipLimit = deps.consumeRateLimit(`${cfg.rateLimitPrefix}-ip:${ip}`, cfg.ipLimitPerMin, 60_000);
  if (!ipLimit.allowed) {
    return { ok: false, outcome: jsonOutcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(ipLimit.retryAfterSeconds) }) };
  }

  const authResult = await deps.verifyUser(req);
  if (authResult.status === 'transient_error') {
    return { ok: false, outcome: jsonOutcome(503, { ok: false, reason: 'AUTH_SERVICE_UNAVAILABLE' }) };
  }

  const idempotencyKey = req.headers.get('idempotency-key')?.trim() ?? '';
  const isAuthenticated = authResult.status === 'ok';
  const roleOk = isAuthenticated
    ? (cfg.captainOnly
        ? isCaptainCorideRole(authResult.user.role)
        : cfg.allowHealthMonitorRoles
          ? isHealthMonitorCorideRole(authResult.user.role)
          : isAllowedCorideRole(authResult.user.role))
    : false;
  const blocked =
    isAuthenticated && deps.isBlockedCaller ? Boolean(await deps.isBlockedCaller(authResult.user.id)) : false;

  const decision = evaluateCorideApiGate({
    isFeatureEnabled: true, isAuthenticated, isRoleAllowed: roleOk, isBlockedByUserBlocks: blocked,
    hasIdempotencyKey: cfg.requiresIdempotency ? isValidCorideIdempotencyKey(idempotencyKey) : false,
    requiresIdempotency: cfg.requiresIdempotency,
  });
  if (!decision.allowed) {
    return { ok: false, outcome: jsonOutcome(decision.statusCode, { ok: false, reason: decision.reason }) };
  }

  const userId = authResult.status === 'ok' ? authResult.user.id : ''; const role = authResult.status === 'ok' ? (authResult.user.role ?? '') : '';
  const skipUidQuota =
    cfg.requiresIdempotency &&
    Boolean(idempotencyKey) &&
    Boolean(deps.isKnownIdempotentReplay) &&
    Boolean(await deps.isKnownIdempotentReplay!({ routePrefix: cfg.rateLimitPrefix, userId, idempotencyKey }));
  if (!skipUidQuota) {
    const uidLimit = deps.consumeRateLimit(`${cfg.rateLimitPrefix}-uid:${userId}`, cfg.uidLimitPerMin, 60_000);
    if (!uidLimit.allowed) {
      return { ok: false, outcome: jsonOutcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(uidLimit.retryAfterSeconds) }) };
    }
  }

  if (!cfg.parseBody) return { ok: true, userId, role, idempotencyKey, data: {} };

  const parsed = await readBoundedJsonBody(req, cfg.maxBodyBytes ?? 4096);
  if (!parsed.ok) {
    return { ok: false, outcome: jsonOutcome(parsed.statusCode, { ok: false, reason: parsed.reason }) };
  }
  return { ok: true, userId, role, idempotencyKey, data: parsed.data };
}

/** Handler for GET /api/coride-sync/health (Dual Fail-Closed + JWT + Role incl. ADMIN/OWNER + IP/UID Rate Limit). */
export async function handleHealthRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-health', ipLimitPerMin: 30, uidLimitPerMin: 30,
    captainOnly: false, allowHealthMonitorRoles: true, requiresIdempotency: false,
    parseBody: false, includeFlagsOnDisabled: true,
  });
  if (!gate.ok) return gate.outcome;
  const isLive = deps.liveDbBound === true && Boolean(deps.liveExecutor);
  return jsonOutcome(200, {
    ok: true, mode: isLive ? 'LIVE_DB_BOUND' : 'SEMI_VIRTUAL_SANDBOX_ONLY', liveDbConnected: isLive,
    liveExecutorBound: Boolean(deps.liveExecutor), userBlocksEnforcedOnLiveBinding: Boolean(deps.isBlockedPair),
    authoritativeGeometryBound: Boolean(deps.resolveTripForManualJoin), reason: 'OK', doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Handler for POST /api/coride-sync/match/candidates (Captain-only, 3-5 PII-free batch, Sandbox 501). */
export async function handleMatchCandidatesRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-match', ipLimitPerMin: 30, uidLimitPerMin: 20,
    captainOnly: true, requiresIdempotency: false, parseBody: true, maxBodyBytes: 4096,
  });
  if (!gate.ok) return gate.outcome;
  if (containsForbiddenClientPricingKey(gate.data)) {
    return jsonOutcome(400, { ok: false, reason: 'FORBIDDEN_CLIENT_PRICING_FIELD' });
  }
  const tripId = typeof gate.data.tripId === 'string' ? gate.data.tripId.trim() : '';
  if (!isStrictUuid(tripId)) return jsonOutcome(400, { ok: false, reason: 'INVALID_TRIP_ID' });
  if (
    gate.data.maxCount !== undefined &&
    (typeof gate.data.maxCount !== 'number' || !Number.isInteger(gate.data.maxCount) || gate.data.maxCount < 1 || gate.data.maxCount > CORIDE_MAX_SEATS_SANITY_CAP)
  ) { return jsonOutcome(400, { ok: false, reason: 'INVALID_MAX_COUNT' }); }
  if ((deps.liveDbBound || deps.requirePairwiseBlockCheck) && (!deps.isBlockedPair || (!deps.resolveTripCaptainId && !deps.resolveTripMatchState))) {
    return jsonOutcome(503, { ok: false, reason: 'USER_BLOCKS_UNBOUND' });
  }
  if (deps.resolveTripMatchState) {
    const tripState = await deps.resolveTripMatchState(tripId);
    if (!tripState) return jsonOutcome(404, { ok: false, reason: 'TRIP_NOT_FOUND' });
    if (tripState.captainId !== gate.userId) return jsonOutcome(403, { ok: false, reason: 'UNAUTHORIZED_CAPTAIN' });
    if (!Number.isInteger(tripState.availablePassengerSeats) || tripState.availablePassengerSeats <= 0) {
      return jsonOutcome(200, { ok: true, scanClosed: true, reason: 'NO_AVAILABLE_SEATS_SCAN_CLOSED', availablePassengerSeats: 0, candidates: [], doctrine: buildCorideDoctrineEnvelope() });
    }
    if (typeof gate.data.maxCount === 'number' && gate.data.maxCount > tripState.passengerSeatCapacity) {
      return jsonOutcome(400, { ok: false, reason: 'INVALID_MAX_COUNT_EXCEEDS_CAPACITY' });
    }
  } else if (deps.resolveTripCaptainId) {
    const ownerCaptainId = await deps.resolveTripCaptainId(tripId);
    if (!ownerCaptainId) return jsonOutcome(404, { ok: false, reason: 'TRIP_NOT_FOUND' });
    if (ownerCaptainId !== gate.userId) return jsonOutcome(403, { ok: false, reason: 'UNAUTHORIZED_CAPTAIN' });
  }
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.matchCandidates, targetRpc: 'public.coride_match_candidates_h3_atomic',
    payload: { tripId, captainId: gate.userId, maxCount: typeof gate.data.maxCount === 'number' ? gate.data.maxCount : undefined },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_match_candidates_h3_atomic', doctrine: buildCorideDoctrineEnvelope() },
  });
}

/** Handler for POST /api/coride-sync/reservations (Fail-Closed + Strict Consent + Idempotent + Sandbox 501). */
export async function handleCreateReservationRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-reserve', ipLimitPerMin: 20, uidLimitPerMin: 10,
    captainOnly: false, requiresIdempotency: true, parseBody: true, maxBodyBytes: 8192,
  });
  if (!gate.ok) return gate.outcome;

  const tripId = typeof gate.data.tripId === 'string' ? gate.data.tripId.trim() : '';
  if (!isStrictUuid(tripId)) return jsonOutcome(400, { ok: false, reason: 'INVALID_TRIP_ID' });

  const payloadCheck = validateStrictReservationPayload({
    seatsRequested: gate.data.seatsRequested, consentSnapshot: gate.data.consentSnapshot,
    idempotencyKey: gate.idempotencyKey, expectedPassengerId: gate.userId, expectedTripId: tripId, rawBody: gate.data,
  });
  if (!payloadCheck.valid) return jsonOutcome(400, { ok: false, reason: payloadCheck.errorCode ?? 'INVALID_RESERVATION_PAYLOAD' });
  if ((deps.liveDbBound || deps.requirePairwiseBlockCheck) && (!deps.isBlockedPair || !deps.resolveTripCaptainId)) {
    return jsonOutcome(503, { ok: false, reason: 'USER_BLOCKS_UNBOUND' });
  }
  if (deps.isBlockedPair && deps.resolveTripCaptainId) {
    const captainId = await deps.resolveTripCaptainId(tripId);
    if (captainId && (await deps.isBlockedPair(captainId, gate.userId))) return jsonOutcome(403, { ok: false, reason: 'BLOCKED_PAIR' });
  }
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.reserveSeat, targetRpc: 'public.coride_reserve_seat_atomic',
    payload: { tripId, passengerId: gate.userId, seatsRequested: payloadCheck.seatsRequested!, consentSnapshot: gate.data.consentSnapshot as Record<string, unknown>, idempotencyKey: gate.idempotencyKey },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, doctrine: buildCorideDoctrineEnvelope() },
  });
}

/** Handler for POST /api/coride-sync/reservations/release (Fail-Closed + Idempotent + Sandbox 501). */
export async function handleReleaseReservationRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-release', ipLimitPerMin: 20, uidLimitPerMin: 10,
    captainOnly: false, requiresIdempotency: true, parseBody: true, maxBodyBytes: 4096,
  });
  if (!gate.ok) return gate.outcome;

  const check = validateStrictReleasePayload({ body: gate.data, idempotencyKey: gate.idempotencyKey });
  if (!check.valid) return jsonOutcome(400, { ok: false, reason: check.errorCode ?? 'INVALID_RELEASE_PAYLOAD' });
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.releaseSeat, targetRpc: 'public.coride_release_seat_atomic',
    payload: { reservationId: check.reservationId!, actorId: gate.userId, targetStage: check.targetStage!, idempotencyKey: gate.idempotencyKey },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_release_seat_atomic', doctrine: buildCorideDoctrineEnvelope() },
  });
}

/** Handler for POST /api/coride-sync/manual-join (Captain-only 150m Join + Authoritative Geometry Hook + 501). */
export async function handleManualShortTripJoinRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-manual-join', ipLimitPerMin: 20, uidLimitPerMin: 10,
    captainOnly: true, requiresIdempotency: true, parseBody: true, maxBodyBytes: 6144,
  });
  if (!gate.ok) return gate.outcome;

  const check = validateStrictManualJoinPayload({ body: gate.data, idempotencyKey: gate.idempotencyKey });
  if (!check.valid || !check.normalized) {
    return jsonOutcome(400, {
      ok: false,
      reason: check.errorCode ?? 'INVALID_MANUAL_JOIN_PAYLOAD',
      ...(check.failedConditions ? { failedConditions: check.failedConditions } : {}),
    });
  }

  if ((deps.liveDbBound || deps.requirePairwiseBlockCheck) && !deps.isBlockedPair) {
    return jsonOutcome(503, { ok: false, reason: 'USER_BLOCKS_UNBOUND' });
  }
  const extra = validateManualJoinExtraGuards({
    body: gate.data, captainId: gate.userId,
    requirePassengerId: Boolean(deps.liveDbBound || deps.requirePairwiseBlockCheck || deps.isBlockedPair),
  });
  if (!extra.ok) return jsonOutcome(400, { ok: false, reason: extra.reason });
  if (deps.isBlockedPair && extra.passengerId && (await deps.isBlockedPair(gate.userId, extra.passengerId))) {
    return jsonOutcome(403, { ok: false, reason: 'BLOCKED_PAIR' });
  }
  if (!deps.resolveTripForManualJoin && (deps.liveDbBound || deps.requireAuthoritativeGeometry)) {
    return jsonOutcome(503, { ok: false, reason: 'MANUAL_JOIN_GEOMETRY_UNBOUND' });
  }
  if (deps.resolveTripForManualJoin) {
    const trip = await deps.resolveTripForManualJoin(check.normalized.tripId);
    if (!trip) return jsonOutcome(404, { ok: false, reason: 'TRIP_NOT_FOUND' });
    if (trip.captainId !== gate.userId) return jsonOutcome(403, { ok: false, reason: 'UNAUTHORIZED_CAPTAIN' });
    const rawHeading = gate.data.passengerHeadingDegrees;
    if (typeof rawHeading !== 'number' || !Number.isFinite(rawHeading) || rawHeading < 0 || rawHeading >= 360) {
      return jsonOutcome(400, { ok: false, reason: 'MISSING_OR_INVALID_PASSENGER_HEADING' });
    }
    const geoDecision = evaluateManualShortTripJoinFromTripGeometry({
      trip, passengerRequestId: check.normalized.passengerRequestId, passengerLat: check.normalized.passengerLat,
      passengerLng: check.normalized.passengerLng, passengerH3: check.normalized.passengerH3, passengerHeadingDegrees: rawHeading,
      dropoffLat: check.normalized.dropoffLat, dropoffLng: check.normalized.dropoffLng, captainCurrentProgress: extra.captainCurrentProgress,
      passengerConsentRecorded: check.normalized.passengerConsentRecorded, captainAcknowledgmentRecorded: check.normalized.captainAcknowledgmentRecorded,
      activatedAt: check.normalized.activatedAt, idempotencyKey: check.normalized.idempotencyKey,
    });
    if (!geoDecision.allowed) {
      return jsonOutcome(400, { ok: false, reason: geoDecision.failedConditions[0] ?? 'MANUAL_SHORT_TRIP_JOIN_REJECTED', failedConditions: geoDecision.failedConditions });
    }
  }
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.manualShortTripJoin, targetRpc: 'public.coride_manual_join_with_location_atomic',
    payload: { ...check.normalized, captainId: gate.userId, passengerId: extra.passengerId || undefined, captainCurrentProgress: extra.captainCurrentProgress },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, autoSyncAllowed: false, platformImposedDiscountPercent: 0, targetRpc: 'public.coride_manual_join_atomic', locationTargetRpc: 'public.coride_manual_join_with_location_atomic', doctrine: buildCorideDoctrineEnvelope() },
  });
}

/** Handler for POST /api/coride-sync/scheduled-pool (6-72h Constitutional Window, Sandbox 501). */
export async function handleScheduledPoolRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-scheduled-pool', ipLimitPerMin: 20, uidLimitPerMin: 10,
    captainOnly: false, requiresIdempotency: true, parseBody: true, maxBodyBytes: 4096,
  });
  if (!gate.ok) return gate.outcome;
  const check = validateStrictScheduledPoolPayload({ body: gate.data, idempotencyKey: gate.idempotencyKey, nowMs: deps.nowMs });
  if (!check.valid) return jsonOutcome(400, { ok: false, reason: check.errorCode ?? 'INVALID_SCHEDULED_POOL_PAYLOAD' });
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.enqueueScheduledPool, targetRpc: 'public.coride_enqueue_scheduled_pool_atomic',
    payload: { ...check.normalized!, requesterId: gate.userId, idempotencyKey: gate.idempotencyKey },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, subjectTo72hPurge: true, doctrine: buildCorideDoctrineEnvelope() },
  });
}

/** Handler for GET /api/coride-sync/statement (Read-Only Reference Statement, 72h window, PII-free, Sandbox 501). */
export async function handleStatementRequest(req: Request, deps: CorideSandboxRouteDeps): Promise<CorideRouteOutcome> {
  const gate = await runCorideRouteGate(req, deps, {
    rateLimitPrefix: 'coride-statement', ipLimitPerMin: 30, uidLimitPerMin: 20,
    captainOnly: false, allowHealthMonitorRoles: true, requiresIdempotency: false, parseBody: false,
  });
  if (!gate.ok) return gate.outcome;
  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(req.url, 'http://localhost').searchParams;
  } catch {
    return jsonOutcome(400, { ok: false, reason: 'INVALID_STATEMENT_QUERY' });
  }
  const tripId = searchParams.get('tripId')?.trim() ?? '';
  if (tripId && !isStrictUuid(tripId)) return jsonOutcome(400, { ok: false, reason: 'INVALID_TRIP_ID' });
  const rawLimit = searchParams.get('limit')?.trim() ?? '';
  if (rawLimit) {
    const parsedLimit = Number(rawLimit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      return jsonOutcome(400, { ok: false, reason: 'INVALID_STATEMENT_LIMIT' });
    }
  }
  return dispatchLiveOrSandbox501({
    deps, executor: deps.liveExecutor?.getParticipantStatement, targetRpc: 'public.coride_get_participant_statement_atomic',
    payload: { actorId: gate.userId, actorRole: gate.role || undefined, tripId: tripId || undefined, limit: rawLimit ? Number(rawLimit) : undefined },
    sandboxBody: { ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false, targetRpc: 'public.coride_get_participant_statement_atomic', subjectTo72hPurge: true, piiStripped: true, platformCommissionPercent: 0, doctrine: buildCorideDoctrineEnvelope() },
  });
}

export {
  classifyCorideOperationMode, type CorideServerOperationMode,
  type ClassifyCorideOperationModeInput, type ClassifyCorideOperationModeResult,
} from './coride-exchange-bridge';

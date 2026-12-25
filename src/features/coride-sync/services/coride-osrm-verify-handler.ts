import { CORIDE_SYNC_FEATURE_FLAG_ENV } from '../types';
import {
  CORIDE_NO_STORE_HEADERS,
  type CorideRouteOutcome,
  type CorideSandboxRouteDeps,
} from './coride-api-handlers';
import {
  evaluateCorideApiGate,
  isAllowedCorideRole,
  isCaptainCorideRole,
  isCorideSyncEnabledFromEnv,
} from './coride-gate';
import { isStrictUuid } from './coride-route-validators';
import { buildCorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { dispatchLiveOrSandbox501 } from './coride-live-executor-port';
import { computeCorideH3Cell, isValidCorideH3Cell, isValidGeoCoordinate } from './h3-spatial';
import { containsForbiddenClientPricingKey, readBoundedJsonBody } from './strict-payload-guard';

function jsonOutcome(status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>): CorideRouteOutcome {
  return { status, headers: { ...CORIDE_NO_STORE_HEADERS, ...extraHeaders }, body };
}

/**
 * Handler for POST /api/coride-sync/osrm/verify (S6-D):
 * Captain-only Dual Fail-Closed gate bridging active-session captain devices
 * to the restricted server-side OSRM adapter (`fetchAndVerifyOsrmRouteSafely`),
 * enforcing seat-full immediate closure, H3 coordinate coherence, zero LLM, and Sandbox 501.
 */
export async function handleOsrmVerifyRequest(
  req: Request,
  deps: CorideSandboxRouteDeps,
): Promise<CorideRouteOutcome> {
  const env = deps.env ?? process.env;
  if (!isCorideSyncEnabledFromEnv(env)) {
    return jsonOutcome(403, {
      ok: false, reason: 'CORIDE_SYNC_DISABLED',
      flags: { client: env[CORIDE_SYNC_FEATURE_FLAG_ENV.client] ?? 'false', server: env[CORIDE_SYNC_FEATURE_FLAG_ENV.server] ?? 'false' },
    });
  }

  const ip = deps.getClientIp(req);
  const ipLimit = deps.consumeRateLimit(`coride-osrm-verify:ip:${ip}`, 20, 60_000);
  if (!ipLimit.allowed) {
    return jsonOutcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(Math.max(1, ipLimit.retryAfterSeconds)) });
  }

  const auth = await deps.verifyUser(req);
  if (auth.status === 'transient_error') return jsonOutcome(503, { ok: false, reason: 'AUTH_SERVICE_UNAVAILABLE' });
  if (auth.status !== 'ok') return jsonOutcome(401, { ok: false, reason: 'UNAUTHENTICATED' });

  const role = auth.user.role ?? null;
  if (!isAllowedCorideRole(role) || !isCaptainCorideRole(role)) {
    return jsonOutcome(403, { ok: false, reason: 'ROLE_FORBIDDEN' });
  }

  const blocked = deps.isBlockedCaller ? Boolean(await deps.isBlockedCaller(auth.user.id)) : false;
  const gateCheck = evaluateCorideApiGate({
    isFeatureEnabled: true,
    isAuthenticated: true,
    isRoleAllowed: true,
    isBlockedByUserBlocks: blocked,
    hasIdempotencyKey: false,
    requiresIdempotency: false,
  });
  if (!gateCheck.allowed) return jsonOutcome(gateCheck.statusCode, { ok: false, reason: gateCheck.reason });

  const uidLimit = deps.consumeRateLimit(`coride-osrm-verify:uid:${auth.user.id}`, 15, 60_000);
  if (!uidLimit.allowed) {
    return jsonOutcome(429, { ok: false, reason: 'RATE_LIMITED' }, { 'Retry-After': String(Math.max(1, uidLimit.retryAfterSeconds)) });
  }

  const parsed = await readBoundedJsonBody(req, 4096);
  if (!parsed.ok) return jsonOutcome(parsed.statusCode, { ok: false, reason: parsed.reason });
  const data = parsed.data;

  if (containsForbiddenClientPricingKey(data)) {
    return jsonOutcome(400, { ok: false, reason: 'FORBIDDEN_CLIENT_PRICING_FIELD' });
  }

  const tripId = typeof data.tripId === 'string' ? data.tripId.trim() : '';
  const candidateId = typeof data.candidateId === 'string' ? data.candidateId.trim() : '';
  if (!isStrictUuid(tripId)) return jsonOutcome(400, { ok: false, reason: 'INVALID_TRIP_ID' });
  if (!candidateId || candidateId.length > 128) return jsonOutcome(400, { ok: false, reason: 'INVALID_CANDIDATE_ID' });

  const pickupLat = data.pickupLat;
  const pickupLng = data.pickupLng;
  const dropoffLat = data.dropoffLat;
  const dropoffLng = data.dropoffLng;
  const pickupH3 = typeof data.pickupH3 === 'string' ? data.pickupH3.trim() : '';
  const dropoffH3 = typeof data.dropoffH3 === 'string' ? data.dropoffH3.trim() : '';
  const requestedSeats = data.requestedSeats;

  if (
    typeof pickupLat !== 'number' || typeof pickupLng !== 'number' ||
    typeof dropoffLat !== 'number' || typeof dropoffLng !== 'number' ||
    !isValidGeoCoordinate(pickupLat, pickupLng) || !isValidGeoCoordinate(dropoffLat, dropoffLng)
  ) {
    return jsonOutcome(400, { ok: false, reason: 'INVALID_COORDINATES' });
  }
  if (
    !isValidCorideH3Cell(pickupH3) || !isValidCorideH3Cell(dropoffH3) ||
    computeCorideH3Cell(pickupLat, pickupLng) !== pickupH3 ||
    computeCorideH3Cell(dropoffLat, dropoffLng) !== dropoffH3
  ) {
    return jsonOutcome(400, { ok: false, reason: 'H3_COORDINATE_MISMATCH' });
  }
  if (typeof requestedSeats !== 'number' || !Number.isInteger(requestedSeats) || requestedSeats < 1 || requestedSeats > 8) {
    return jsonOutcome(400, { ok: false, reason: 'INVALID_SEATS' });
  }

  if (deps.requirePairwiseBlockCheck && (!deps.isBlockedPair || (!deps.resolveTripCaptainId && !deps.resolveTripMatchState))) {
    return jsonOutcome(503, { ok: false, reason: 'USER_BLOCKS_UNBOUND' });
  }

  if (deps.resolveTripMatchState) {
    const tripState = await deps.resolveTripMatchState(tripId);
    if (!tripState) return jsonOutcome(404, { ok: false, reason: 'TRIP_NOT_FOUND' });
    if (tripState.captainId !== auth.user.id) return jsonOutcome(403, { ok: false, reason: 'UNAUTHORIZED_CAPTAIN' });
    if (!Number.isInteger(tripState.availablePassengerSeats) || tripState.availablePassengerSeats <= 0) {
      return jsonOutcome(200, {
        ok: true, scanClosed: true, reason: 'NO_AVAILABLE_SEATS_SCAN_CLOSED',
        availablePassengerSeats: 0, autoAcceptAllowed: false, llmUsed: false,
        doctrine: buildCorideDoctrineEnvelope(),
      });
    }
    if (requestedSeats > tripState.availablePassengerSeats) {
      return jsonOutcome(400, { ok: false, reason: 'INSUFFICIENT_SEATS' });
    }
  } else if (deps.resolveTripCaptainId) {
    const ownerId = await deps.resolveTripCaptainId(tripId);
    if (!ownerId) return jsonOutcome(404, { ok: false, reason: 'TRIP_NOT_FOUND' });
    if (ownerId !== auth.user.id) return jsonOutcome(403, { ok: false, reason: 'UNAUTHORIZED_CAPTAIN' });
  }

  return dispatchLiveOrSandbox501({
    deps,
    executor: deps.liveExecutor?.verifyOsrmRoute,
    targetRpc: 'fetchAndVerifyOsrmRouteSafely',
    payload: {
      tripId, captainId: auth.user.id, candidateId,
      pickupLat, pickupLng, dropoffLat, dropoffLng, pickupH3, dropoffH3, requestedSeats,
    },
    sandboxBody: {
      ok: false, reason: 'SANDBOX_MODE_LIVE_DB_UNBOUND', liveDbConnected: false,
      targetAdapter: 'fetchAndVerifyOsrmRouteSafely', autoAcceptAllowed: false, llmUsed: false,
      piiStripped: true, doctrine: buildCorideDoctrineEnvelope(),
    },
  });
}

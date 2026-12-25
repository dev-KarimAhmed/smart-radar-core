import type { CorideLiveExecutorHttpStatus } from './coride-live-executor-port';

const FORBIDDEN_RPC_CODES = new Set([
  'UNAUTHORIZED_CALLER',
  'UNAUTHORIZED_CAPTAIN',
  'UNAUTHORIZED_ACTOR',
  'UNAUTHORIZED_REQUESTER',
  'BLOCKED_PAIR',
  'SELF_RESERVATION_FORBIDDEN',
  'INVALID_ACTOR_SCOPE',
  'CAPTAIN_NOT_OWNER',
]);

const NOT_FOUND_RPC_CODES = new Set([
  'TRIP_NOT_FOUND',
  'RESERVATION_NOT_FOUND',
  'POOL_NOT_FOUND',
  'ACTIVE_BOARDED_LEG_NOT_FOUND',
  'NOT_FOUND',
]);

/** Exhaustive conflict codes emitted across migrations init..b21 mapped deterministically to HTTP 409. */
const CONFLICT_RPC_CODES = new Set([
  'INSUFFICIENT_SEATS',
  'SEATS_FULL',
  'NO_AVAILABLE_SEATS',
  'CAPTAIN_ALREADY_HAS_OPEN_TRIP',
  'CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP',
  'CAPTAIN_ON_PRIVATE_TRIP',
  'CAPTAIN_NOT_ACCEPTING_RESERVATIONS',
  'CAPTAIN_BOUND_TO_ANOTHER_TRIP',
  'CAPTAIN_NOT_ELIGIBLE_FOR_LOCK',
  'TRIP_NOT_ACCEPTING_REQUESTS',
  'TRIP_TERMINAL_STATE',
  'INVALID_TRIP_STATUS_TRANSITION',
  'ACTIVE_RESERVATIONS_PREVENT_COMPLETION',
  'ACTIVE_RESERVATIONS_PREVENT_CANCELLATION',
  'DUPLICATE_ACTIVE_RESERVATION',
  'PASSENGER_ALREADY_HAS_ACTIVE_RESERVATION',
  'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION',
  'PASSENGER_IS_ACTIVE_CAPTAIN',
  'DUPLICATE_RIDER_ATOMIC_REF',
  'MASTER_TRIP_NOT_ACTIVE',
  'IDEMPOTENCY_KEY_CONFLICT',
  'IDEMPOTENCY_PAYLOAD_MISMATCH',
  'INVALID_STATE_TRANSITION',
  'INVALID_STAGE_TRANSITION',
  'INVALID_TRIP_STATUS',
  'INVALID_COMMITMENT_STAGE',
  'PASSENGER_NOT_ON_TRIP',
  'RESERVATION_NOT_ACTIVE',
  'USE_DROPOFF_FOR_COMPLETION',
  'FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF',
  'CANNOT_RETURN_AVAILABLE_WITH_ACTIVE_PASSENGERS',
  'PRIVATE_TRIP_REQUIRES_EXPLICIT_END',
  'CAPTAIN_READINESS_CONFIRMATION_REQUIRED',
  'VOLUNTARY_CAPTAIN_OVERRIDE_REQUIRED',
  'OUTSIDE_RIDER_CONFIRM_WINDOW',
  'OUTSIDE_RIDER_CONFIRM_WINDOW_90_60M',
  'OUTSIDE_CAPTAIN_LOCK_WINDOW',
  'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M',
  'RIDER_NOT_CONFIRMED',
  'RIDER_CONFIRMATION_REQUIRED',
  'ALREADY_LOCKED_BY_ANOTHER_CAPTAIN',
  'POOL_NOT_LOCKABLE',
  'POOL_ALREADY_TERMINAL',
  'POOL_TERMINAL_STATE',
  'POOL_CANNOT_CANCEL_FROM_STATE',
  'CONFLICT',
  'DUPLICATE_ACTIVE_TRIP',
]);

const SPECIAL_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  rider_atomic_ref: 'riderAtomicRefLabel',
});

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/** Resolves exact HTTP status code (403/404/409/400) for any Co-Ride SQL RPC rejection code. */
export function resolveCorideRpcErrorStatus(code: string): CorideLiveExecutorHttpStatus {
  const normalized = code.trim().toUpperCase();
  if (FORBIDDEN_RPC_CODES.has(normalized)) return 403;
  if (NOT_FOUND_RPC_CODES.has(normalized)) return 404;
  if (CONFLICT_RPC_CODES.has(normalized)) return 409;
  return 400;
}

function snakeToCamelKey(key: string): string {
  const alias = SPECIAL_KEY_ALIASES[key];
  if (alias) return alias;
  if (!key.includes('_')) return key;
  return key.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function normalizeValue(value: unknown, depth: number): unknown {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item, depth + 1));
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(src)) {
    if (FORBIDDEN_PROTO_KEYS.has(rawKey)) continue;
    const camelKey = snakeToCamelKey(rawKey);
    if (FORBIDDEN_PROTO_KEYS.has(camelKey)) continue;
    out[camelKey] = normalizeValue(rawVal, depth + 1);
  }
  return out;
}

/**
 * Recursively normalizes PostgreSQL snake_case RPC payloads into canonical camelCase UI/TS contracts
 * (including `rider_atomic_ref -> riderAtomicRefLabel`, `scan_closed -> scanClosed`, `entries[]`, etc.).
 */
export function normalizeCorideRpcPayloadToCamelCase(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return normalizeValue(payload, 0) as Record<string, unknown>;
}

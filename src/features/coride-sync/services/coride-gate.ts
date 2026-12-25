import { getUtf8ByteLength } from '../browser-safe-utils';
import {
  CORIDE_MAX_CONSENT_JSON_BYTES,
  CORIDE_MAX_SEATS_SANITY_CAP,
  CORIDE_SYNC_FEATURE_FLAG_ENV,
  type GuardDecision,
} from '../types';
import { containsForbiddenClientPricingKey, isCompleteConsentSnapshot } from './strict-payload-guard';

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
const ALLOWED_CORIDE_ROLES = new Set(['RIDER', 'CAPTAIN', 'DRIVER']);
const CAPTAIN_CORIDE_ROLES = new Set(['CAPTAIN', 'DRIVER']);
const HEALTH_MONITOR_CORIDE_ROLES = new Set(['RIDER', 'CAPTAIN', 'DRIVER', 'ADMIN', 'OWNER']);

function isExplicitTrue(value?: string | boolean | null): boolean {
  if (value === true) return true;
  if (typeof value === 'string') {
    return value.trim().toLowerCase() === 'true';
  }
  return false;
}

/**
 * Mandatory dual fail-closed feature gate: both client and server flags MUST be explicitly true.
 */
export function isCorideSyncEnabled(params: {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
}): boolean {
  return isExplicitTrue(params.clientFlag) && isExplicitTrue(params.serverFlag);
}

export function isCorideSyncEnabledFromEnv(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): boolean {
  return isCorideSyncEnabled({
    clientFlag: env[CORIDE_SYNC_FEATURE_FLAG_ENV.client],
    serverFlag: env[CORIDE_SYNC_FEATURE_FLAG_ENV.server],
  });
}

export function isAllowedCorideRole(role: string | null | undefined): boolean {
  return typeof role === 'string' && ALLOWED_CORIDE_ROLES.has(role.trim().toUpperCase());
}

export function isCaptainCorideRole(role: string | null | undefined): boolean {
  return typeof role === 'string' && CAPTAIN_CORIDE_ROLES.has(role.trim().toUpperCase());
}

export function isHealthMonitorCorideRole(role: string | null | undefined): boolean {
  return typeof role === 'string' && HEALTH_MONITOR_CORIDE_ROLES.has(role.trim().toUpperCase());
}

export function isValidCorideIdempotencyKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && IDEMPOTENCY_KEY_REGEX.test(key.trim());
}

export function isValidCorideConsentSnapshot(
  value: unknown,
  expectedPassengerId?: string,
  expectedTripId?: string,
): boolean {
  if (!isCompleteConsentSnapshot(value, expectedPassengerId, expectedTripId)) {
    return false;
  }
  if (containsForbiddenClientPricingKey(value)) {
    return false;
  }
  try {
    const serialized = JSON.stringify(value);
    return (
      serialized.length > 0 &&
      serialized !== '{}' &&
      getUtf8ByteLength(serialized) <= CORIDE_MAX_CONSENT_JSON_BYTES
    );
  } catch {
    return false;
  }
}

export function isValidRequestedSeatCount(seats: unknown): boolean {
  return (
    typeof seats === 'number' &&
    Number.isInteger(seats) &&
    seats >= 1 &&
    seats <= CORIDE_MAX_SEATS_SANITY_CAP
  );
}

/**
 * Deterministic fail-closed API gate enforced on every /api/coride-sync/** endpoint.
 * Checks feature flag BEFORE any auth/business logic, then auth, role, user-initiated pairwise
 * `public.user_blocks` preference (NEVER platform suppression/shadowbanning), and Idempotency-Key.
 */
export function evaluateCorideApiGate(params: {
  isFeatureEnabled: boolean;
  isAuthenticated: boolean;
  isRoleAllowed?: boolean;
  /** Strictly user-initiated pairwise public.user_blocks privacy match (never a global platform ban). */
  isBlockedByUserBlocks: boolean;
  hasIdempotencyKey: boolean;
  requiresIdempotency: boolean;
}): GuardDecision {
  if (!params.isFeatureEnabled) {
    return { allowed: false, statusCode: 403, reason: 'CORIDE_SYNC_DISABLED' };
  }
  if (!params.isAuthenticated) {
    return { allowed: false, statusCode: 401, reason: 'UNAUTHENTICATED' };
  }
  if (params.isRoleAllowed === false) {
    return { allowed: false, statusCode: 403, reason: 'ROLE_FORBIDDEN' };
  }
  if (params.isBlockedByUserBlocks) {
    return { allowed: false, statusCode: 403, reason: 'USER_BLOCKED' };
  }
  if (params.requiresIdempotency && !params.hasIdempotencyKey) {
    return { allowed: false, statusCode: 400, reason: 'MISSING_IDEMPOTENCY_KEY' };
  }
  return { allowed: true, statusCode: 200, reason: 'OK' };
}

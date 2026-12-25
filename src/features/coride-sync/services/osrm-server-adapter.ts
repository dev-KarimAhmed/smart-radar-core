import type { LatLngPoint, OsrmCheckResult } from '../types';
import { isValidGeoCoordinate } from './h3-spatial';
import { verifyRouteViaOsrmSafely } from './osrm-and-manual-join';
import {
  computeRoadGeometryInitialBearing,
  computeSegmentBearingDegrees,
  decodePolylineToPoints,
} from './route-geometry';

export const CORIDE_OSRM_DEFAULT_TIMEOUT_MS = 1500 as const;
export const CORIDE_OSRM_MAX_RESPONSE_BYTES = 262_144 as const;
export const CORIDE_OSRM_MAX_WAYPOINTS = 6 as const;
const CORIDE_OSRM_MIN_TIMEOUT_MS = 200;
const CORIDE_OSRM_MAX_TIMEOUT_MS = 5000;

export interface OsrmBaseUrlValidationResult {
  valid: boolean;
  normalizedBaseUrl?: string;
  reason?: string;
}

export interface ServerOsrmFetchInput {
  baseUrl: string;
  origin: LatLngPoint;
  destination: LatLngPoint;
  /** Optional intermediate road waypoints (e.g., [pickup, dropoff]) for multi-stop road detour verification. */
  waypoints?: readonly LatLngPoint[];
  allowedHosts?: readonly string[];
  allowHttpOnAllowlistedHost?: boolean;
  timeoutMs?: number;
  baselineDistanceMeters?: number;
  maxDetourRatio?: number;
  expectedHeadingDegrees?: number;
  maxHeadingDeltaDegrees?: number;
  fetchImpl?: typeof fetch;
  onAudit?: (audit: OsrmCheckResult['auditEvent']) => void;
}

export interface ServerOsrmVerificationResult {
  check: OsrmCheckResult;
  polyline: string | null;
  urlRejectedReason?: string;
}

function isBlockedPrivateOrMetadataHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === 'metadata.google.internal' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '::'
  ) {
    return true;
  }
  if (/^::ffff:/i.test(h) || /^(fc|fd)[0-9a-f]{2}:/i.test(h) || /^fe[89ab][0-9a-f]:/i.test(h)) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

async function readBoundedResponseText(
  res: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; reason: 'OSRM_RESPONSE_TOO_LARGE' | 'OSRM_RESPONSE_READ_FAILED' }> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, reason: 'OSRM_RESPONSE_TOO_LARGE' };
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    let text = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, reason: 'OSRM_RESPONSE_TOO_LARGE' };
          }
          text += decoder.decode(value, { stream: true });
        }
      }
      text += decoder.decode();
      return { ok: true, text };
    } catch {
      return { ok: false, reason: 'OSRM_RESPONSE_READ_FAILED' };
    }
  }
  try {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false, reason: 'OSRM_RESPONSE_TOO_LARGE' };
    }
    return { ok: true, text };
  } catch {
    return { ok: false, reason: 'OSRM_RESPONSE_READ_FAILED' };
  }
}

/**
 * Validates server-side OSRM base URL against scheme, mandatory allowlist, and private/metadata IP blocks.
 */
export function validateOsrmServerBaseUrl(
  rawUrl: string,
  options?: { allowedHosts?: readonly string[]; allowHttpOnAllowlistedHost?: boolean },
): OsrmBaseUrlValidationResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'OSRM_URL_MISSING' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'OSRM_URL_INVALID' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'OSRM_URL_CREDENTIALS_FORBIDDEN' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isBlockedPrivateOrMetadataHost(host)) {
    return { valid: false, reason: 'OSRM_HOST_PRIVATE_OR_METADATA_BLOCKED' };
  }

  const normalizedAllowlist = (options?.allowedHosts ?? [])
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
  if (normalizedAllowlist.length === 0) {
    return { valid: false, reason: 'OSRM_ALLOWLIST_REQUIRED' };
  }
  const hostInAllowlist = normalizedAllowlist.includes(host);
  if (!hostInAllowlist) {
    return { valid: false, reason: 'OSRM_HOST_NOT_IN_ALLOWLIST' };
  }

  if (parsed.protocol === 'https:') {
    return { valid: true, normalizedBaseUrl: `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}` };
  }
  if (parsed.protocol === 'http:' && options?.allowHttpOnAllowlistedHost && hostInAllowlist) {
    return { valid: true, normalizedBaseUrl: `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}` };
  }
  return { valid: false, reason: 'OSRM_HTTPS_REQUIRED' };
}

/**
 * Server-only guarded OSRM HTTP adapter feeding `verifyRouteViaOsrmSafely`.
 * Guarantees timeouts, HTTP failures, blocked URLs, oversized bodies, invalid routes, or detours
 * ALWAYS fail closed (`verified: false`, `autoAcceptAllowed: false`).
 */
export async function fetchAndVerifyOsrmRouteSafely(
  input: ServerOsrmFetchInput,
): Promise<ServerOsrmVerificationResult> {
  const waypoints = input.waypoints ?? [];
  if (waypoints.length > CORIDE_OSRM_MAX_WAYPOINTS) {
    return {
      check: verifyRouteViaOsrmSafely({ reachable: true, timedOut: false }, input.onAudit),
      polyline: null,
      urlRejectedReason: 'OSRM_TOO_MANY_WAYPOINTS',
    };
  }
  const allPoints: LatLngPoint[] = [input.origin, ...waypoints, input.destination];
  if (allPoints.some((pt) => !isValidGeoCoordinate(pt.lat, pt.lng))) {
    return {
      check: verifyRouteViaOsrmSafely({ reachable: true, timedOut: false }, input.onAudit),
      polyline: null,
      urlRejectedReason: 'INVALID_COORDINATES',
    };
  }

  const urlCheck = validateOsrmServerBaseUrl(input.baseUrl, {
    allowedHosts: input.allowedHosts,
    allowHttpOnAllowlistedHost: input.allowHttpOnAllowlistedHost,
  });
  if (!urlCheck.valid || !urlCheck.normalizedBaseUrl) {
    return {
      check: verifyRouteViaOsrmSafely({ reachable: false, timedOut: false }, input.onAudit),
      polyline: null,
      urlRejectedReason: urlCheck.reason ?? 'OSRM_URL_REJECTED',
    };
  }

  const rawTimeout = input.timeoutMs ?? CORIDE_OSRM_DEFAULT_TIMEOUT_MS;
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(CORIDE_OSRM_MAX_TIMEOUT_MS, Math.max(CORIDE_OSRM_MIN_TIMEOUT_MS, Math.round(rawTimeout)))
    : CORIDE_OSRM_DEFAULT_TIMEOUT_MS;

  const coordPath = allPoints.map((pt) => `${pt.lng},${pt.lat}`).join(';');
  const endpoint =
    `${urlCheck.normalizedBaseUrl}/route/v1/driving/${coordPath}` +
    '?overview=full&geometries=polyline&steps=false';

  const fetcher = input.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetcher(endpoint, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'error',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return {
        check: verifyRouteViaOsrmSafely({ reachable: false, timedOut: false }, input.onAudit),
        polyline: null,
      };
    }

    const bounded = await readBoundedResponseText(res, CORIDE_OSRM_MAX_RESPONSE_BYTES);
    if (!bounded.ok) {
      return {
        check: verifyRouteViaOsrmSafely({ reachable: false, timedOut: false }, input.onAudit),
        polyline: null,
        urlRejectedReason: bounded.reason,
      };
    }

    let body: {
      code?: unknown;
      routes?: Array<{ distance?: unknown; duration?: unknown; geometry?: unknown }>;
    };
    try {
      body = JSON.parse(bounded.text);
    } catch {
      return {
        check: verifyRouteViaOsrmSafely({ reachable: true, timedOut: false }, input.onAudit),
        polyline: null,
      };
    }

    const first = Array.isArray(body?.routes) ? body.routes[0] : undefined;
    if (
      body?.code !== 'Ok' ||
      !first ||
      typeof first.distance !== 'number' ||
      typeof first.duration !== 'number' ||
      typeof first.geometry !== 'string' ||
      !first.geometry.trim()
    ) {
      return {
        check: verifyRouteViaOsrmSafely({ reachable: true, timedOut: false }, input.onAudit),
        polyline: null,
      };
    }

    const decodedRoadPoints = decodePolylineToPoints(first.geometry.trim());
    const roadBearing = computeRoadGeometryInitialBearing(decodedRoadPoints);
    const routeHeadingDegrees =
      roadBearing ?? computeSegmentBearingDegrees(input.origin, input.destination);
    const check = verifyRouteViaOsrmSafely(
      {
        reachable: true,
        timedOut: false,
        routeDistanceMeters: first.distance,
        routeDurationSeconds: first.duration,
        baselineDistanceMeters: input.baselineDistanceMeters,
        maxDetourRatio: input.maxDetourRatio,
        expectedHeadingDegrees: input.expectedHeadingDegrees,
        routeHeadingDegrees,
        maxHeadingDeltaDegrees: input.maxHeadingDeltaDegrees,
      },
      input.onAudit,
    );

    return {
      check,
      polyline: check.verified ? first.geometry.trim() : null,
    };
  } catch {
    return {
      check: verifyRouteViaOsrmSafely({ reachable: false, timedOut }, input.onAudit),
      polyline: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

import { createBrowserSafeUuid } from '../browser-safe-utils';

export interface CorideApiClientConfig {
  /** Base origin or prefix (default `''` for same-origin `/api/coride-sync/*`). */
  baseUrl?: string;
  /** Supplies Bearer JWT for every authenticated Co-Ride Sync call (Fail-Closed if empty). */
  getAccessToken: () => Promise<string | null> | string | null;
  /** Optional injected fetch implementation for browser/test portability. */
  fetchImpl?: typeof fetch;
}

export interface CorideApiClientResult<TBody extends Record<string, unknown> = Record<string, unknown>> {
  ok: boolean;
  status: number;
  reason?: string;
  data: TBody;
}

export interface CorideApiMutationOpts {
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface CorideApiQueryOpts {
  signal?: AbortSignal;
}

export interface CorideApiClient {
  getHealth: (opts?: CorideApiQueryOpts) => Promise<CorideApiClientResult>;
  createTrip: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  transitionTripStatus: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  runBoardingAction: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  matchCandidates: (payload: { tripId: string; maxCount?: number }, opts?: CorideApiQueryOpts) => Promise<CorideApiClientResult>;
  verifyOsrmRoute: (payload: Record<string, unknown>, opts?: CorideApiQueryOpts) => Promise<CorideApiClientResult>;
  reserveSeat: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  releaseSeat: (
    payload: { reservationId: string; targetStage: 'CANCELLED' | 'NO_SHOW' },
    opts?: CorideApiMutationOpts,
  ) => Promise<CorideApiClientResult>;
  manualShortTripJoin: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  updateCaptainState: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  enqueueScheduledPool: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  runScheduledPoolAction: (payload: Record<string, unknown>, opts?: CorideApiMutationOpts) => Promise<CorideApiClientResult>;
  getStatement: (
    query?: { tripId?: string; limit?: number },
    opts?: CorideApiQueryOpts,
  ) => Promise<CorideApiClientResult>;
}

const CORIDE_API_BASE_PATH = '/api/coride-sync';

function normalizeBaseUrl(raw?: string): string {
  if (!raw) return '';
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/**
 * Pure, browser-safe typed API client bridging the 9 Co-Ride Sync UI cards to all 11 server endpoints.
 * Guarantees:
 * - Zero Node built-in or server-only database imports
 * - Always sends `cache: 'no-store'` (never trusts PWA Service Worker cache for seat/booking state)
 * - Always attaches `Authorization: Bearer <token>` and `Idempotency-Key` on state-changing mutations
 * - Fails closed on missing token, network error, or non-JSON responses
 */
export function createCorideApiClient(config: CorideApiClientConfig): CorideApiClient {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchFn = config.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);

  async function request(params: {
    method: 'GET' | 'POST' | 'PATCH';
    path: string;
    body?: Record<string, unknown>;
    requiresIdempotency?: boolean;
    idempotencyKey?: string;
    signal?: AbortSignal;
  }): Promise<CorideApiClientResult> {
    if (!fetchFn) {
      return { ok: false, status: 503, reason: 'FETCH_UNAVAILABLE', data: { ok: false, reason: 'FETCH_UNAVAILABLE' } };
    }
    let token: string | null = null;
    try {
      token = await config.getAccessToken();
    } catch {
      return { ok: false, status: 401, reason: 'AUTH_TOKEN_ERROR', data: { ok: false, reason: 'AUTH_TOKEN_ERROR' } };
    }
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    if (!cleanToken) {
      return { ok: false, status: 401, reason: 'UNAUTHENTICATED', data: { ok: false, reason: 'UNAUTHENTICATED' } };
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${cleanToken}`,
    };
    if (params.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (params.requiresIdempotency) {
      const key = params.idempotencyKey?.trim() || `coride-${createBrowserSafeUuid()}`;
      headers['Idempotency-Key'] = key;
    }

    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${CORIDE_API_BASE_PATH}${params.path}`, {
        method: params.method,
        headers,
        cache: 'no-store',
        signal: params.signal,
        ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
      });
    } catch {
      return { ok: false, status: 503, reason: 'NETWORK_ERROR', data: { ok: false, reason: 'NETWORK_ERROR' } };
    }

    let parsed: Record<string, unknown>;
    try {
      const raw = await response.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
          ok: false,
          status: response.status || 503,
          reason: 'INVALID_JSON_RESPONSE',
          data: { ok: false, reason: 'INVALID_JSON_RESPONSE' },
        };
      }
      parsed = raw as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        status: response.status || 503,
        reason: 'INVALID_JSON_RESPONSE',
        data: { ok: false, reason: 'INVALID_JSON_RESPONSE' },
      };
    }

    const ok = response.ok && parsed.ok !== false;
    const reason = typeof parsed.reason === 'string' ? parsed.reason : ok ? undefined : `HTTP_${response.status}`;
    return { ok, status: response.status, reason, data: parsed };
  }

  return {
    getHealth: (opts) => request({ method: 'GET', path: '/health', signal: opts?.signal }),
    createTrip: (payload, opts) =>
      request({ method: 'POST', path: '/trips', body: payload, requiresIdempotency: true, ...opts }),
    transitionTripStatus: (payload, opts) =>
      request({ method: 'PATCH', path: '/trips', body: payload, requiresIdempotency: true, ...opts }),
    runBoardingAction: (payload, opts) =>
      request({ method: 'POST', path: '/trips/boarding', body: payload, requiresIdempotency: true, ...opts }),
    matchCandidates: (payload, opts) =>
      request({ method: 'POST', path: '/match/candidates', body: payload, signal: opts?.signal }),
    verifyOsrmRoute: (payload, opts) =>
      request({ method: 'POST', path: '/osrm/verify', body: payload, signal: opts?.signal }),
    reserveSeat: (payload, opts) =>
      request({ method: 'POST', path: '/reservations', body: payload, requiresIdempotency: true, ...opts }),
    releaseSeat: (payload, opts) =>
      request({ method: 'POST', path: '/reservations/release', body: payload, requiresIdempotency: true, ...opts }),
    manualShortTripJoin: (payload, opts) =>
      request({ method: 'POST', path: '/manual-join', body: payload, requiresIdempotency: true, ...opts }),
    updateCaptainState: (payload, opts) =>
      request({ method: 'POST', path: '/captain-state', body: payload, requiresIdempotency: true, ...opts }),
    enqueueScheduledPool: (payload, opts) =>
      request({ method: 'POST', path: '/scheduled-pool', body: payload, requiresIdempotency: true, ...opts }),
    runScheduledPoolAction: (payload, opts) =>
      request({ method: 'PATCH', path: '/scheduled-pool', body: payload, requiresIdempotency: true, ...opts }),
    getStatement: (query, opts) => {
      const qs = new URLSearchParams();
      if (query?.tripId) qs.set('tripId', query.tripId);
      if (typeof query?.limit === 'number' && Number.isInteger(query.limit)) qs.set('limit', String(query.limit));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request({ method: 'GET', path: `/statement${suffix}`, signal: opts?.signal });
    },
  };
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createCorideApiClient } from '../contract';
import {
  createCorideLiveRouteDeps,
  handleHealthRequest,
  handleManualShortTripJoinRequest,
  handleMatchCandidatesRequest,
  handleOsrmVerifyRequest,
  handleReleaseReservationRequest,
  handleScheduledPoolActionRequest,
  mapCorideRpcResultToHttpOutcome,
  normalizeCorideRpcPayloadToCamelCase,
  resolveCorideRpcErrorStatus,
} from '../server-contract';
import { computeCorideH3Cell } from './h3-spatial';
import { computeRoadGeometryInitialBearing, decodePolylineToPoints } from './route-geometry';

const ROOT = process.cwd();
const ENABLED_ENV = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };
const CAPTAIN_UUID = '11111111-1111-4111-8111-111111111111';
const RIDER_UUID = '22222222-2222-4222-8222-222222222222';
const TRIP_UUID = '33333333-3333-4333-8333-333333333333';
const RES_UUID = '44444444-4444-4444-8444-444444444444';
const POOL_UUID = '55555555-5555-4555-8555-555555555555';
const ORIGIN_H3 = computeCorideH3Cell(31.9539, 35.9106);
const DEST_H3 = computeCorideH3Cell(31.995, 35.875);

test('B21-1: Migration b21 and Staging ROLLBACK harness drop 4 legacy overloads and seal arterial SQL gaps', () => {
  const b21 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/20261212100000_coride_sync_hardening_b21_arterial_fixes.sql'),
    'utf8',
  );
  const verify = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b21_arterial.sql'), 'utf8');

  assert.match(b21, /drop function if exists public\.coride_upsert_leg_statement_atomic\(/i);
  assert.match(b21, /drop function if exists public\.coride_upsert_leg_atomic\(/i);
  assert.match(b21, /drop function if exists public\.coride_create_trip_atomic\(/i);
  assert.match(b21, /drop function if exists public\.coride_manual_join_atomic\(/i);
  assert.match(b21, /create or replace function public\.coride_resolve_shared_discount_percent/i);
  assert.match(b21, /USE_DROPOFF_FOR_COMPLETION/);
  assert.match(b21, /p_target_stage = 'NO_SHOW' and p_actor_id <> v_trip\.captain_id/i);
  assert.match(b21, /p_reservation_id uuid default null/i);
  assert.match(b21, /auto_created_reservation/i);

  assert.match(verify, /^\s*begin;/im);
  assert.match(verify, /^\s*rollback;\s*$/im);
  assert.match(verify, /having count\(\*\) > 1/i);
  assert.match(verify, /USE_DROPOFF_FOR_COMPLETION/);
  assert.match(verify, /shared_discount_matrix/);
});

test('B21-2: RPC response mapper maps all 409 SQL conflict codes accurately and normalizes snake_case to camelCase', () => {
  const conflictCodes = [
    'CAPTAIN_ON_PRIVATE_TRIP',
    'CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP',
    'CAPTAIN_ALREADY_HAS_OPEN_TRIP',
    'CAPTAIN_BOUND_TO_ANOTHER_TRIP',
    'CAPTAIN_NOT_ELIGIBLE_FOR_LOCK',
    'CAPTAIN_READINESS_CONFIRMATION_REQUIRED',
    'PRIVATE_TRIP_REQUIRES_EXPLICIT_END',
    'INVALID_TRIP_STATUS_TRANSITION',
    'ACTIVE_RESERVATIONS_PREVENT_COMPLETION',
    'PASSENGER_IS_ACTIVE_CAPTAIN',
    'DUPLICATE_ACTIVE_RESERVATION',
    'IDEMPOTENCY_PAYLOAD_MISMATCH',
    'FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF',
    'OUTSIDE_RIDER_CONFIRM_WINDOW_90_60M',
    'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M',
    'RIDER_CONFIRMATION_REQUIRED',
    'USE_DROPOFF_FOR_COMPLETION',
    'CANNOT_RETURN_AVAILABLE_WITH_ACTIVE_PASSENGERS',
    'RESERVATION_NOT_ACTIVE',
    'POOL_NOT_LOCKABLE',
    'POOL_TERMINAL_STATE',
    'POOL_CANNOT_CANCEL_FROM_STATE',
  ];
  for (const code of conflictCodes) {
    assert.equal(resolveCorideRpcErrorStatus(code), 409, `Expected 409 for ${code}`);
  }
  assert.equal(resolveCorideRpcErrorStatus('UNAUTHORIZED_CAPTAIN'), 403);
  assert.equal(resolveCorideRpcErrorStatus('POOL_NOT_FOUND'), 404);
  assert.equal(resolveCorideRpcErrorStatus('INVALID_INPUT'), 400);

  const normalized = normalizeCorideRpcPayloadToCamelCase({
    ok: true,
    trip_id: TRIP_UUID,
    scan_closed: false,
    available_passenger_seats: 3,
    rider_atomic_ref: 'atomic-1#2',
    statement_calc: { final_fare_minor: 2400, applied_discount_percent: 20 },
    entries: [{ reservation_id: RES_UUID, pickup_order: 1 }],
  });
  assert.equal(normalized.tripId, TRIP_UUID);
  assert.equal(normalized.scanClosed, false);
  assert.equal(normalized.availablePassengerSeats, 3);
  assert.equal(normalized.riderAtomicRefLabel, 'atomic-1#2');
  assert.deepEqual(normalized.statementCalc, { finalFareMinor: 2400, appliedDiscountPercent: 20 });
  assert.deepEqual(normalized.entries, [{ reservationId: RES_UUID, pickupOrder: 1 }]);

  const mappedErr = mapCorideRpcResultToHttpOutcome({
    data: { ok: false, code: 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M', pool_status: 'RIDER_CONFIRMED' },
    error: null,
  });
  assert.equal(mappedErr.status, 409);
  assert.equal(mappedErr.body.reason, 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M');
  assert.equal(mappedErr.body.poolStatus, 'RIDER_CONFIRMED');
});

test('B21-3: createCorideLiveRouteDeps wires health, OSRM context, and authoritative DB scheduled-pool timing in one call', async () => {
  const rpcCalls: Array<{ fnName: string; params: Record<string, unknown> }> = [];
  const osrmUrls: string[] = [];
  const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
  const poolDep40m = new Date(nowMs + 40 * 60_000).toISOString();
  const poolDep120m = new Date(nowMs + 120 * 60_000).toISOString();
  let poolSnapshot = { desiredDepartureAt: poolDep40m, riderConfirmedAt: '2026-12-12T11:20:00.000Z' as string | null, poolStatus: 'RIDER_CONFIRMED' };

  const liveDeps = createCorideLiveRouteDeps({
    env: ENABLED_ENV,
    nowMs,
    getClientIp: () => '198.51.100.21',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_UUID, role: 'CAPTAIN' } }),
    callRpc: async (fnName, params) => {
      rpcCalls.push({ fnName, params });
      return { data: { ok: true, reservation_id: RES_UUID, auto_created_reservation: true }, error: null };
    },
    queryPort: {
      isBlockedPair: async () => false,
      findTripById: async () => ({
        id: TRIP_UUID, captainId: CAPTAIN_UUID, status: 'ACTIVE',
        route: {
          originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.875,
          originH3: ORIGIN_H3, destinationH3: DEST_H3, corridorH3Cells: [ORIGIN_H3, DEST_H3],
          polyline: '_p~iF~ps|U_ulLnnqC', source: 'OSRM', version: 'v1',
          distanceMeters: 6200, durationSeconds: 640,
          headingDegrees: computeRoadGeometryInitialBearing(decodePolylineToPoints('_p~iF~ps|U_ulLnnqC')) ?? 0,
        },
        passengerSeatCapacity: 4, availablePassengerSeats: 2,
        pricingSnapshot: {
          captainId: CAPTAIN_UUID, perKmRate: 0.4, perMinuteRate: 0.05, minimumFare: 1.5,
          shortTripMaxMeters: 3000, optionalShareDiscountPercent: 0, frozenAt: '2026-12-12T10:00:00.000Z',
        },
        isPrivateOffplatform: false, createdAt: '2026-12-12T10:00:00.000Z', updatedAt: '2026-12-12T10:00:00.000Z',
      }),
      findScheduledPoolById: async () => poolSnapshot,
    },
    osrmConfig: {
      baseUrl: 'https://osrm.binkom.jo',
      allowedHosts: ['osrm.binkom.jo'],
      fetchImpl: async (url) => {
        osrmUrls.push(String(url));
        return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 6500, duration: 660, geometry: '_p~iF~ps|U_ulLnnqC' }] }), { status: 200 });
      },
    },
  });

  const health = await handleHealthRequest(new Request('http://localhost/api/coride-sync/health'), liveDeps);
  assert.equal(health.status, 200);
  assert.equal(health.body.mode, 'LIVE_DB_BOUND');
  assert.equal(health.body.liveDbConnected, true);
  assert.equal(health.body.liveExecutorBound, true);

  const match = await handleMatchCandidatesRequest(
    new Request('http://localhost/api/coride-sync/match/candidates', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tripId: TRIP_UUID, maxCount: 2 }),
    }),
    liveDeps,
  );
  assert.equal(match.status, 200);

  const osrmOut = await handleOsrmVerifyRequest(
    new Request('http://localhost/api/coride-sync/osrm/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tripId: TRIP_UUID, candidateId: 'cand-live-1', pickupLat: 31.9539, pickupLng: 35.9106,
        dropoffLat: 31.995, dropoffLng: 35.875, pickupH3: ORIGIN_H3, dropoffH3: DEST_H3, requestedSeats: 1,
      }),
    }),
    liveDeps,
  );
  assert.equal(osrmOut.status, 200);
  assert.equal(osrmOut.body.autoAcceptAllowed, false);
  assert.equal(osrmUrls.length, 1);

  // Spoofed client timing (40m) must be overridden by authoritative DB row (120m -> outside 45-30m lock window)
  poolSnapshot = { desiredDepartureAt: poolDep120m, riderConfirmedAt: '2026-12-12T11:20:00.000Z', poolStatus: 'RIDER_CONFIRMED' };
  const spoofedLock = await handleScheduledPoolActionRequest(
    new Request('http://localhost/api/coride-sync/scheduled-pool', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-spoof-lock-01' },
      body: JSON.stringify({ action: 'LOCK_CAPTAIN', poolId: POOL_UUID, tripId: TRIP_UUID, autoCreateReservation: true, minutesUntilDeparture: 40, riderConfirmed: true }),
    }),
    liveDeps,
  );
  assert.equal(spoofedLock.status, 409);
  assert.equal(spoofedLock.body.reason, 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M');

  // Authoritative 40m + riderConfirmedAt allows atomic autoCreateReservation with p_reservation_id = null
  poolSnapshot = { desiredDepartureAt: poolDep40m, riderConfirmedAt: '2026-12-12T11:20:00.000Z', poolStatus: 'RIDER_CONFIRMED' };
  const atomicLock = await handleScheduledPoolActionRequest(
    new Request('http://localhost/api/coride-sync/scheduled-pool', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-auto-lock-02' },
      body: JSON.stringify({ action: 'LOCK_CAPTAIN', poolId: POOL_UUID, tripId: TRIP_UUID, autoCreateReservation: true }),
    }),
    liveDeps,
  );
  assert.equal(atomicLock.status, 200);
  assert.equal(atomicLock.body.autoCreatedReservation, true);
  const lockRpc = rpcCalls.find((c) => c.fnName === 'coride_lock_scheduled_captain_atomic');
  assert.ok(lockRpc);
  assert.equal(lockRpc.params.p_reservation_id, null);

  // Manual join fails closed if blocked pair or invalid geometry (verified wiring hook exists)
  assert.equal(typeof liveDeps.resolveTripForManualJoin, 'function');
  const badManual = await handleManualShortTripJoinRequest(
    new Request('http://localhost/api/coride-sync/manual-join', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-mj-b21-1' },
      body: JSON.stringify({ tripId: TRIP_UUID }),
    }),
    liveDeps,
  );
  assert.equal(badManual.status, 400);
});

test('B21-4: POST /reservations/release blocks COMPLETED (USE_DROPOFF_FOR_COMPLETION) while keeping CANCELLED & NO_SHOW', async () => {
  const deps = createCorideLiveRouteDeps({
    env: ENABLED_ENV,
    getClientIp: () => '198.51.100.22',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: RIDER_UUID, role: 'RIDER' } }),
    callRpc: async () => ({ data: { ok: true, target_stage: 'CANCELLED' }, error: null }),
    queryPort: {
      isBlockedPair: async () => false,
      findTripById: async () => null,
    },
  });

  const blocked = await handleReleaseReservationRequest(
    new Request('http://localhost/api/coride-sync/reservations/release', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-rel-comp-01' },
      body: JSON.stringify({ reservationId: RES_UUID, targetStage: 'COMPLETED' }),
    }),
    deps,
  );
  assert.equal(blocked.status, 400);
  assert.equal(blocked.body.reason, 'USE_DROPOFF_FOR_COMPLETION');

  const cancelled = await handleReleaseReservationRequest(
    new Request('http://localhost/api/coride-sync/reservations/release', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-rel-canc-02' },
      body: JSON.stringify({ reservationId: RES_UUID, targetStage: 'CANCELLED' }),
    }),
    deps,
  );
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.targetStage, 'CANCELLED');
});

test('B21-5: Browser-safe createCorideApiClient enforces Bearer auth, Idempotency-Key, no-store, and zero server coupling', async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const client = createCorideApiClient({
    baseUrl: 'https://staging.binkom.jo',
    getAccessToken: () => 'jwt-staging-token',
    fetchImpl: async (input, init) => {
      requests.push({ url: String(input), init });
      return new Response(JSON.stringify({ ok: true, mode: 'LIVE_DB_BOUND' }), { status: 200 });
    },
  });

  const health = await client.getHealth();
  assert.equal(health.ok, true);
  assert.equal(requests[0].url, 'https://staging.binkom.jo/api/coride-sync/health');
  assert.equal(requests[0].init?.cache, 'no-store');
  assert.equal((requests[0].init?.headers as Record<string, string>).Authorization, 'Bearer jwt-staging-token');

  const created = await client.createTrip({ originLat: 31.95 }, { idempotencyKey: 'idem-client-01' });
  assert.equal(created.ok, true);
  assert.equal(requests[1].url, 'https://staging.binkom.jo/api/coride-sync/trips');
  assert.equal((requests[1].init?.headers as Record<string, string>)['Idempotency-Key'], 'idem-client-01');

  const stmt = await client.getStatement({ tripId: TRIP_UUID, limit: 5 });
  assert.equal(stmt.ok, true);
  assert.equal(requests[2].url, `https://staging.binkom.jo/api/coride-sync/statement?tripId=${TRIP_UUID}&limit=5`);

  const unauthClient = createCorideApiClient({ getAccessToken: () => null, fetchImpl: async () => new Response('{}') });
  const unauthRes = await unauthClient.getHealth();
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.reason, 'UNAUTHENTICATED');

  for (const rel of [
    'src/features/coride-sync/services/coride-api-client.ts',
    'src/features/coride-sync/services/coride-live-route-wiring.ts',
    'src/features/coride-sync/services/coride-rpc-response-mapper.ts',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /from\s+['"].*(supabase-admin|@supabase\/)/i);
    assert.doesNotMatch(src, /@google\/genai|openai|anthropic/i);
  }
});

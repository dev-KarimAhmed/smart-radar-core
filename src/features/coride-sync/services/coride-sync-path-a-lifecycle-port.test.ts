import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeCorideH3Cell } from '../contract';
import {
  handleBoardingActionRequest,
  handleCreateTripRequest,
  handleOsrmVerifyRequest,
  handleScheduledPoolActionRequest,
  handleStatementRequest,
  handleTransitionTripStatusRequest,
  type CorideLiveExecutorPort,
  type CorideSandboxRouteDeps,
} from '../server-contract';
import { POST as tripsPost, PATCH as tripsPatch } from '../../../app/api/coride-sync/trips/route';
import { POST as boardingPost } from '../../../app/api/coride-sync/boarding/route';

const OPEN_ENV = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };
const CAPTAIN_ID = '00000000-0000-4000-8000-000000000201';
const RIDER_ID = '00000000-0000-4000-8000-000000000301';
const TRIP_ID = '00000000-0000-4000-8000-000000000101';
const RES_ID = '00000000-0000-4000-8000-000000000501';
const POOL_ID = '00000000-0000-4000-8000-000000000401';

const ORIGIN_H3 = computeCorideH3Cell(31.9539, 35.9106);
const DEST_H3 = computeCorideH3Cell(32.012, 35.875);

const VALID_CREATE_TRIP_BODY = {
  originLat: 31.9539,
  originLng: 35.9106,
  destinationLat: 32.012,
  destinationLng: 35.875,
  originH3: ORIGIN_H3,
  destinationH3: DEST_H3,
  corridorH3Cells: [ORIGIN_H3, DEST_H3],
  polyline: 'encoded_polyline_amman_corridor_v1',
  routeSource: 'OSRM',
  routeVersion: 'osrm-jo-v1',
  distanceMeters: 8500,
  durationSeconds: 780,
  headingDegrees: 335,
  passengerSeatCapacity: 4,
  pricingSnapshot: {
    captainId: CAPTAIN_ID,
    perKmRate: 0.25,
    perMinuteRate: 0.05,
    minimumFare: 1.0,
    shortTripMaxMeters: 3000,
    optionalShareDiscountPercent: 0,
    currencyCode: 'JOD',
    minorUnitsPerMajor: 1000,
    frozenAt: '2026-12-09T10:00:00.000Z',
    agreementVersion: 'coride-v1',
  },
  sharedDiscountMatrix: {},
  isPrivateOffplatform: false,
};

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: OPEN_ENV,
    nowMs: Date.parse('2026-12-09T12:00:00.000Z'),
    getClientIp: () => '127.0.0.1',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_ID, role: 'CAPTAIN' } }),
    ...overrides,
  };
}

function makeReq(url: string, method: string, body?: Record<string, unknown>, idem = 'idem-path-a-test-0001'): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json', 'idempotency-key': idem },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test('PathA-1: POST & PATCH /api/coride-sync/trips enforce Dual Fail-Closed, role, validation, 501 sandbox & liveExecutor port', async () => {
  const riderBlocked = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', VALID_CREATE_TRIP_BODY),
    makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: RIDER_ID, role: 'RIDER' } }) }),
  );
  assert.equal(riderBlocked.status, 403);
  assert.equal(riderBlocked.body.reason, 'ROLE_FORBIDDEN');

  const badPlatformKey = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', { ...VALID_CREATE_TRIP_BODY, platformCommission: 5 }),
    makeDeps(),
  );
  assert.equal(badPlatformKey.status, 400);
  assert.equal(badPlatformKey.body.reason, 'FORBIDDEN_CLIENT_PRICING_FIELD');

  const badH3 = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', { ...VALID_CREATE_TRIP_BODY, originH3: DEST_H3 }),
    makeDeps(),
  );
  assert.equal(badH3.status, 400);
  assert.equal(badH3.body.reason, 'ORIGIN_H3_MISMATCH');

  const sandboxCreate = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', VALID_CREATE_TRIP_BODY),
    makeDeps(),
  );
  assert.equal(sandboxCreate.status, 501);
  assert.equal(sandboxCreate.body.reason, 'SANDBOX_MODE_LIVE_DB_UNBOUND');
  assert.equal(sandboxCreate.body.targetRpc, 'public.coride_create_trip_atomic');
  assert.equal(sandboxCreate.body.agreementChannel, 'VERBAL_OFF_SYSTEM');
  assert.equal(sandboxCreate.body.systemConsentGateEnforced, false);

  let capturedCapacity = 0;
  const livePort: CorideLiveExecutorPort = {
    createTrip: async (input) => {
      capturedCapacity = input.passengerSeatCapacity;
      return { status: 201, body: { ok: true, tripId: TRIP_ID } };
    },
    transitionTripStatus: async (input) => ({
      status: 200,
      body: { ok: true, tripId: input.tripId, status: input.targetStatus },
    }),
  };

  // Fail-Closed check: even if liveExecutor is provided, liveDbBound !== true MUST remain 501!
  const unboundCheck = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', VALID_CREATE_TRIP_BODY),
    makeDeps({ liveDbBound: false, liveExecutor: livePort }),
  );
  assert.equal(unboundCheck.status, 501);

  const liveCreate = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', VALID_CREATE_TRIP_BODY),
    makeDeps({ liveDbBound: true, liveExecutor: livePort }),
  );
  assert.equal(liveCreate.status, 201);
  assert.equal(liveCreate.body.ok, true);
  assert.equal(liveCreate.body.liveDbConnected, true);
  assert.equal(capturedCapacity, 4);

  const badStatus = await handleTransitionTripStatusRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'INVALID_STATUS' }),
    makeDeps(),
  );
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.reason, 'INVALID_TARGET_STATUS');

  const liveTransition = await handleTransitionTripStatusRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'ACTIVE' }),
    makeDeps({ liveDbBound: true, liveExecutor: livePort }),
  );
  assert.equal(liveTransition.status, 200);
  assert.equal(liveTransition.body.status, 'ACTIVE');
});

test('PathA-2: POST /api/coride-sync/boarding handles BOARD_PASSENGER, DROPOFF_PASSENGER & UPSERT_LEG_STATEMENT', async () => {
  const boardBody = {
    action: 'BOARD_PASSENGER', tripId: TRIP_ID, reservationId: RES_ID,
    pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 32.012, dropoffLng: 35.875,
    legDistanceMeters: 5200, legDurationSeconds: 480, boardedAt: '2026-12-09T12:05:00.000Z',
  };
  const board501 = await handleBoardingActionRequest(
    makeReq('http://localhost/api/coride-sync/boarding', 'POST', boardBody),
    makeDeps(),
  );
  assert.equal(board501.status, 501);
  assert.equal(board501.body.targetRpc, 'public.coride_board_passenger_atomic');
  assert.equal(board501.body.agreementChannel, 'VERBAL_OFF_SYSTEM');
  assert.equal(board501.body.systemConsentGateEnforced, false);
  assert.equal(board501.body.platformCommissionPercent, 0);

  const dropoffBody = {
    action: 'DROPOFF_PASSENGER', tripId: TRIP_ID, reservationId: RES_ID,
    soloDistanceMeters: 2000, sharedDistanceMeters: 3200,
    soloDurationSeconds: 180, sharedDurationSeconds: 300,
    appliedDiscountPercent: 0, enforceFirstPassengerUntilLast: true,
    completedAt: '2026-12-09T12:20:00.000Z',
  };
  const dropoff501 = await handleBoardingActionRequest(
    makeReq('http://localhost/api/coride-sync/boarding', 'POST', dropoffBody),
    makeDeps(),
  );
  assert.equal(dropoff501.status, 501);
  assert.equal(dropoff501.body.targetRpc, 'public.coride_dropoff_passenger_atomic');

  const legBody = {
    action: 'UPSERT_LEG_STATEMENT', tripId: TRIP_ID, reservationId: RES_ID, passengerId: RIDER_ID,
    pickupOrder: 1, dropoffOrder: 2,
    pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 32.012, dropoffLng: 35.875,
    soloDistanceMeters: 2000, sharedDistanceMeters: 3200,
    soloDurationSeconds: 180, sharedDurationSeconds: 300,
    appliedDiscountPercent: 0, tripStartedAt: '2026-12-09T12:05:00.000Z', tripCompletedAt: '2026-12-09T12:20:00.000Z',
  };
  const liveLeg = await handleBoardingActionRequest(
    makeReq('http://localhost/api/coride-sync/boarding', 'POST', legBody),
    makeDeps({
      liveDbBound: true,
      liveExecutor: {
        upsertLegStatement: async (input) => ({
          status: 200,
          body: { ok: true, legStatementFor: input.passengerId, appliedDiscountPercent: input.appliedDiscountPercent },
        }),
      },
    }),
  );
  assert.equal(liveLeg.status, 200);
  assert.equal(liveLeg.body.legStatementFor, RIDER_ID);
  assert.equal(liveLeg.body.targetRpc, 'public.coride_upsert_leg_statement_atomic');
});

test('PathA-3: LOCK_CAPTAIN enforces strict tripId & reservationId UUID parity with b10.sql', async () => {
  const missingTrip = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'LOCK_CAPTAIN', poolId: POOL_ID, minutesUntilDeparture: 40, riderConfirmed: true,
    }),
    makeDeps(),
  );
  assert.equal(missingTrip.status, 400);
  assert.equal(missingTrip.body.reason, 'INVALID_TRIP_ID');

  const missingRes = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'LOCK_CAPTAIN', poolId: POOL_ID, tripId: TRIP_ID, minutesUntilDeparture: 40, riderConfirmed: true,
    }),
    makeDeps(),
  );
  assert.equal(missingRes.status, 400);
  assert.equal(missingRes.body.reason, 'INVALID_RESERVATION_ID');

  let receivedLockArgs: Record<string, string | null | undefined> | null = null;
  const liveLock = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'LOCK_CAPTAIN', poolId: POOL_ID, tripId: TRIP_ID, reservationId: RES_ID,
      minutesUntilDeparture: 40, riderConfirmed: true,
    }),
    makeDeps({
      liveDbBound: true,
      liveExecutor: {
        lockScheduledCaptain: async (input) => {
          receivedLockArgs = { poolId: input.poolId, captainId: input.captainId, tripId: input.tripId, reservationId: input.reservationId };
          return { status: 200, body: { ok: true, locked: true } };
        },
      },
    }),
  );
  assert.equal(liveLock.status, 200);
  assert.deepEqual(receivedLockArgs, { poolId: POOL_ID, captainId: CAPTAIN_ID, tripId: TRIP_ID, reservationId: RES_ID });
});

test('PathA-4: CorideLiveExecutorPort catches thrown errors as 503 LIVE_EXECUTOR_ERROR without leakage across statement & OSRM', async () => {
  const stmtErr = await handleStatementRequest(
    new Request(`http://localhost/api/coride-sync/statement?tripId=${TRIP_ID}`, { method: 'GET' }),
    makeDeps({
      liveDbBound: true,
      liveExecutor: {
        getParticipantStatement: async () => { throw new Error('INTERNAL_SENSITIVE_SQL_DETAILS'); },
      },
    }),
  );
  assert.equal(stmtErr.status, 503);
  assert.equal(stmtErr.body.reason, 'LIVE_EXECUTOR_ERROR');
  assert.equal(JSON.stringify(stmtErr.body).includes('INTERNAL_SENSITIVE_SQL_DETAILS'), false);

  const osrmOk = await handleOsrmVerifyRequest(
    makeReq('http://localhost/api/coride-sync/osrm/verify', 'POST', {
      tripId: TRIP_ID, candidateId: 'cand-1',
      pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 32.012, dropoffLng: 35.875,
      pickupH3: ORIGIN_H3, dropoffH3: DEST_H3, requestedSeats: 1,
    }),
    makeDeps({
      liveDbBound: true,
      liveExecutor: {
        verifyOsrmRoute: async () => ({ status: 200, body: { ok: true, verified: true, autoAcceptAllowed: false } }),
      },
    }),
  );
  assert.equal(osrmOk.status, 200);
  assert.equal(osrmOk.body.verified, true);
});

test('PathA-5: App Router trips & boarding routes enforce Dual Fail-Closed 403 and unauthenticated 401', async () => {
  const prevClient = process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
  const prevServer = process.env.CORIDE_SYNC_ENABLED;
  try {
    process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = 'false';
    process.env.CORIDE_SYNC_ENABLED = 'false';
    const closed = await Promise.all([
      tripsPost(makeReq('http://localhost/api/coride-sync/trips', 'POST', VALID_CREATE_TRIP_BODY)),
      tripsPatch(makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'ACTIVE' })),
      boardingPost(makeReq('http://localhost/api/coride-sync/boarding', 'POST', { action: 'BOARD_PASSENGER' })),
    ]);
    for (const res of closed) {
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal((await res.json()).reason, 'CORIDE_SYNC_DISABLED');
    }

    process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = 'true';
    process.env.CORIDE_SYNC_ENABLED = 'true';
    const noAuth = await Promise.all([
      tripsPost(makeReq('http://localhost/api/coride-sync/trips', 'POST', VALID_CREATE_TRIP_BODY)),
      tripsPatch(makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'ACTIVE' })),
      boardingPost(makeReq('http://localhost/api/coride-sync/boarding', 'POST', { action: 'BOARD_PASSENGER' })),
    ]);
    for (const res of noAuth) {
      assert.equal(res.status, 401);
      assert.equal((await res.json()).reason, 'UNAUTHENTICATED');
    }
  } finally {
    if (prevClient === undefined) delete process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
    else process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = prevClient;
    if (prevServer === undefined) delete process.env.CORIDE_SYNC_ENABLED;
    else process.env.CORIDE_SYNC_ENABLED = prevServer;
  }
});

test('PathA-6: Zero supabase-admin coupling inside isolated coride-sync sector', () => {
  const root = process.cwd();
  const dirs = [
    path.join(root, 'src/features/coride-sync'),
    path.join(root, 'src/app/api/coride-sync'),
  ];
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [full] : [];
    });
  for (const file of dirs.flatMap(walk)) {
    if (file.endsWith('.test.ts')) continue;
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /supabase-admin|createClient\(/, `Forbidden live DB client import found in ${file}`);
  }
});

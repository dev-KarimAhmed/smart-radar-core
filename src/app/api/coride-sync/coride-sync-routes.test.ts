import assert from 'node:assert/strict';
import { computeCorideH3Cell } from '@/features/coride-sync/contract';
import {
  handleManualShortTripJoinRequest,
  handleReleaseReservationRequest,
  handleScheduledPoolRequest,
  type CorideSandboxRouteDeps,
} from '@/features/coride-sync/server-contract';
import { POST as boardingPost } from './boarding/route';
import { POST as captainStatePost } from './captain-state/route';
import { GET as healthGet } from './health/route';
import { POST as manualJoinPost } from './manual-join/route';
import { POST as matchCandidatesPost } from './match/candidates/route';
import { POST as osrmVerifyPost } from './osrm/verify/route';
import { POST as releasePost } from './reservations/release/route';
import { POST as reservationsPost } from './reservations/route';
import { PATCH as scheduledPoolPatch, POST as scheduledPoolPost } from './scheduled-pool/route';
import { GET as statementGet } from './statement/route';
import { PATCH as tripsPatch, POST as tripsPost } from './trips/route';

const SAMPLE_TRIP_ID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_RES_ID = '22222222-2222-4222-8222-222222222222';
const NOW_MS = Date.parse('2026-12-03T10:00:00.000Z');
const AMMAN_H3 = computeCorideH3Cell(31.9592, 35.8812);
const IRBID_H3 = computeCorideH3Cell(32.5568, 35.8469);

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: { NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true', CORIDE_SYNC_ENABLED: 'true' },
    nowMs: NOW_MS,
    getClientIp: () => '198.51.100.10',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: '33333333-3333-4333-8333-333333333333', role: 'CAPTAIN' } }),
    ...overrides,
  };
}

function makeJsonReq(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const VALID_MANUAL_JOIN_BODY = {
  tripId: SAMPLE_TRIP_ID,
  passengerRequestId: 'req-short-150m-01',
  isMasterTripActive: true,
  hasMasterRouteReference: true,
  passengerLat: 31.9592,
  passengerLng: 35.8812,
  passengerH3: AMMAN_H3,
  distanceToMasterCorridorMeters: 120,
  directionAlignedWithoutReverse: true,
  passengerConsentRecorded: true,
  captainAcknowledgmentRecorded: true,
  activatedAt: '2026-12-03T10:00:00.000Z',
};

const VALID_SCHEDULED_POOL_BODY = {
  desiredDepartureAt: '2026-12-04T10:00:00.000Z', // +24h (inside 6..72h)
  originLat: 31.9539,
  originLng: 35.9106,
  destinationLat: 31.995,
  destinationLng: 35.86,
  originH3: computeCorideH3Cell(31.9539, 35.9106),
  destinationH3: computeCorideH3Cell(31.995, 35.86),
  requestedSeats: 2,
};

async function runRouteTests(): Promise<void> {
  const prevClient = process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
  const prevServer = process.env.CORIDE_SYNC_ENABLED;
  let passed = 0;

  try {
    // 1. Dual Fail-Closed (403 + Cache-Control: no-store) across ALL 11 App Router endpoints
    delete process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
    delete process.env.CORIDE_SYNC_ENABLED;

    const closedResponses = await Promise.all([
      healthGet(new Request('http://localhost:3000/api/coride-sync/health')),
      statementGet(new Request('http://localhost:3000/api/coride-sync/statement')),
      reservationsPost(makeJsonReq('http://localhost:3000/api/coride-sync/reservations', { tripId: SAMPLE_TRIP_ID })),
      matchCandidatesPost(makeJsonReq('http://localhost:3000/api/coride-sync/match/candidates', { tripId: SAMPLE_TRIP_ID })),
      releasePost(makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID })),
      manualJoinPost(makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', VALID_MANUAL_JOIN_BODY)),
      scheduledPoolPost(makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', VALID_SCHEDULED_POOL_BODY)),
      scheduledPoolPatch(new Request('http://localhost:3000/api/coride-sync/scheduled-pool', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' })),
      osrmVerifyPost(makeJsonReq('http://localhost:3000/api/coride-sync/osrm/verify', { tripId: SAMPLE_TRIP_ID })),
      captainStatePost(makeJsonReq('http://localhost:3000/api/coride-sync/captain-state', { action: 'TRANSITION_STATE' })),
      tripsPost(makeJsonReq('http://localhost:3000/api/coride-sync/trips', {})),
      tripsPatch(new Request('http://localhost:3000/api/coride-sync/trips', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' })),
      boardingPost(makeJsonReq('http://localhost:3000/api/coride-sync/boarding', { action: 'BOARD_PASSENGER' })),
    ]);
    for (const res of closedResponses) {
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal((await res.json()).reason, 'CORIDE_SYNC_DISABLED');
    }
    passed += 1;

    // 2. Half-open flags (client true, server false) MUST remain Fail-Closed 403 across all routes
    process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = 'true';
    process.env.CORIDE_SYNC_ENABLED = 'false';
    const halfOpen = await Promise.all([
      healthGet(new Request('http://localhost:3000/api/coride-sync/health')),
      statementGet(new Request('http://localhost:3000/api/coride-sync/statement')),
      releasePost(makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', {})),
      manualJoinPost(makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', {})),
      scheduledPoolPost(makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', {})),
      osrmVerifyPost(makeJsonReq('http://localhost:3000/api/coride-sync/osrm/verify', {})),
      captainStatePost(makeJsonReq('http://localhost:3000/api/coride-sync/captain-state', {})),
      tripsPost(makeJsonReq('http://localhost:3000/api/coride-sync/trips', {})),
      boardingPost(makeJsonReq('http://localhost:3000/api/coride-sync/boarding', {})),
    ]);
    for (const res of halfOpen) {
      assert.equal(res.status, 403);
      assert.equal((await res.json()).reason, 'CORIDE_SYNC_DISABLED');
    }
    passed += 1;

    // 3. Enabled without Bearer token -> 401 UNAUTHENTICATED + no-store across all 11 routes
    process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = 'true';
    process.env.CORIDE_SYNC_ENABLED = 'true';
    const noAuthResponses = await Promise.all([
      statementGet(new Request('http://localhost:3000/api/coride-sync/statement')),
      reservationsPost(makeJsonReq('http://localhost:3000/api/coride-sync/reservations', { tripId: SAMPLE_TRIP_ID }, { 'idempotency-key': 'idem-noauth-01' })),
      matchCandidatesPost(makeJsonReq('http://localhost:3000/api/coride-sync/match/candidates', { tripId: SAMPLE_TRIP_ID })),
      releasePost(makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'CANCELLED' }, { 'idempotency-key': 'idem-noauth-02' })),
      manualJoinPost(makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', VALID_MANUAL_JOIN_BODY, { 'idempotency-key': 'idem-noauth-03' })),
      scheduledPoolPost(makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', VALID_SCHEDULED_POOL_BODY, { 'idempotency-key': 'idem-noauth-04' })),
      osrmVerifyPost(makeJsonReq('http://localhost:3000/api/coride-sync/osrm/verify', { tripId: SAMPLE_TRIP_ID })),
      captainStatePost(makeJsonReq('http://localhost:3000/api/coride-sync/captain-state', { action: 'TRANSITION_STATE' }, { 'idempotency-key': 'idem-noauth-05' })),
      tripsPost(makeJsonReq('http://localhost:3000/api/coride-sync/trips', {}, { 'idempotency-key': 'idem-noauth-06' })),
      boardingPost(makeJsonReq('http://localhost:3000/api/coride-sync/boarding', { action: 'BOARD_PASSENGER' }, { 'idempotency-key': 'idem-noauth-07' })),
    ]);
    for (const res of noAuthResponses) {
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal((await res.json()).reason, 'UNAUTHENTICATED');
    }
    passed += 1;

    // 4. Rate limit (429 + Retry-After + no-store) on existing health & new mutation routes
    let health429: Response | null = null;
    for (let i = 0; i < 35; i += 1) {
      const r = await healthGet(new Request('http://localhost:3000/api/coride-sync/health', { headers: { 'x-railway-client-ip': '198.51.100.77' } }));
      if (r.status === 429) { health429 = r; break; }
    }
    assert.ok(health429 && health429.headers.get('cache-control') === 'no-store' && Number(health429.headers.get('retry-after')) >= 1);

    const limitedNew = await handleScheduledPoolRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', VALID_SCHEDULED_POOL_BODY, { 'idempotency-key': 'idem-rl-0001' }),
      makeDeps({ consumeRateLimit: () => ({ allowed: false, retryAfterSeconds: 42 }) }),
    );
    assert.equal(limitedNew.status, 429);
    assert.equal(limitedNew.headers['Retry-After'], '42');
    assert.equal(limitedNew.headers['Cache-Control'], 'no-store');
    passed += 1;

    // 5. Role, user_blocks, missing Idempotency-Key & 413 Payload Too Large guards
    const riderOnManualJoin = await handleManualShortTripJoinRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', VALID_MANUAL_JOIN_BODY, { 'idempotency-key': 'idem-role-0001' }),
      makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: 'rider-1', role: 'RIDER' } }) }),
    );
    assert.equal(riderOnManualJoin.status, 403);
    assert.equal(riderOnManualJoin.body.reason, 'ROLE_FORBIDDEN');

    const blockedCaller = await handleReleaseReservationRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'CANCELLED' }, { 'idempotency-key': 'idem-blk-0001' }),
      makeDeps({ isBlockedCaller: () => true }),
    );
    assert.equal(blockedCaller.status, 403);
    assert.equal(blockedCaller.body.reason, 'USER_BLOCKED');

    const noIdem = await handleReleaseReservationRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'CANCELLED' }),
      makeDeps(),
    );
    assert.equal(noIdem.status, 400);
    assert.equal(noIdem.body.reason, 'MISSING_IDEMPOTENCY_KEY');

    const hugeRelease = await handleReleaseReservationRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'CANCELLED', pad: 'x'.repeat(5000) }, { 'idempotency-key': 'idem-413-0001' }),
      makeDeps(),
    );
    assert.equal(hugeRelease.status, 413);
    assert.equal(hugeRelease.body.reason, 'PAYLOAD_TOO_LARGE');
    assert.equal(hugeRelease.headers['Cache-Control'], 'no-store');
    passed += 1;

    // 6. Strict domain validation (400): client pricing keys, 150m conditions, H3 consistency, 6-72h window
    const releasePricingInject = await handleReleaseReservationRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'CANCELLED', penaltyAmount: 5 }, { 'idempotency-key': 'idem-rel-p01' }),
      makeDeps(),
    );
    assert.equal(releasePricingInject.status, 400);
    assert.equal(releasePricingInject.body.reason, 'FORBIDDEN_CLIENT_PRICING_FIELD');

    const releaseBadStage = await handleReleaseReservationRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'RESERVED' }, { 'idempotency-key': 'idem-rel-s01' }),
      makeDeps(),
    );
    assert.equal(releaseBadStage.status, 400);
    assert.equal(releaseBadStage.body.reason, 'INVALID_TARGET_STAGE');

    const manualTooFar = await handleManualShortTripJoinRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', { ...VALID_MANUAL_JOIN_BODY, distanceToMasterCorridorMeters: 151 }, { 'idempotency-key': 'idem-mj-far01' }),
      makeDeps(),
    );
    assert.equal(manualTooFar.status, 400);
    assert.equal(manualTooFar.body.reason, 'OUTSIDE_150M_CORRIDOR');

    const manualH3Spoof = await handleManualShortTripJoinRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', { ...VALID_MANUAL_JOIN_BODY, passengerH3: IRBID_H3 }, { 'idempotency-key': 'idem-mj-h3s01' }),
      makeDeps(),
    );
    assert.equal(manualH3Spoof.status, 400);
    assert.equal(manualH3Spoof.body.reason, 'H3_COORDINATE_MISMATCH');

    const manualPricingInject = await handleManualShortTripJoinRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', { ...VALID_MANUAL_JOIN_BODY, discountPercent: 15 }, { 'idempotency-key': 'idem-mj-pr01' }),
      makeDeps(),
    );
    assert.equal(manualPricingInject.status, 400);
    assert.equal(manualPricingInject.body.reason, 'FORBIDDEN_CLIENT_PRICING_FIELD');

    const poolTooEarly = await handleScheduledPoolRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', { ...VALID_SCHEDULED_POOL_BODY, desiredDepartureAt: '2026-12-03T15:00:00.000Z' }, { 'idempotency-key': 'idem-sp-05h1' }),
      makeDeps(),
    );
    assert.equal(poolTooEarly.status, 400);
    assert.equal(poolTooEarly.body.reason, 'OUTSIDE_SCHEDULED_WINDOW_6_72H');

    const poolTooLate = await handleScheduledPoolRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', { ...VALID_SCHEDULED_POOL_BODY, desiredDepartureAt: '2026-12-06T11:00:00.000Z' }, { 'idempotency-key': 'idem-sp-073h' }),
      makeDeps(),
    );
    assert.equal(poolTooLate.status, 400);
    assert.equal(poolTooLate.body.reason, 'OUTSIDE_SCHEDULED_WINDOW_6_72H');

    const poolPricingInject = await handleScheduledPoolRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', { ...VALID_SCHEDULED_POOL_BODY, perKmRate: 0.1 }, { 'idempotency-key': 'idem-sp-pr01' }),
      makeDeps(),
    );
    assert.equal(poolPricingInject.status, 400);
    assert.equal(poolPricingInject.body.reason, 'FORBIDDEN_CLIENT_PRICING_FIELD');
    passed += 1;

    // 7. Valid authenticated requests in sandbox MUST return 501 SANDBOX_MODE_LIVE_DB_UNBOUND + no-store
    const rel501 = await handleReleaseReservationRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: SAMPLE_RES_ID, targetStage: 'CANCELLED' }, { 'idempotency-key': 'idem-rel-501a' }),
      makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: 'rider-1', role: 'RIDER' } }) }),
    );
    assert.equal(rel501.status, 501);
    assert.equal(rel501.body.reason, 'SANDBOX_MODE_LIVE_DB_UNBOUND');
    assert.equal(rel501.body.liveDbConnected, false);
    assert.equal(rel501.headers['Cache-Control'], 'no-store');

    const mj501 = await handleManualShortTripJoinRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/manual-join', VALID_MANUAL_JOIN_BODY, { 'idempotency-key': 'idem-mj-501a' }),
      makeDeps(),
    );
    assert.equal(mj501.status, 501);
    assert.equal(mj501.body.reason, 'SANDBOX_MODE_LIVE_DB_UNBOUND');
    assert.equal(mj501.body.platformImposedDiscountPercent, 0);
    assert.equal(mj501.headers['Cache-Control'], 'no-store');

    const sp501 = await handleScheduledPoolRequest(
      makeJsonReq('http://localhost:3000/api/coride-sync/scheduled-pool', VALID_SCHEDULED_POOL_BODY, { 'idempotency-key': 'idem-sp-501a' }),
      makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: 'rider-1', role: 'RIDER' } }) }),
    );
    assert.equal(sp501.status, 501);
    assert.equal(sp501.body.reason, 'SANDBOX_MODE_LIVE_DB_UNBOUND');
    assert.equal(sp501.body.subjectTo72hPurge, true);
    assert.equal(sp501.headers['Cache-Control'], 'no-store');
    passed += 1;

    console.log(`✅ Co-Ride Sync App Router Fail-Closed, Auth, Validation, Rate-Limit & 501 Sandbox tests passed (${passed}/${passed}).`);
  } finally {
    if (prevClient === undefined) delete process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
    else process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = prevClient;
    if (prevServer === undefined) delete process.env.CORIDE_SYNC_ENABLED;
    else process.env.CORIDE_SYNC_ENABLED = prevServer;
  }
}

runRouteTests().catch((err) => {
  console.error('❌ Co-Ride Sync App Router tests failed:', err);
  process.exit(1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CORIDE_MAX_CORRIDOR_H3_CELLS,
  CORIDE_MAX_SEATS_SANITY_CAP,
  buildCorridorH3Cells,
  buildCorridorProjectionIndex,
  computeCorideH3Cell,
  computeRouteGeometrySignature,
  evaluateCandidateLocallyForCaptain,
  getCoarsePreCommitPointFromH3,
  isCandidateWithinCorridorH3Set,
  projectPointOntoCorridor,
  projectPointOntoIndexedCorridor,
  selectServerCandidatesWithoutPII,
  stripCandidatePII,
  type LatLngPoint,
  type ServerRawCandidateRecord,
} from '../contract';
import {
  SemiVirtualCorideStore,
  handleMatchCandidatesRequest,
  type CorideSandboxRouteDeps,
} from '../server-contract';

function encodePolyline5(points: readonly LatLngPoint[]): string {
  let lastLat = 0;
  let lastLng = 0;
  let out = '';
  const enc = (val: number) => {
    let v = val < 0 ? ~(val << 1) : val << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const pt of points) {
    const lat = Math.round(pt.lat * 1e5);
    const lng = Math.round(pt.lng * 1e5);
    enc(lat - lastLat);
    enc(lng - lastLng);
    lastLat = lat;
    lastLng = lng;
  }
  return out;
}

const ROOT = process.cwd();
const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const TRIP_ID = '22222222-2222-4222-8222-222222222222';
const RIDER_ID = '33333333-3333-4333-8333-333333333333';
const NOW_MS = Date.parse('2026-12-08T10:00:00.000Z');

function makePricing() {
  return {
    captainId: CAPTAIN_ID, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
    shortTripMaxMeters: 1500, optionalShareDiscountPercent: null,
    frozenAt: '2026-12-08T10:00:00.000Z', agreementVersion: 'v-p13',
  };
}

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' },
    nowMs: NOW_MS,
    getClientIp: () => '198.51.100.13',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_ID, role: 'CAPTAIN' } }),
    ...overrides,
  };
}

test('P13 #1 (G1-B & G5-B): createMasterTrip auto-decodes OSRM polyline when corridorPoints omitted & freezes routeSignature', () => {
  const origin = { lat: 31.9500, lng: 35.9100 };
  const curveBend = { lat: 31.9650, lng: 35.9350 };
  const dest = { lat: 31.9950, lng: 35.9100 };
  const encoded = encodePolyline5([origin, curveBend, dest]);

  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    id: TRIP_ID, captainId: CAPTAIN_ID,
    originLat: origin.lat, originLng: origin.lng, destinationLat: dest.lat, destinationLng: dest.lng,
    polyline: encoded, routeSource: 'osrm', routeVersion: '1',
    distanceMeters: 7800, durationSeconds: 720, headingDegrees: 25,
    passengerSeatCapacity: 4, pricingSnapshot: makePricing(),
  });

  // Polyline bend vertex must be decoded into corridorPoints & covered by corridorH3Cells
  assert.equal(trip.route.corridorPoints?.length, 3);
  const bendH3 = computeCorideH3Cell(curveBend.lat, curveBend.lng);
  assert.equal(trip.route.corridorH3Cells.includes(bendH3), true);
  assert.ok(trip.route.routeSignature?.startsWith('rsig_'));
  assert.equal(Object.isFrozen(trip.route), true);

  const expectedSig = computeRouteGeometrySignature({
    originLat: origin.lat, originLng: origin.lng, destinationLat: dest.lat, destinationLng: dest.lng,
    polyline: encoded, corridorPoints: trip.route.corridorPoints,
  });
  assert.equal(trip.route.routeSignature, expectedSig);
});

test('P13 #2 (G3-A, G3-B, G3-C & G5-A): H3 endpoint trimming, 2500-cell cap on 350km route, O(1) Set lookup & indexed corridor projection', () => {
  const start = { lat: 31.9500, lng: 35.9100 };
  const end = { lat: 31.9900, lng: 35.9100 };
  const cells = buildCorridorH3Cells([start, end]);
  const cellSet = new Set(cells);

  const originH3 = computeCorideH3Cell(start.lat, start.lng);
  const destH3 = computeCorideH3Cell(end.lat, end.lng);
  assert.equal(isCandidateWithinCorridorH3Set(cellSet, originH3, destH3), true);

  // Point ~320m strictly behind origin southwards must be trimmed out of corridorH3Cells
  const behindOrigin = { lat: 31.9471, lng: 35.9100 };
  const behindH3 = computeCorideH3Cell(behindOrigin.lat, behindOrigin.lng);
  assert.equal(cellSet.has(behindH3), false);

  // Long inter-city route (Amman -> Aqaba ~300km) must stay strictly <= CORIDE_MAX_CORRIDOR_H3_CELLS
  const amman = { lat: 31.9539, lng: 35.9106 };
  const aqaba = { lat: 29.5321, lng: 35.0063 };
  const longCells = buildCorridorH3Cells([amman, aqaba]);
  assert.ok(longCells.length <= CORIDE_MAX_CORRIDOR_H3_CELLS);
  assert.ok(longCells.includes(computeCorideH3Cell(amman.lat, amman.lng)));
  assert.ok(longCells.includes(computeCorideH3Cell(aqaba.lat, aqaba.lng)));

  // Pre-indexed corridor projection produces identical results to single-shot projection
  const pts = [start, { lat: 31.9700, lng: 35.9120 }, end];
  const idx = buildCorridorProjectionIndex(pts);
  const probe = { lat: 31.9680, lng: 35.9115 };
  assert.deepEqual(projectPointOntoIndexedCorridor(probe, idx), projectPointOntoCorridor(probe, pts));
});

test('P13 #3 (G4-A & G4-C): Pre-commit H3 centroid coarsening (no doorstep GPS) + decisive scan closure at 0 seats & capacity-bound maxCount', async () => {
  const store = new SemiVirtualCorideStore();
  const origin = { lat: 31.9500, lng: 35.9100 };
  const dest = { lat: 31.9950, lng: 35.9100 };
  const trip = store.createMasterTrip({
    id: TRIP_ID, captainId: CAPTAIN_ID,
    originLat: origin.lat, originLng: origin.lng, destinationLat: dest.lat, destinationLng: dest.lng,
    corridorPoints: [origin, dest], polyline: encodePolyline5([origin, dest]),
    routeSource: 'osrm', routeVersion: '1', distanceMeters: 5000, durationSeconds: 480,
    headingDegrees: 0, passengerSeatCapacity: 2, pricingSnapshot: makePricing(),
  });

  const exactPickup = { lat: 31.96123, lng: 35.91041 };
  const exactDropoff = { lat: 31.98567, lng: 35.91019 };
  const pH3 = computeCorideH3Cell(exactPickup.lat, exactPickup.lng);
  const dH3 = computeCorideH3Cell(exactDropoff.lat, exactDropoff.lng);

  const raw: ServerRawCandidateRecord[] = [1, 2, 3, 4].map((n) => ({
    candidateId: `cand-p13-${n}`, passengerId: `44444444-4444-4444-8444-00000000000${n}`,
    pickupLat: exactPickup.lat, pickupLng: exactPickup.lng, pickupH3: pH3,
    dropoffLat: exactDropoff.lat, dropoffLng: exactDropoff.lng, dropoffH3: dH3,
    requestedSeats: 1, headingDegrees: 0,
    departureWindowStart: '2026-12-08T10:05:00.000Z', departureWindowEnd: '2026-12-08T10:45:00.000Z',
    phone: '+962791234567', fullName: 'Exact Doorstep User',
  }));

  // 1. Pre-commit coordinates are snapped to H3 Res-9 centroid (not raw doorstep GPS)
  const stripped = stripCandidatePII(raw[0]);
  const expectedCoarsePickup = getCoarsePreCommitPointFromH3(pH3);
  assert.equal(stripped.pickupLat, expectedCoarsePickup.lat);
  assert.equal(stripped.pickupLng, expectedCoarsePickup.lng);
  assert.notEqual(stripped.pickupLat, exactPickup.lat);

  // 2. bindMaxCountToAvailableSeats caps strictly by availablePassengerSeats (2)
  const capBound = selectServerCandidatesWithoutPII({
    trip, captainState: store.getCaptainState(CAPTAIN_ID), rawCandidates: raw,
    isBlockedPair: () => false, maxCount: 5, bindMaxCountToAvailableSeats: true, nowMs: NOW_MS,
  });
  assert.equal(capBound.length, 2);
  const localEval = evaluateCandidateLocallyForCaptain({ trip, candidate: capBound[0], captainCurrentProgress: 0.05 });
  assert.equal(localEval.eligible, true);

  // 3. Fill all seats -> selectServerCandidatesWithoutPII IMMEDIATELY closes scan ([])
  const res = await store.reserveSeatAtomic({
    callerId: RIDER_ID, tripId: trip.id, passengerId: RIDER_ID, seatsRequested: 2,
    idempotencyKey: 'idem-p13-fill-all-seats',
    consentSnapshot: {
      explicitlyConsented: true, agreementVersion: 'v-p13', consentRecordedAt: '2026-12-08T10:01:00.000Z',
      baseFareBeforeDiscount: 2.5, passengerId: RIDER_ID, tripId: trip.id,
    },
  });
  assert.equal(res.ok, true);
  const fullTrip = store.getTrip(trip.id)!;
  assert.equal(fullTrip.availablePassengerSeats, 0);
  const afterFull = selectServerCandidatesWithoutPII({
    trip: fullTrip, captainState: store.getCaptainState(CAPTAIN_ID), rawCandidates: raw,
    isBlockedPair: () => false, nowMs: NOW_MS,
  });
  assert.equal(afterFull.length, 0);

  // 4. API Gate: rejects > CORIDE_MAX_SEATS_SANITY_CAP, rejects > passengerSeatCapacity, closes scan immediately at 0 seats
  const overSanity = await handleMatchCandidatesRequest(
    new Request('http://localhost/api/coride-sync/match/candidates', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tripId: TRIP_ID, maxCount: CORIDE_MAX_SEATS_SANITY_CAP + 1 }),
    }),
    makeDeps(),
  );
  assert.equal(overSanity.status, 400);
  assert.equal(overSanity.body.reason, 'INVALID_MAX_COUNT');

  const overVehicleCap = await handleMatchCandidatesRequest(
    new Request('http://localhost/api/coride-sync/match/candidates', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tripId: TRIP_ID, maxCount: 5 }),
    }),
    makeDeps({ resolveTripMatchState: () => ({ captainId: CAPTAIN_ID, passengerSeatCapacity: 3, availablePassengerSeats: 2 }) }),
  );
  assert.equal(overVehicleCap.status, 400);
  assert.equal(overVehicleCap.body.reason, 'INVALID_MAX_COUNT_EXCEEDS_CAPACITY');

  const scanClosedRes = await handleMatchCandidatesRequest(
    new Request('http://localhost/api/coride-sync/match/candidates', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tripId: TRIP_ID, maxCount: 2 }),
    }),
    makeDeps({ resolveTripMatchState: () => ({ captainId: CAPTAIN_ID, passengerSeatCapacity: 3, availablePassengerSeats: 0 }) }),
  );
  assert.equal(scanClosedRes.status, 200);
  assert.equal(scanClosedRes.body.scanClosed, true);
  assert.equal(scanClosedRes.body.reason, 'NO_AVAILABLE_SEATS_SCAN_CLOSED');
  assert.deepEqual(scanClosedRes.body.candidates, []);

  const sandboxTarget = await handleMatchCandidatesRequest(
    new Request('http://localhost/api/coride-sync/match/candidates', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tripId: TRIP_ID, maxCount: 2 }),
    }),
    makeDeps({ resolveTripMatchState: () => ({ captainId: CAPTAIN_ID, passengerSeatCapacity: 3, availablePassengerSeats: 2 }) }),
  );
  assert.equal(sandboxTarget.status, 501);
  assert.equal(sandboxTarget.body.targetRpc, 'public.coride_match_candidates_h3_atomic');
});

test('P13 #4 (SQL & Governance): Batch 15 Spatial SQL verified, G1-A route-update strictly absent, 0 LLM, and <= 350 lines discipline', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261208110000_coride_sync_hardening_b15_spatial.sql'), 'utf8');
  for (const token of [
    'route_signature', 'idx_coride_pool_active_h3_seats', 'EMPTY_CORRIDOR_H3_CELLS',
    'CORRIDOR_H3_LIMIT_EXCEEDED', 'CORRIDOR_ENDPOINT_MISMATCH',
    'coride_match_candidates_h3_atomic', 'NO_AVAILABLE_SEATS_SCAN_CLOSED',
    'INVALID_MAX_COUNT_EXCEEDS_CAPACITY', 'public.user_blocks', 'grant execute on function public.coride_match_candidates_h3_atomic',
  ]) {
    assert.ok(sql.includes(token), `Missing B15 Spatial SQL token: ${token}`);
  }
  assert.equal(/coride_update_trip/i.test(sql), false, 'G1-A route update must remain excluded');
  assert.equal(/@google\/genai|openai|anthropic/i.test(sql), false);

  const verifySql = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b15_spatial.sql'), 'utf8');
  assert.ok(verifySql.includes('begin;') && verifySql.includes('rollback;'));

  for (const rel of [
    'src/features/coride-sync/types.ts',
    'src/features/coride-sync/contract.ts',
    'src/features/coride-sync/services/h3-spatial.ts',
    'src/features/coride-sync/services/route-geometry.ts',
    'src/features/coride-sync/services/semi-virtual-store.ts',
    'src/features/coride-sync/services/phase3-matcher.ts',
    'src/features/coride-sync/services/coride-api-handlers.ts',
  ]) {
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').length;
    assert.ok(lines <= 350, `${rel} exceeded 350-line cap (${lines} lines)`);
  }
});

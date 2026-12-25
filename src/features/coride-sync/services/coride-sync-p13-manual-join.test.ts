import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  computeCorideH3Cell,
  evaluateManualShortTripJoinFromTripGeometry,
  ManualShortTripJoinButton,
  type LatLngPoint,
} from '../contract';
import {
  executeManualShortTripJoinAtomic,
  handleManualShortTripJoinRequest,
  ManualShortTripJoinIdempotencyLedger,
  SemiVirtualCorideStore,
} from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const TRIP_ID = '33333333-3333-4333-8333-333333333333';
const CORRIDOR: LatLngPoint[] = [
  { lat: 31.9500, lng: 35.9100 },
  { lat: 31.9650, lng: 35.9100 },
  { lat: 31.9800, lng: 35.9100 },
];

function makeStoreWithTrip() {
  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    id: TRIP_ID,
    captainId: CAPTAIN_ID,
    status: 'ACTIVE',
    originLat: CORRIDOR[0].lat,
    originLng: CORRIDOR[0].lng,
    destinationLat: CORRIDOR[2].lat,
    destinationLng: CORRIDOR[2].lng,
    corridorPoints: CORRIDOR,
    polyline: 'poly_m7_test',
    routeSource: 'osrm',
    routeVersion: 'v1',
    distanceMeters: 3340,
    durationSeconds: 420,
    headingDegrees: 0,
    passengerSeatCapacity: 3,
    pricingSnapshot: {
      captainId: CAPTAIN_ID,
      perKmRate: 0.25,
      perMinuteRate: 0.05,
      minimumFare: 1.5,
      shortTripMaxMeters: 1500,
      optionalShareDiscountPercent: 0,
      currencyCode: 'JOD',
      minorUnitsPerMajor: 1000,
      frozenAt: '2026-12-08T08:00:00.000Z',
      agreementVersion: 'm7-v1',
    },
  });
  return { store, trip };
}

test('M7-A & M7-C: Atomic manual join stores time+location in frozen consent snapshot & closes block/self bypass', () => {
  const { store, trip } = makeStoreWithTrip();
  const ledger = new ManualShortTripJoinIdempotencyLedger();
  const lat = 31.9650, lng = 35.9100;
  const h3 = computeCorideH3Cell(lat, lng);

  // Even without explicit passengerId, passengerRequestId matching blocked user is rejected (zero bypass)
  store.addUserBlock(CAPTAIN_ID, 'blocked-req-id');
  const blockedWithoutPid = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_ID, tripId: trip.id, passengerRequestId: 'blocked-req-id',
    passengerLat: lat, passengerLng: lng, passengerH3: h3, passengerHeadingDegrees: 0,
    captainCurrentProgress: 0.2, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-08T09:00:00.000Z', idempotencyKey: 'idem-m7-blk-001',
  });
  assert.equal(blockedWithoutPid.ok, false);
  if (!blockedWithoutPid.ok) {
    assert.equal(blockedWithoutPid.code, 'BLOCKED_PAIR');
    assert.equal(blockedWithoutPid.autoSyncAllowed, false);
  }

  const ok = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_ID, tripId: trip.id, passengerRequestId: 'req-m7-ok-1', passengerId: RIDER_ID,
    passengerLat: lat, passengerLng: lng, passengerH3: h3, passengerHeadingDegrees: 0,
    captainCurrentProgress: 0.2, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-08T09:05:00.000Z', idempotencyKey: 'idem-m7-ok-001',
  });
  assert.equal(ok.ok, true);
  if (!ok.ok) throw new Error('Expected ok');
  assert.equal(ok.autoSyncAllowed, false);
  assert.equal(ok.platformImposedDiscountPercent, 0);
  assert.equal(ok.decision.autoSyncAllowed, false);

  const res = store.getReservationsForTrip(trip.id)[0];
  assert.equal(Object.isFrozen(res.passengerConsentSnapshot), true);
  assert.equal(res.passengerConsentSnapshot.passengerH3, h3);
  assert.equal(res.passengerConsentSnapshot.passengerLat, lat);
  assert.equal(res.passengerConsentSnapshot.passengerLng, lng);
  assert.equal(res.passengerConsentSnapshot.consentRecordedAt, '2026-12-08T09:05:00.000Z');
  assert.equal(res.passengerConsentSnapshot.captainAcknowledgmentRecorded, true);
  assert.equal(res.passengerConsentSnapshot.autoSyncAllowed, false);
});

test('M7-B: Geometry evaluator rejects OUTSIDE_CORRIDOR_H3 and INVALID_CAPTAIN_PROGRESS', () => {
  const { trip } = makeStoreWithTrip();
  const onLineLat = 31.9650, onLineLng = 35.9100;
  const onLineH3 = computeCorideH3Cell(onLineLat, onLineLng);

  const strippedTrip = {
    ...trip,
    route: { ...trip.route, corridorH3Cells: trip.route.corridorH3Cells.filter((c) => c !== onLineH3) },
  };
  const outH3 = evaluateManualShortTripJoinFromTripGeometry({
    trip: strippedTrip, passengerRequestId: 'req-h3', passengerLat: onLineLat, passengerLng: onLineLng,
    passengerH3: onLineH3, passengerHeadingDegrees: 0, captainCurrentProgress: 0.1,
    passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-08T09:10:00.000Z', idempotencyKey: 'idem-m7-h3-001',
  });
  assert.equal(outH3.allowed, false);
  assert.equal(outH3.autoSyncAllowed, false);
  assert.ok(outH3.failedConditions.includes('OUTSIDE_CORRIDOR_H3'));

  const badProgress = evaluateManualShortTripJoinFromTripGeometry({
    trip, passengerRequestId: 'req-prog', passengerLat: onLineLat, passengerLng: onLineLng,
    passengerH3: onLineH3, passengerHeadingDegrees: 0, captainCurrentProgress: 1.5,
    passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-08T09:10:00.000Z', idempotencyKey: 'idem-m7-prog-001',
  });
  assert.equal(badProgress.allowed, false);
  assert.ok(badProgress.failedConditions.includes('INVALID_CAPTAIN_PROGRESS'));
});

test('M7-C & M7-D: API handler enforces MISSING_PASSENGER_ID when blocks active, SELF_RESERVATION_FORBIDDEN, INVALID_CAPTAIN_PROGRESS, and autoSyncAllowed: false', async () => {
  const { trip } = makeStoreWithTrip();
  const h3 = computeCorideH3Cell(31.9650, 35.9100);
  const makeReq = (extra: Record<string, unknown>, key: string) =>
    new Request('https://bynkcom.com/api/coride-sync/manual-join', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({
        tripId: TRIP_ID, passengerRequestId: 'req-api-m7', isMasterTripActive: true, hasMasterRouteReference: true,
        passengerLat: 31.9650, passengerLng: 35.9100, passengerH3: h3, distanceToMasterCorridorMeters: 25,
        directionAlignedWithoutReverse: true, passengerHeadingDegrees: 0,
        passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
        activatedAt: '2026-12-08T09:15:00.000Z', ...extra,
      }),
    });
  const baseDeps = {
    env: { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' },
    getClientIp: () => '127.0.0.1',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok' as const, user: { id: CAPTAIN_ID, role: 'CAPTAIN' } }),
    isBlockedPair: async () => false,
    resolveTripForManualJoin: async () => trip,
  };

  const missingPid = await handleManualShortTripJoinRequest(makeReq({}, 'idem-m7-api-01'), baseDeps);
  assert.equal(missingPid.status, 400);
  assert.equal(missingPid.body.reason, 'MISSING_PASSENGER_ID');

  const selfPid = await handleManualShortTripJoinRequest(makeReq({ passengerId: CAPTAIN_ID }, 'idem-m7-api-02'), baseDeps);
  assert.equal(selfPid.status, 400);
  assert.equal(selfPid.body.reason, 'SELF_RESERVATION_FORBIDDEN');

  const badProg = await handleManualShortTripJoinRequest(makeReq({ passengerId: RIDER_ID, captainCurrentProgress: -0.2 }, 'idem-m7-api-03'), baseDeps);
  assert.equal(badProg.status, 400);
  assert.equal(badProg.body.reason, 'INVALID_CAPTAIN_PROGRESS');

  const okSandbox = await handleManualShortTripJoinRequest(makeReq({ passengerId: RIDER_ID, captainCurrentProgress: 0.1 }, 'idem-m7-api-04'), baseDeps);
  assert.equal(okSandbox.status, 501);
  assert.equal(okSandbox.body.autoSyncAllowed, false);
  assert.equal(okSandbox.body.platformImposedDiscountPercent, 0);
  assert.equal(okSandbox.body.locationTargetRpc, 'public.coride_manual_join_with_location_atomic');
});

test('M7-D & SQL Batch 16: ManualShortTripJoinButton shows location+time+no-auto-sync & Batch 16 SQL/verifier audited', () => {
  const h3 = computeCorideH3Cell(31.9650, 35.9100);
  const joinInput = {
    tripId: TRIP_ID, passengerRequestId: 'req-ui-m7', isMasterTripActive: true, hasMasterRouteReference: true,
    passengerLat: 31.9650, passengerLng: 35.9100, passengerH3: h3, distanceToMasterCorridorMeters: 30,
    directionAlignedWithoutReverse: true, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-08T09:20:00.000Z', idempotencyKey: 'idem-m7-ui-001',
  };

  assert.equal(renderToStaticMarkup(React.createElement(ManualShortTripJoinButton, {
    clientFlag: 'true', serverFlag: 'true', isShortTripStarted: false, joinInput,
  })), '');

  const html = renderToStaticMarkup(React.createElement(ManualShortTripJoinButton, {
    clientFlag: 'true', serverFlag: 'true', isShortTripStarted: true, joinInput,
  }));
  assert.match(html, /بلا تزامن تلقائي/);
  assert.match(html, /موقع الإقرار/);
  assert.match(html, new RegExp(h3.slice(0, 9)));
  assert.match(html, /2026-12-08T09:20:00\.000Z/);

  const b16 = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20261208120000_coride_sync_hardening_b16_manual_join.sql'), 'utf8');
  const v16 = fs.readFileSync(path.join(process.cwd(), 'docs/coride-sync/verify_coride_sync_b16_manual_join.sql'), 'utf8');
  for (const token of ['coride_manual_join_with_location_atomic', 'MISSING_MASTER_ROUTE_REF', 'OUTSIDE_CORRIDOR_H3', 'MISSING_ACTIVATED_AT', 'auto_sync_allowed', 'passenger_h3']) {
    assert.ok(b16.includes(token), `Missing ${token} in b16_manual_join.sql`);
  }
  assert.match(v16, /^\s*begin;/im);
  assert.match(v16, /^\s*rollback;\s*$/im);
});

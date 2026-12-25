import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CORIDE_SCHEDULED_MAX_HOURS,
  ScheduledSyncWindowCard,
  SharedRideDiscountAccordion,
  buildZeroSharedDiscountMatrix,
  computeCorideH3Cell,
  evaluateScheduledPoolTransition,
  validateScheduledPoolEntryWindow,
  type CaptainPricingSnapshot,
} from '../contract';
import {
  ManualShortTripJoinIdempotencyLedger,
  SemiVirtualCorideStore,
  executeManualShortTripJoinAtomic,
  handleCreateReservationRequest,
  handleManualShortTripJoinRequest,
  handleScheduledPoolRequest,
  type CorideSandboxRouteDeps,
} from '../server-contract';

const ROOT = process.cwd();
const CAPTAIN_A = '11111111-1111-4111-8111-111111111111';
const CAPTAIN_B = '55555555-5555-4555-8555-555555555555';
const RIDER_1 = '22222222-2222-4222-8222-222222222222';
const RIDER_2 = '33333333-3333-4333-8333-333333333333';
const TRIP_ID = '44444444-4444-4444-8444-444444444444';

const CORRIDOR = [
  { lat: 31.950, lng: 35.910 },
  { lat: 31.968, lng: 35.910 },
  { lat: 31.986, lng: 35.910 },
];

const PRICING: CaptainPricingSnapshot = {
  captainId: CAPTAIN_A,
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 0,
  frozenAt: '2026-12-06T10:00:00.000Z',
  agreementVersion: 'op0045-v1',
};

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' },
    nowMs: Date.parse('2026-12-06T10:00:00.000Z'),
    getClientIp: () => '198.51.100.45',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_A, role: 'CAPTAIN' } }),
    ...overrides,
  };
}

test('OP-CORIDE-0045 (1/5): Constitutional Purge (أ) & (ب) — 0% zero-initialized S×S matrix and complete removal of noShowOrCancelRuleNote', () => {
  const matrix = buildZeroSharedDiscountMatrix(4);
  assert.equal(matrix.passengerSeatCapacity, 4);
  assert.equal(matrix.appliesToSharedDistanceOnly, true);
  assert.equal(matrix.platformImposedDiscountPercent, 0);
  const activeCells = matrix.cells.flat().filter((v): v is number => v !== null);
  assert.equal(activeCells.length, 10);
  assert.equal(activeCells.every((v) => v === 0), true);

  const html = renderToStaticMarkup(
    React.createElement(SharedRideDiscountAccordion, {
      clientFlag: 'true',
      serverFlag: 'true',
      passengerSeatCapacity: 4,
      seatCapacityConfirmedAtRegistration: true,
      initialMatrix: matrix,
      defaultOpen: true,
    }),
  );
  assert.ok(html.includes('تصفير جميع الخصومات (0%)'));
  assert.equal(html.includes('استعادة الاسترشادي'), false);
  assert.equal(html.includes('10%'), false);

  const typesSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/types.ts'), 'utf8');
  const matrixSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/services/coride-seat-capacity-and-matrix.ts'), 'utf8');
  assert.equal(typesSrc.includes('noShowOrCancelRuleNote'), false);
  assert.equal(matrixSrc.includes('buildIllustrativeSharedDiscountMatrix'), false);
  assert.equal(matrixSrc.includes('illustrativeGuidanceOnly'), false);
});

test('OP-CORIDE-0045 (2/5): Constitutional Purge (ج) — 6-72h scheduled pool cap and unified subjectTo72hPurge across TS, API & UI', async () => {
  assert.equal(CORIDE_SCHEDULED_MAX_HOURS, 72);
  assert.equal(validateScheduledPoolEntryWindow(360), true);
  assert.equal(validateScheduledPoolEntryWindow(4320), true);
  assert.equal(validateScheduledPoolEntryWindow(4321), false);
  assert.equal(validateScheduledPoolEntryWindow(359), false);

  const st = evaluateScheduledPoolTransition({ minutesUntilDeparture: 1440, riderConfirmed: false, captainLocked: false });
  assert.equal(st.stage, 'POOL_COLLECTION_6_TO_72H');
  assert.equal(st.nextPoolStatus, 'POOLED');
  assert.equal(st.subjectTo72hPurge, true);

  const cardHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      clientFlag: 'true',
      serverFlag: 'true',
      minutesUntilDeparture: 1440,
      riderConfirmed: false,
      captainLocked: false,
    }),
  );
  const cardText = cardHtml.replace(/<!-- -->/g, '');
  assert.ok(cardText.includes('6–72'));
  assert.ok(cardText.includes('خاضع لتصفية 72 ساعة الموحّدة'));
  assert.equal(cardText.includes('160'), false);

  const nowMs = Date.parse('2026-12-06T10:00:00.000Z');
  const over72h = await handleScheduledPoolRequest(
    new Request('https://bynkcom.com/api/coride-sync/scheduled-pool', {
      method: 'POST',
      headers: { 'idempotency-key': 'idem-op0045-sp-73h' },
      body: JSON.stringify({
        desiredDepartureAt: new Date(nowMs + 73 * 60 * 60 * 1000).toISOString(),
        originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.86, requestedSeats: 1,
      }),
    }),
    makeDeps({ nowMs }),
  );
  assert.equal(over72h.status, 400);
  assert.equal(over72h.body.reason, 'OUTSIDE_SCHEDULED_WINDOW_6_72H');

  const exact72h = await handleScheduledPoolRequest(
    new Request('https://bynkcom.com/api/coride-sync/scheduled-pool', {
      method: 'POST',
      headers: { 'idempotency-key': 'idem-op0045-sp-72h' },
      body: JSON.stringify({
        desiredDepartureAt: new Date(nowMs + 72 * 60 * 60 * 1000).toISOString(),
        originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.86, requestedSeats: 1,
      }),
    }),
    makeDeps({ nowMs }),
  );
  assert.equal(exact72h.status, 501);
  assert.equal(exact72h.body.subjectTo72hPurge, true);
});

test('OP-CORIDE-0045 (3/5): F-02 — Manual short-trip join atomically decrements seats, creates frozen reservation, and blocks overbooking', () => {
  const store = new SemiVirtualCorideStore();
  const ledger = new ManualShortTripJoinIdempotencyLedger();
  const trip = store.createMasterTrip({
    id: TRIP_ID, captainId: CAPTAIN_A, status: 'ACTIVE',
    originLat: CORRIDOR[0].lat, originLng: CORRIDOR[0].lng, destinationLat: CORRIDOR[2].lat, destinationLng: CORRIDOR[2].lng,
    corridorPoints: CORRIDOR, polyline: 'poly_f02', routeSource: 'osrm-sandbox', routeVersion: '1',
    distanceMeters: 4000, durationSeconds: 420, headingDegrees: 0, passengerSeatCapacity: 1, pricingSnapshot: PRICING,
  });

  const lat = 31.960;
  const lng = 35.9104;
  const h3 = computeCorideH3Cell(lat, lng);

  const first = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_A, tripId: trip.id, passengerRequestId: 'req-f02-1', passengerId: RIDER_1,
    passengerLat: lat, passengerLng: lng, passengerH3: h3, passengerHeadingDegrees: 0,
    captainCurrentProgress: 0.1, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-06T10:15:00.000Z', idempotencyKey: 'idem-f02-join-001',
  });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error('expected ok');
  assert.equal(first.remainingSeats, 0);
  assert.ok(first.reservationId.length > 0);
  assert.equal(store.getTrip(trip.id)?.availablePassengerSeats, 0);
  assert.equal(store.getReservationsForTrip(trip.id).length, 1);
  assert.equal(Object.isFrozen(store.getReservationsForTrip(trip.id)[0].passengerConsentSnapshot), true);

  // Replay does not double-decrement
  const replay = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_A, tripId: trip.id, passengerRequestId: 'req-f02-1', passengerId: RIDER_1,
    passengerLat: lat, passengerLng: lng, passengerH3: h3, passengerHeadingDegrees: 0,
    captainCurrentProgress: 0.1, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-06T10:15:00.000Z', idempotencyKey: 'idem-f02-join-001',
  });
  assert.equal(replay.ok && replay.idempotentReplay && replay.reservationId === first.reservationId, true);

  // Second distinct rider on 0 remaining seats MUST fail INSUFFICIENT_SEATS (overbooking closed)
  const second = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_A, tripId: trip.id, passengerRequestId: 'req-f02-2', passengerId: RIDER_2,
    passengerLat: lat, passengerLng: lng, passengerH3: h3, passengerHeadingDegrees: 0,
    captainCurrentProgress: 0.1, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-06T10:16:00.000Z', idempotencyKey: 'idem-f02-join-002',
  });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.code, 'INSUFFICIENT_SEATS');
  assert.equal(store.getReservationsForTrip(trip.id).length, 1);
});

test('OP-CORIDE-0045 (4/5): F-03 & F-04 — Mutual isBlockedPair enforced in reservation & manual-join handlers, and Fail-Closed 503 when geometry unbound', async () => {
  const blockedRes = await handleCreateReservationRequest(
    new Request('https://bynkcom.com/api/coride-sync/reservations', {
      method: 'POST',
      headers: { 'idempotency-key': 'idem-f03-res-001' },
      body: JSON.stringify({
        tripId: TRIP_ID, seatsRequested: 1,
        consentSnapshot: {
          explicitlyConsented: true, passengerId: RIDER_1, tripId: TRIP_ID,
          agreementVersion: 'op0045-v1', consentRecordedAt: '2026-12-06T10:05:00.000Z', baseFareBeforeDiscount: 2.5,
        },
      }),
    }),
    makeDeps({
      verifyUser: async () => ({ status: 'ok', user: { id: RIDER_1, role: 'RIDER' } }),
      resolveTripCaptainId: async () => CAPTAIN_A,
      isBlockedPair: async (a, b) => (a === RIDER_1 && b === CAPTAIN_A) || (a === CAPTAIN_A && b === RIDER_1),
    }),
  );
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.body.reason, 'BLOCKED_PAIR');

  const h3 = computeCorideH3Cell(31.960, 35.9104);
  const joinPayload = {
    tripId: TRIP_ID, passengerRequestId: 'req-f03-mj', passengerId: RIDER_1,
    isMasterTripActive: true, hasMasterRouteReference: true,
    passengerLat: 31.960, passengerLng: 35.9104, passengerH3: h3,
    distanceToMasterCorridorMeters: 35, directionAlignedWithoutReverse: true,
    passengerHeadingDegrees: 0, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-06T10:15:00.000Z',
  };

  // F-04: Fail-Closed 503 when requireAuthoritativeGeometry=true and resolveTripForManualJoin omitted
  const unboundGeom = await handleManualShortTripJoinRequest(
    new Request('https://bynkcom.com/api/coride-sync/manual-join', {
      method: 'POST', headers: { 'idempotency-key': 'idem-f04-mj-001' }, body: JSON.stringify(joinPayload),
    }),
    makeDeps({ requireAuthoritativeGeometry: true }),
  );
  assert.equal(unboundGeom.status, 503);
  assert.equal(unboundGeom.body.reason, 'MANUAL_JOIN_GEOMETRY_UNBOUND');

  // F-03: Mutual user_blocks pair rejected on manual-join handler
  const blockedJoin = await handleManualShortTripJoinRequest(
    new Request('https://bynkcom.com/api/coride-sync/manual-join', {
      method: 'POST', headers: { 'idempotency-key': 'idem-f03-mj-001' }, body: JSON.stringify(joinPayload),
    }),
    makeDeps({ isBlockedPair: async (a, b) => a === CAPTAIN_A && b === RIDER_1 }),
  );
  assert.equal(blockedJoin.status, 403);
  assert.equal(blockedJoin.body.reason, 'BLOCKED_PAIR');
});

test('OP-CORIDE-0045 (5/5): F-09 — Active captain (ON_TRIP/OFFLINE_PRIVATE_TRIP) cannot book as passenger + b8.sql & verifier static audit', async () => {
  const store = new SemiVirtualCorideStore();
  const ledger = new ManualShortTripJoinIdempotencyLedger();
  const trip = store.createMasterTrip({
    id: TRIP_ID, captainId: CAPTAIN_A, status: 'ACTIVE',
    originLat: CORRIDOR[0].lat, originLng: CORRIDOR[0].lng, destinationLat: CORRIDOR[2].lat, destinationLng: CORRIDOR[2].lng,
    corridorPoints: CORRIDOR, polyline: 'poly_f09', routeSource: 'osrm-sandbox', routeVersion: '1',
    distanceMeters: 4000, durationSeconds: 420, headingDegrees: 0, passengerSeatCapacity: 3, pricingSnapshot: PRICING,
  });

  // Captain B is currently ON_TRIP or OFFLINE_PRIVATE_TRIP -> rejected as PASSENGER_IS_ACTIVE_CAPTAIN
  store.setCaptainState({ captainId: CAPTAIN_B, vehicleState: 'OFFLINE_PRIVATE_TRIP' });
  const resBlocked = await store.reserveSeatAtomic({
    callerId: CAPTAIN_B, tripId: trip.id, passengerId: CAPTAIN_B, seatsRequested: 1,
    consentSnapshot: {
      explicitlyConsented: true, passengerId: CAPTAIN_B, tripId: trip.id,
      agreementVersion: 'op0045-v1', consentRecordedAt: '2026-12-06T10:05:00.000Z', baseFareBeforeDiscount: 2.5,
    },
    idempotencyKey: 'idem-f09-res-001',
  });
  assert.deepEqual(resBlocked, { ok: false, code: 'PASSENGER_IS_ACTIVE_CAPTAIN' });

  const h3 = computeCorideH3Cell(31.960, 35.9104);
  const mjBlocked = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_A, tripId: trip.id, passengerRequestId: 'req-f09-1', passengerId: CAPTAIN_B,
    passengerLat: 31.960, passengerLng: 35.9104, passengerH3: h3, passengerHeadingDegrees: 0,
    captainCurrentProgress: 0.1, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-06T10:15:00.000Z', idempotencyKey: 'idem-f09-mj-001',
  });
  assert.equal(mjBlocked.ok, false);
  if (!mjBlocked.ok) assert.equal(mjBlocked.code, 'PASSENGER_IS_ACTIVE_CAPTAIN');

  const b8Sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261206120000_coride_sync_hardening_b8.sql'), 'utf8');
  const verifySql = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_migration.sql'), 'utf8');
  const verifyB10B11Sql = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b10_b11.sql'), 'utf8');
  for (const token of [
    'coride_pool_lead_window_6_72h',
    "interval '72 hours'",
    'subject_to_72h_purge',
    'PASSENGER_IS_ACTIVE_CAPTAIN',
    'available_passenger_seats = available_passenger_seats - 1',
    "v_jwt_role <> 'service_role'",
  ]) {
    assert.ok(b8Sql.includes(token), `b8.sql missing token: ${token}`);
  }
  assert.ok(verifyB10B11Sql.includes('PASSENGER_IS_ACTIVE_CAPTAIN'));
  assert.ok(verifySql.includes('b8, and b9'));
});

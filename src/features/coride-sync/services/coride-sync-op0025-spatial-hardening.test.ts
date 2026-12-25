import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildCorridorH3Cells,
  computeCorideH3Cell,
  computeRoadGeometryInitialBearing,
  decodePolylineToPoints,
  evaluateCandidateLocallyForCaptain,
  evaluateManualShortTripJoinFromTripGeometry,
  ManualShortTripJoinButton,
  projectPointOntoCorridor,
  selectServerCandidatesWithoutPII,
  TripModeSelectorModal,
  validateStrictManualJoinPayload,
  type CorideTripRecord,
  type LatLngPoint,
} from '../contract';
import {
  CORIDE_OSRM_MAX_WAYPOINTS,
  executeManualShortTripJoinAtomic,
  handleManualShortTripJoinRequest,
  fetchAndVerifyOsrmRouteSafely,
  ManualShortTripJoinIdempotencyLedger,
  SemiVirtualCorideStore,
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

const CAPTAIN_ID = '00000000-0000-4000-8000-00000000c025';
const RIDER_1 = '00000000-0000-4000-8000-00000000a025';
const RIDER_2 = '00000000-0000-4000-8000-00000000b025';
const TRIP_ID = '00000000-0000-4000-8000-000000007025';
const ORIGIN = { lat: 31.9539, lng: 35.9106 };
const DEST = { lat: 31.9939, lng: 35.9106 };

function makePricing(shortTripMaxMeters = 4000) {
  return {
    captainId: CAPTAIN_ID, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
    shortTripMaxMeters, optionalShareDiscountPercent: null,
    noShowOrCancelRuleNote: 'سياسة الكابتن فقط',
    frozenAt: '2026-12-04T00:00:00.000Z', agreementVersion: 'v1.0',
  };
}

function makeActiveNorthTrip(availableSeats = 2, shortTripMaxMeters = 4000): CorideTripRecord {
  return {
    id: TRIP_ID, captainId: CAPTAIN_ID, status: 'ACTIVE', isPrivateOffplatform: false,
    route: {
      originLat: ORIGIN.lat, originLng: ORIGIN.lng, destinationLat: DEST.lat, destinationLng: DEST.lng,
      originH3: computeCorideH3Cell(ORIGIN.lat, ORIGIN.lng),
      destinationH3: computeCorideH3Cell(DEST.lat, DEST.lng),
      corridorH3Cells: buildCorridorH3Cells([ORIGIN, DEST]),
      corridorPoints: [ORIGIN, DEST], polyline: encodePolyline5([ORIGIN, DEST]),
      source: 'osrm', version: '1', distanceMeters: 4448, durationSeconds: 420, headingDegrees: 0,
    },
    passengerSeatCapacity: 3, availablePassengerSeats: availableSeats,
    pricingSnapshot: makePricing(shortTripMaxMeters),
    createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
  };
}

test('OP-CORIDE-0025 #1: OSRM multi-waypoint path, polyline road bearing (not straight-line), and waypoint cap', async () => {
  const origin = { lat: 31.9500, lng: 35.9100 };
  const bendEast = { lat: 31.9500, lng: 35.9150 };
  const destNorth = { lat: 32.0000, lng: 35.9150 };
  const encoded = encodePolyline5([origin, bendEast, destNorth]);

  const decoded = decodePolylineToPoints(encoded);
  assert.equal(decoded.length, 3);
  assert.ok(Math.abs(decoded[1].lng - bendEast.lng) < 1e-4);
  const initialRoadBearing = computeRoadGeometryInitialBearing(decoded);
  assert.ok(initialRoadBearing !== null && Math.abs(initialRoadBearing - 90) < 2);

  let requestedUrl = '';
  const mockFetch: typeof fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(
      JSON.stringify({ code: 'Ok', routes: [{ distance: 6030, duration: 510, geometry: encoded }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const verified = await fetchAndVerifyOsrmRouteSafely({
    baseUrl: 'https://osrm.baynkom.internal', allowedHosts: ['osrm.baynkom.internal'],
    origin, waypoints: [bendEast], destination: destNorth,
    baselineDistanceMeters: 5500, expectedHeadingDegrees: 90, maxHeadingDeltaDegrees: 20, fetchImpl: mockFetch,
  });
  assert.equal(verified.check.verified, true);
  assert.equal(verified.check.autoAcceptAllowed, false);
  assert.ok(requestedUrl.includes(`${origin.lng},${origin.lat};${bendEast.lng},${bendEast.lat};${destNorth.lng},${destNorth.lat}`));

  const straightRejected = await fetchAndVerifyOsrmRouteSafely({
    baseUrl: 'https://osrm.baynkom.internal', allowedHosts: ['osrm.baynkom.internal'],
    origin, waypoints: [bendEast], destination: destNorth,
    expectedHeadingDegrees: 5, maxHeadingDeltaDegrees: 35, fetchImpl: mockFetch,
  });
  assert.equal(straightRejected.check.verified, false);
  assert.equal(straightRejected.check.outcome, 'REJECTED_HEADING_MISMATCH');

  const capped = await fetchAndVerifyOsrmRouteSafely({
    baseUrl: 'https://osrm.baynkom.internal', allowedHosts: ['osrm.baynkom.internal'],
    origin, waypoints: Array.from({ length: CORIDE_OSRM_MAX_WAYPOINTS + 1 }, () => bendEast),
    destination: destNorth, fetchImpl: mockFetch,
  });
  assert.equal(capped.check.verified, false);
  assert.equal(capped.urlRejectedReason, 'OSRM_TOO_MANY_WAYPOINTS');
});

test('OP-CORIDE-0025 #2: Matcher fails closed on NaN heading, invalid progress, uses roadDistanceMeters, and skips degenerate segments', () => {
  const trip = makeActiveNorthTrip(2, 4000);
  const pickup = { lat: 31.9700, lng: 35.9106 };
  const dropoff = { lat: 31.9900, lng: 35.9106 };
  const pickupH3 = computeCorideH3Cell(pickup.lat, pickup.lng);
  const dropoffH3 = computeCorideH3Cell(dropoff.lat, dropoff.lng);

  const proj = projectPointOntoCorridor(pickup, [ORIGIN, ORIGIN, DEST]);
  assert.ok(Number.isFinite(proj.distanceMeters) && proj.distanceMeters < 5);
  assert.ok(Number.isFinite(proj.segmentBearingDegrees));

  const batch = selectServerCandidatesWithoutPII({
    trip,
    captainState: {
      captainId: CAPTAIN_ID, vehicleState: 'ON_TRIP', activeTripId: TRIP_ID,
      isPrivateOffplatform: false, lastVerifiedAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
    },
    isBlockedPair: () => false,
    nowMs: Date.parse('2026-12-04T00:10:00.000Z'),
    rawCandidates: [
      {
        candidateId: 'cand-road-long', passengerId: RIDER_1,
        pickupLat: pickup.lat, pickupLng: pickup.lng, pickupH3,
        dropoffLat: dropoff.lat, dropoffLng: dropoff.lng, dropoffH3,
        roadDistanceMeters: 4500, headingDegrees: 0, requestedSeats: 1,
        departureWindowStart: '2026-12-04T00:00:00.000Z', departureWindowEnd: '2026-12-04T01:00:00.000Z',
      },
      {
        candidateId: 'cand-road-short', passengerId: RIDER_2,
        pickupLat: pickup.lat, pickupLng: pickup.lng, pickupH3,
        dropoffLat: dropoff.lat, dropoffLng: dropoff.lng, dropoffH3,
        roadDistanceMeters: 3200, headingDegrees: 0, requestedSeats: 1,
        departureWindowStart: '2026-12-04T00:00:00.000Z', departureWindowEnd: '2026-12-04T01:00:00.000Z',
      },
    ],
  });
  assert.deepEqual(batch.map((c) => c.candidateId), ['cand-road-long']);

  const cand = batch[0];
  const nanHeading = evaluateCandidateLocallyForCaptain({ trip, candidate: { ...cand, headingDegrees: Number.NaN }, captainCurrentProgress: 0.1 });
  assert.equal(nanHeading.eligible, false);
  assert.ok(nanHeading.reasons.includes('INVALID_HEADING'));

  const badProgress = evaluateCandidateLocallyForCaptain({ trip, candidate: cand, captainCurrentProgress: 1.5 });
  assert.equal(badProgress.eligible, false);
  assert.ok(badProgress.reasons.includes('INVALID_CAPTAIN_PROGRESS'));

  const validLocal = evaluateCandidateLocallyForCaptain({ trip, candidate: cand, captainCurrentProgress: 0.1 });
  assert.equal(validLocal.eligible, true);
});

test('OP-CORIDE-0025 #3: Manual 150m join enforces seats, pickup/dropoff master bounds, mandatory H3, and Migration #6 SQL', async () => {
  const fullTrip = makeActiveNorthTrip(0);
  const openTrip = makeActiveNorthTrip(2);
  const pickup = { lat: 31.9700, lng: 35.9106 };
  const pickupH3 = computeCorideH3Cell(pickup.lat, pickup.lng);

  const zeroSeatGeo = evaluateManualShortTripJoinFromTripGeometry({
    trip: fullTrip, passengerRequestId: 'req-full', passengerLat: pickup.lat, passengerLng: pickup.lng,
    passengerH3: pickupH3, passengerHeadingDegrees: 0, passengerConsentRecorded: true,
    captainAcknowledgmentRecorded: true, activatedAt: '2026-12-04T00:10:00.000Z', idempotencyKey: 'idem-op25-zero-1',
  });
  assert.equal(zeroSeatGeo.allowed, false);
  assert.ok(zeroSeatGeo.failedConditions.includes('INSUFFICIENT_SEATS'));

  const store = new SemiVirtualCorideStore();
  const created = store.createMasterTrip({
    id: TRIP_ID, captainId: CAPTAIN_ID, status: 'ACTIVE',
    originLat: ORIGIN.lat, originLng: ORIGIN.lng, destinationLat: DEST.lat, destinationLng: DEST.lng,
    corridorPoints: [ORIGIN, DEST], polyline: encodePolyline5([ORIGIN, DEST]),
    routeSource: 'osrm', routeVersion: '1', distanceMeters: 4448, durationSeconds: 420,
    headingDegrees: 0, passengerSeatCapacity: 1, pricingSnapshot: makePricing(4000),
  });
  const res = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: created.id, passengerId: RIDER_1, seatsRequested: 1, idempotencyKey: 'idem-op25-fill-seat',
    consentSnapshot: {
      explicitlyConsented: true, agreementVersion: 'v1.0', consentRecordedAt: '2026-12-04T00:05:00.000Z',
      baseFareBeforeDiscount: 3.5, passengerId: RIDER_1, tripId: created.id,
    },
  });
  assert.equal(res.ok, true);
  const atomicZero = executeManualShortTripJoinAtomic(store, new ManualShortTripJoinIdempotencyLedger(), {
    captainId: CAPTAIN_ID, tripId: created.id, passengerRequestId: 'req-full-atomic', passengerId: RIDER_2,
    passengerLat: pickup.lat, passengerLng: pickup.lng, passengerH3: pickupH3, passengerHeadingDegrees: 0,
    passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-04T00:10:00.000Z', idempotencyKey: 'idem-op25-zero-2',
  });
  assert.equal(atomicZero.ok, false);
  if (!atomicZero.ok) assert.equal(atomicZero.code, 'INSUFFICIENT_SEATS');

  const endPickup = { lat: 31.9942, lng: 35.9106 };
  const beyondEnd = evaluateManualShortTripJoinFromTripGeometry({
    trip: openTrip, passengerRequestId: 'req-end', passengerLat: endPickup.lat, passengerLng: endPickup.lng,
    passengerH3: computeCorideH3Cell(endPickup.lat, endPickup.lng), passengerHeadingDegrees: 0,
    passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-04T00:10:00.000Z', idempotencyKey: 'idem-op25-beyond-1',
  });
  assert.equal(beyondEnd.allowed, false);
  assert.ok(beyondEnd.failedConditions.includes('PICKUP_BEYOND_MASTER_ROUTE_END'));

  const dropoffPast = evaluateManualShortTripJoinFromTripGeometry({
    trip: openTrip, passengerRequestId: 'req-drop-past', passengerLat: pickup.lat, passengerLng: pickup.lng,
    passengerH3: pickupH3, passengerHeadingDegrees: 0, dropoffLat: 31.9946, dropoffLng: 35.9106,
    passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-04T00:10:00.000Z', idempotencyKey: 'idem-op25-drop-1',
  });
  assert.equal(dropoffPast.allowed, false);
  assert.ok(dropoffPast.failedConditions.includes('DROPOFF_EXCEEDS_MASTER_ROUTE'));

  const dropoffOk = evaluateManualShortTripJoinFromTripGeometry({
    trip: openTrip, passengerRequestId: 'req-drop-ok', passengerLat: pickup.lat, passengerLng: pickup.lng,
    passengerH3: pickupH3, passengerHeadingDegrees: 0, dropoffLat: 31.9850, dropoffLng: 35.9106,
    passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-04T00:10:00.000Z', idempotencyKey: 'idem-op25-drop-ok',
  });
  assert.equal(dropoffOk.allowed, true);

  const missingH3 = validateStrictManualJoinPayload({
    idempotencyKey: 'idem-op25-no-h3',
    body: {
      tripId: TRIP_ID, passengerRequestId: 'req-no-h3', isMasterTripActive: true, hasMasterRouteReference: true,
      passengerLat: pickup.lat, passengerLng: pickup.lng, distanceToMasterCorridorMeters: 20,
      directionAlignedWithoutReverse: true, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
      activatedAt: '2026-12-04T00:10:00.000Z',
    },
  });
  assert.equal(missingH3.valid, false);
  assert.equal(missingH3.errorCode, 'H3_COORDINATE_MISMATCH');

  const routeDropReject = await handleManualShortTripJoinRequest(
    new Request('http://localhost/api/coride-sync/manual-join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-op25-route-drop' },
      body: JSON.stringify({
        tripId: TRIP_ID, passengerRequestId: 'req-rdrop', isMasterTripActive: true, hasMasterRouteReference: true,
        passengerLat: pickup.lat, passengerLng: pickup.lng, passengerH3: pickupH3, passengerHeadingDegrees: 0,
        dropoffLat: 31.9946, dropoffLng: 35.9106, distanceToMasterCorridorMeters: 10,
        directionAlignedWithoutReverse: true, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
        activatedAt: '2026-12-04T00:10:00.000Z',
      }),
    }),
    {
      env: { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' },
      getClientIp: () => '127.0.0.1',
      consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
      verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_ID, role: 'captain' } }),
      resolveTripForManualJoin: () => openTrip,
    },
  );
  assert.equal(routeDropReject.status, 400);
  assert.equal(routeDropReject.body.reason, 'DROPOFF_EXCEEDS_MASTER_ROUTE');

  const b6Sql = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/20261203100000_coride_sync_hardening_b6.sql'), 'utf8');
  assert.ok(b6Sql.includes('v_trip.available_passenger_seats < 1') && b6Sql.includes("'INSUFFICIENT_SEATS'"));
  assert.ok(b6Sql.includes('pg_advisory_xact_lock') && b6Sql.includes('grant execute on function public.coride_manual_join_atomic'));
});

test('OP-CORIDE-0025 #4: UI Fail-Closed guards on TripModeSelectorModal non-finite metrics & ManualShortTripJoinButton error labels', () => {
  const nanHtml = renderToStaticMarkup(React.createElement(TripModeSelectorModal, {
    clientFlag: 'true', serverFlag: 'true', isShortTripByCaptainTable: false,
    tripDistanceMeters: Number.NaN, captainShortTripMaxMeters: 3000, availablePassengerSeats: 2, requestedSeats: 1, onSelectMode: () => {},
  }));
  assert.equal(nanHtml, '');

  const negMaxHtml = renderToStaticMarkup(React.createElement(TripModeSelectorModal, {
    clientFlag: 'true', serverFlag: 'true', isShortTripByCaptainTable: false,
    tripDistanceMeters: 5000, captainShortTripMaxMeters: -100, availablePassengerSeats: 2, requestedSeats: 1, onSelectMode: () => {},
  }));
  assert.equal(negMaxHtml, '');

  const btnSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/features/coride-sync/components/ManualShortTripJoinButton.tsx'), 'utf8');
  assert.ok(btnSrc.includes('INSUFFICIENT_SEATS:') && btnSrc.includes('PICKUP_BEYOND_MASTER_ROUTE_END:') && btnSrc.includes('DROPOFF_EXCEEDS_MASTER_ROUTE:'));
  assert.ok(btnSrc.includes('try {') && btnSrc.includes('catch {'));
  assert.equal(
    renderToStaticMarkup(React.createElement(ManualShortTripJoinButton, {
      clientFlag: 'false', serverFlag: 'false', isShortTripStarted: true,
      joinInput: {
        tripId: TRIP_ID, passengerRequestId: 'req-ui', isMasterTripActive: true, hasMasterRouteReference: true,
        passengerLat: 31.97, passengerLng: 35.9106, passengerH3: computeCorideH3Cell(31.97, 35.9106),
        distanceToMasterCorridorMeters: 20, directionAlignedWithoutReverse: true,
        passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
        activatedAt: '2026-12-04T00:10:00.000Z', idempotencyKey: 'idem-op25-ui-closed',
      },
    })),
    '',
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ScheduledSyncWindowCard,
  computeCorideH3Cell,
  evaluateScheduledPoolTransition,
  evaluateVehicleStateTransition,
  selectServerCandidatesWithoutPII,
  type ServerRawCandidateRecord,
} from '../contract';
import { SemiVirtualCorideStore } from '../server-contract';

const CAPTAIN_ID = '44444444-4444-4444-8444-444444444444';
const RIDER_ID = '55555555-5555-4555-8555-555555555555';

const PRICING = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.4,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 15,
  noShowOrCancelRuleNote: null,
  frozenAt: '2026-12-03T12:00:00.000Z',
};

test('OP-CORIDE-0021 (1): OFFLINE_PRIVATE_TRIP -> AVAILABLE requires explicit end + 0 obligations + captainConfirmedReadiness', () => {
  // Missing readiness -> denied
  const noReadiness = evaluateVehicleStateTransition({
    currentState: 'OFFLINE_PRIVATE_TRIP',
    targetState: 'AVAILABLE',
    activeReservationsCount: 0,
    remainingBoardedPassengers: 0,
    captainExplicitlyEndedPrivateTrip: true,
    captainConfirmedReadiness: false,
  });
  assert.equal(noReadiness.allowed, false);
  assert.equal(noReadiness.reason, 'READINESS_CONFIRMATION_REQUIRED');

  // Active reservations or boarded passengers -> denied
  const withActiveRes = evaluateVehicleStateTransition({
    currentState: 'OFFLINE_PRIVATE_TRIP',
    targetState: 'AVAILABLE',
    activeReservationsCount: 1,
    remainingBoardedPassengers: 0,
    captainExplicitlyEndedPrivateTrip: true,
    captainConfirmedReadiness: true,
  });
  assert.equal(withActiveRes.allowed, false);
  assert.equal(withActiveRes.reason, 'ACTIVE_OBLIGATIONS_PREVENT_TRANSITION');

  // All 3 satisfied -> allowed
  const ok = evaluateVehicleStateTransition({
    currentState: 'OFFLINE_PRIVATE_TRIP',
    targetState: 'AVAILABLE',
    activeReservationsCount: 0,
    remainingBoardedPassengers: 0,
    captainExplicitlyEndedPrivateTrip: true,
    captainConfirmedReadiness: true,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.nextState, 'AVAILABLE');
});

test('OP-CORIDE-0021 (2): Scheduled pool defers pricingComputedAtActualDeparture until READY_FOR_ACTUAL_DEPARTURE & card renders 60-45m handoff + post-action guard', () => {
  const inLockWindow = evaluateScheduledPoolTransition({
    minutesUntilDeparture: 40,
    riderConfirmed: true,
    captainLocked: true,
  });
  assert.equal(inLockWindow.stage, 'CAPTAIN_LOCK_45_TO_30M');
  assert.equal(inLockWindow.nextPoolStatus, 'CONFIRMED');
  assert.equal(inLockWindow.createsConfirmedReservationYet, true);
  assert.equal(inLockWindow.pricingComputedAtActualDeparture, false);

  const atDeparture = evaluateScheduledPoolTransition({
    minutesUntilDeparture: 10,
    riderConfirmed: true,
    captainLocked: true,
  });
  assert.equal(atDeparture.stage, 'READY_FOR_ACTUAL_DEPARTURE');
  assert.equal(atDeparture.pricingComputedAtActualDeparture, true);

  // 60-45m handoff window displays distinct status text rather than "نافذة تأكيد الراكب"
  const handoffHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      clientFlag: 'true',
      serverFlag: 'true',
      minutesUntilDeparture: 50,
      riderConfirmed: true,
      captainLocked: false,
    }),
  );
  assert.match(handoffHtml, /بانتظار نافذة قفل الكابتن \(45–30 دقيقة\)/);

  // Static audit of projected post-action decision + duplicate-click guard in ScheduledSyncWindowCard.tsx
  const cardSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/features/coride-sync/components/ScheduledSyncWindowCard.tsx'),
    'utf8',
  );
  assert.match(cardSource, /inFlightActionRef/);
  assert.match(cardSource, /riderConfirmed:\s*true/);
  assert.match(cardSource, /captainLocked:\s*true/);
});

test('OP-CORIDE-0021 (3): Matcher Fail-Closed on null/COMPLETED captainState, store blocks COMPLETED new trip & unverified return to AVAILABLE', () => {
  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    captainId: CAPTAIN_ID,
    originLat: 31.947,
    originLng: 35.893,
    destinationLat: 32.015,
    destinationLng: 35.872,
    polyline: 'amman_op21',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 9200,
    durationSeconds: 960,
    headingDegrees: 345,
    passengerSeatCapacity: 3,
    pricingSnapshot: PRICING,
  });

  const pH3 = computeCorideH3Cell(31.9592, 35.8812);
  const dH3 = computeCorideH3Cell(31.9841, 35.8979);
  const raw: ServerRawCandidateRecord[] = [
    {
      candidateId: 'c-1',
      passengerId: RIDER_ID,
      pickupLat: 31.9592,
      pickupLng: 35.8812,
      pickupH3: pH3,
      dropoffLat: 31.9841,
      dropoffLng: 35.8979,
      dropoffH3: dH3,
      requestedSeats: 1,
      departureWindowStart: '2026-12-03T12:05:00.000Z',
      departureWindowEnd: '2026-12-03T12:25:00.000Z',
      headingDegrees: 345,
    },
  ];
  const nowMs = Date.parse('2026-12-03T12:10:00.000Z');

  // captainState === null -> Fail-Closed empty batch
  assert.deepEqual(
    selectServerCandidatesWithoutPII({
      trip,
      captainState: null,
      rawCandidates: raw,
      isBlockedPair: () => false,
      nowMs,
    }),
    [],
  );

  // COMPLETED state -> matcher returns [], createMasterTrip throws, setCaptainState to AVAILABLE without readiness throws
  store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'COMPLETED' });
  assert.deepEqual(
    selectServerCandidatesWithoutPII({
      trip,
      captainState: store.getCaptainState(CAPTAIN_ID),
      rawCandidates: raw,
      isBlockedPair: () => false,
      nowMs,
    }),
    [],
  );
  assert.throws(
    () =>
      store.createMasterTrip({
        captainId: CAPTAIN_ID,
        originLat: 31.947,
        originLng: 35.893,
        destinationLat: 32.015,
        destinationLng: 35.872,
        polyline: 'p2',
        routeSource: 'osrm-sandbox',
        routeVersion: '1',
        distanceMeters: 9200,
        durationSeconds: 960,
        headingDegrees: 345,
        passengerSeatCapacity: 2,
        pricingSnapshot: PRICING,
      }),
    /CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP/,
  );
  assert.throws(
    () => store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'AVAILABLE' }),
    /READINESS_CONFIRMATION_REQUIRED/,
  );

  // With explicit readiness confirmation -> returns AVAILABLE cleanly
  const ready = store.setCaptainState({
    captainId: CAPTAIN_ID,
    vehicleState: 'AVAILABLE',
    captainConfirmedReadiness: true,
  });
  assert.equal(ready.vehicleState, 'AVAILABLE');
});

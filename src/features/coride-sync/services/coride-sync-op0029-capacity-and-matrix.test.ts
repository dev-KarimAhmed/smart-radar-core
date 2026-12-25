import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  SharedRideDiscountAccordion,
  TripModeSelectorModal,
  assertCaptainVehicleSeatCapacityConfigured,
  buildZeroSharedDiscountMatrix,
  calculateSharedDistanceSegmentFare,
  computeSequentialRemainingSeats,
  evaluateAtomicSequentialSeatStep,
  filterEligibleVehiclesBySeatCapacity,
  validateAndFreezeSharedDiscountMatrix,
} from '../contract';
import { SemiVirtualCorideStore } from '../server-contract';

test('OP-CORIDE-0029 (1/7): mandatory captain vehicle seat capacity gate (PEND-CORIDE-01) blocks table until configured', () => {
  const unconfirmed = assertCaptainVehicleSeatCapacityConfigured({
    passengerSeatCapacity: 4,
    seatCapacityConfirmedAtRegistration: false,
  });
  assert.equal(unconfirmed.allowed, false);
  assert.equal(unconfirmed.errorCode, 'VEHICLE_SEAT_CAPACITY_REQUIRED_BEFORE_TABLE');

  const missing = assertCaptainVehicleSeatCapacityConfigured({
    passengerSeatCapacity: null,
    seatCapacityConfirmedAtRegistration: true,
  });
  assert.equal(missing.allowed, false);
  assert.equal(missing.errorCode, 'VEHICLE_SEAT_CAPACITY_REQUIRED_BEFORE_TABLE');

  const outOfRange = assertCaptainVehicleSeatCapacityConfigured({
    passengerSeatCapacity: 12,
    seatCapacityConfirmedAtRegistration: true,
  });
  assert.equal(outOfRange.allowed, false);

  const ok = assertCaptainVehicleSeatCapacityConfigured({
    passengerSeatCapacity: 4,
    seatCapacityConfirmedAtRegistration: true,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.passengerSeatCapacity, 4);
  assert.equal(ok.errorCode, null);
  assert.equal(ok.doctrine.imposesPrices, false);
  assert.equal(ok.doctrine.platformCommissionPercent, 0);
});

test('OP-CORIDE-0029 (2/7): dynamic S×S upper-triangular matrix initializes strictly to 0% with zero pre-filled platform percentages', () => {
  const m4 = buildZeroSharedDiscountMatrix(4);
  assert.equal(m4.passengerSeatCapacity, 4);
  assert.equal(m4.captainCanEditOrZeroAllCells, true);
  assert.equal(m4.appliesToSharedDistanceOnly, true);
  assert.equal(m4.platformImposedDiscountPercent, 0);
  assert.equal(m4.platformCommissionPercent, 0);
  assert.equal(m4.llmUsed, false);
  assert.deepEqual(m4.cells, [
    [0, 0, 0, 0],
    [null, 0, 0, 0],
    [null, null, 0, 0],
    [null, null, null, 0],
  ]);

  const m3 = buildZeroSharedDiscountMatrix(3);
  assert.equal(m3.cells.length, 3);
  assert.deepEqual(m3.cells, [
    [0, 0, 0],
    [null, 0, 0],
    [null, null, 0],
  ]);

  const customZeroed = validateAndFreezeSharedDiscountMatrix(
    [
      [0, 0, 0],
      [null, 0, 0],
      [null, null, 0],
    ],
    3,
  );
  assert.equal(Object.isFrozen(customZeroed), true);
  assert.equal(customZeroed.cells[0][2], 0);

  assert.throws(
    () => validateAndFreezeSharedDiscountMatrix([[10, 20], [5, 20]], 2),
    /LOWER_TRIANGLE_CELLS_MUST_BE_NULL/,
  );
  assert.throws(
    () => validateAndFreezeSharedDiscountMatrix([[10, 120], [null, 20]], 2),
    /DISCOUNT_CELL_MUST_BE_FINITE_0_TO_100/,
  );
});

test('OP-CORIDE-0029 (3/7): shared-distance fare applies captain-entered matrix discount strictly to shared segment while solo segment stays 100%', () => {
  const captainMatrix = validateAndFreezeSharedDiscountMatrix(
    [
      [0, 15, 30, 35],
      [null, 15, 30, 35],
      [null, null, 30, 35],
      [null, null, null, 30],
    ],
    4,
  );
  const breakdown = calculateSharedDistanceSegmentFare({
    soloDistanceMeters: 2000,
    sharedDistanceMeters: 6000,
    perKmRate: 0.5,
    minimumFare: 1.0,
    matrix: captainMatrix,
    riderOrderIndex: 1,
    concurrentRidersCount: 3, // captain-entered cell [1][3] = 30%
  });
  assert.equal(breakdown.appliedCaptainDiscountPercent, 30);
  assert.equal(breakdown.soloSegmentFare, 1);
  assert.equal(breakdown.sharedSegmentBaseFare, 3);
  assert.equal(breakdown.sharedSegmentDiscountedFare, 2.1);
  assert.equal(breakdown.totalPassengerFare, 3.1);
  assert.equal(breakdown.appliesToSharedDistanceOnly, true);
  assert.equal(breakdown.platformImposedDiscountPercent, 0);
  assert.equal(breakdown.platformCommissionPercent, 0);
});

test('OP-CORIDE-0029 (4/7): Stage 1 -> Stage 2 -> Stage 3 sequential seat capacity shrinks remaining seats until seats_full (0)', () => {
  const fleet = [
    { id: 'v-2', availableSeats: 2 },
    { id: 'v-4', availableSeats: 4 },
    { id: 'v-6', availableSeats: 6 },
  ];
  const eligibleFor3 = filterEligibleVehiclesBySeatCapacity(fleet, 3);
  assert.deepEqual(eligibleFor3.map((v) => v.id), ['v-4', 'v-6']);

  // Vehicle capacity = 4 seats
  // Stage 1: Rider 1 + 1 companion requests 2 seats -> remaining = 2
  const step1 = evaluateAtomicSequentialSeatStep({
    vehicleSeatCapacity: 4,
    currentAllocations: [],
    incomingRequestedSeats: 2,
  });
  assert.equal(step1.allowed, true);
  assert.equal(step1.remainingBefore, 4);
  assert.equal(step1.remainingAfter, 2);
  assert.equal(step1.seatsFullAfter, false);

  const allocsAfter1 = [{ requestId: 'req-r1', requestedSeats: 2 }];

  // Stage 2: Rider 2 attempts 3 seats (> remaining 2) -> Fail-Closed rejected!
  const step2Overshoot = evaluateAtomicSequentialSeatStep({
    vehicleSeatCapacity: 4,
    currentAllocations: allocsAfter1,
    incomingRequestedSeats: 3,
  });
  assert.equal(step2Overshoot.allowed, false);
  assert.equal(step2Overshoot.reason, 'EXCEEDS_REMAINING_SEATS_FAIL_CLOSED');

  // Stage 2 valid: Rider 2 requests 1 seat -> remaining = 1
  const step2Ok = evaluateAtomicSequentialSeatStep({
    vehicleSeatCapacity: 4,
    currentAllocations: allocsAfter1,
    incomingRequestedSeats: 1,
  });
  assert.equal(step2Ok.allowed, true);
  assert.equal(step2Ok.remainingAfter, 1);

  const allocsAfter2 = [...allocsAfter1, { requestId: 'req-r2', requestedSeats: 1 }];

  // Stage 3: Rider 3 limited to max 1 seat; requesting 2 fails, requesting 1 hits seats_full
  assert.equal(
    evaluateAtomicSequentialSeatStep({
      vehicleSeatCapacity: 4,
      currentAllocations: allocsAfter2,
      incomingRequestedSeats: 2,
    }).reason,
    'EXCEEDS_REMAINING_SEATS_FAIL_CLOSED',
  );
  const step3Ok = evaluateAtomicSequentialSeatStep({
    vehicleSeatCapacity: 4,
    currentAllocations: allocsAfter2,
    incomingRequestedSeats: 1,
  });
  assert.equal(step3Ok.allowed, true);
  assert.equal(step3Ok.remainingAfter, 0);
  assert.equal(step3Ok.seatsFullAfter, true);

  // Full state stops new sync requests while active trip continues uninterrupted
  const fullState = computeSequentialRemainingSeats(4, [...allocsAfter2, { requestId: 'req-r3', requestedSeats: 1 }]);
  assert.equal(fullState.seatsFull, true);
  assert.equal(fullState.stopAcceptingNewSyncRequests, true);
  assert.equal(fullState.activeTripContinuesUninterrupted, true);
  assert.equal(fullState.maxSelectableSeatsForNextRider, 0);

  const step4Full = evaluateAtomicSequentialSeatStep({
    vehicleSeatCapacity: 4,
    currentAllocations: [...allocsAfter2, { requestId: 'req-r3', requestedSeats: 1 }],
    incomingRequestedSeats: 1,
  });
  assert.equal(step4Full.allowed, false);
  assert.equal(step4Full.reason, 'SEATS_FULL_NO_NEW_SYNC_REQUESTS');
});

test('OP-CORIDE-0029 (5/7): atomic SemiVirtualCorideStore enforces sequential remaining seats across Rider 1 -> 2 -> 3 & blocks race on last seat', async () => {
  const store = new SemiVirtualCorideStore();
  const captainId = 'cap-seq-1';
  const nowIso = '2026-12-05T10:00:00.000Z';
  const trip = store.createMasterTrip({
    captainId,
    originLat: 31.9631, originLng: 35.9082,
    destinationLat: 32.0156, destinationLng: 35.8729,
    distanceMeters: 8000, durationSeconds: 900, headingDegrees: 330,
    polyline: 'coride_demo_polyline_op29', routeSource: 'OSRM', routeVersion: 'v1',
    passengerSeatCapacity: 4,
    pricingSnapshot: {
      captainId, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
      shortTripMaxMeters: 1500, optionalShareDiscountPercent: 20,
      frozenAt: nowIso,
    },
  });

  const makeConsent = (passengerId: string) => ({
    explicitlyConsented: true, passengerId, tripId: trip.id,
    agreementVersion: 'v1', consentRecordedAt: nowIso, baseFareBeforeDiscount: 2.5,
  });

  // Rider 1 reserves 2 seats -> 2 remaining
  const r1 = await store.reserveSeatAtomic({
    tripId: trip.id, callerId: 'rider-1', passengerId: 'rider-1', seatsRequested: 2,
    idempotencyKey: 'idem-op29-r1-0001', consentSnapshot: makeConsent('rider-1'),
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.remainingSeats, 2);

  // Rider 2 asks for 3 seats (> 2 remaining) -> rejected INSUFFICIENT_SEATS
  const r2Fail = await store.reserveSeatAtomic({
    tripId: trip.id, callerId: 'rider-2', passengerId: 'rider-2', seatsRequested: 3,
    idempotencyKey: 'idem-op29-r2-fail', consentSnapshot: makeConsent('rider-2'),
  });
  assert.equal(r2Fail.ok, false);
  assert.equal(r2Fail.code, 'INSUFFICIENT_SEATS');

  // Rider 2 takes 1 seat -> 1 remaining; Rider 3 takes last 1 seat -> 0 remaining; Rider 4 blocked
  const r2Ok = await store.reserveSeatAtomic({
    tripId: trip.id, callerId: 'rider-2', passengerId: 'rider-2', seatsRequested: 1,
    idempotencyKey: 'idem-op29-r2-ok01', consentSnapshot: makeConsent('rider-2'),
  });
  assert.equal(r2Ok.ok, true);
  assert.equal(r2Ok.remainingSeats, 1);
  const r3Ok = await store.reserveSeatAtomic({
    tripId: trip.id, callerId: 'rider-3', passengerId: 'rider-3', seatsRequested: 1,
    idempotencyKey: 'idem-op29-r3-ok01', consentSnapshot: makeConsent('rider-3'),
  });
  assert.equal(r3Ok.ok, true);
  assert.equal(r3Ok.remainingSeats, 0);
  const r4Race = await store.reserveSeatAtomic({
    tripId: trip.id, callerId: 'rider-4', passengerId: 'rider-4', seatsRequested: 1,
    idempotencyKey: 'idem-op29-r4-race', consentSnapshot: makeConsent('rider-4'),
  });
  assert.equal(r4Race.ok, false);
  assert.equal(r4Race.code, 'INSUFFICIENT_SEATS');
});

test('OP-CORIDE-0029 (6/7): SharedRideDiscountAccordion and TripModeSelectorModal obey Dual Fail-Closed, seat gate, and remaining-seats stepper', () => {
  // Dual Fail-Closed: renders empty when flags closed
  const closedAcc = renderToStaticMarkup(React.createElement(SharedRideDiscountAccordion, {
    clientFlag: 'false', serverFlag: 'false', passengerSeatCapacity: 4, seatCapacityConfirmedAtRegistration: true, defaultOpen: true,
  }));
  assert.equal(closedAcc, '');

  // Open flags + missing vehicle seats -> blocks table with mandatory registration notice
  const blockedAcc = renderToStaticMarkup(React.createElement(SharedRideDiscountAccordion, {
    clientFlag: 'true', serverFlag: 'true', passengerSeatCapacity: null, seatCapacityConfirmedAtRegistration: false, defaultOpen: true,
  }));
  assert.ok(blockedAcc.includes('يلزم ضبط مقاعد المركبة أولاً'));
  assert.equal(blockedAcc.includes('<table'), false);

  // Open flags + 4 configured seats -> renders dynamic 4-row strictly zero-initialized triangular table
  const openAcc = renderToStaticMarkup(React.createElement(SharedRideDiscountAccordion, {
    clientFlag: 'true', serverFlag: 'true', passengerSeatCapacity: 4, seatCapacityConfirmedAtRegistration: true, defaultOpen: true,
  }));
  assert.ok(openAcc.includes('خصم الرحلات المشتركة'));
  assert.ok(openAcc.includes('الرابع'));
  assert.ok(openAcc.includes('value="0"'));
  assert.equal(openAcc.includes('value="40"'), false);
  assert.equal(openAcc.includes('استعادة الأرقام الاسترشادية'), false);

  // TripModeSelectorModal hides when remaining seats = 0 (seats_full) and clamps stepper to availablePassengerSeats
  const fullModal = renderToStaticMarkup(React.createElement(TripModeSelectorModal, {
    clientFlag: 'true', serverFlag: 'true', isShortTripByCaptainTable: false, availablePassengerSeats: 0, requestedSeats: 1, onSelectMode: () => {},
  }));
  assert.equal(fullModal, '');

  const stepperModal = renderToStaticMarkup(React.createElement(TripModeSelectorModal, {
    clientFlag: 'true', serverFlag: 'true', isShortTripByCaptainTable: false,
    availablePassengerSeats: 2, totalVehicleSeatCapacity: 4, requestedSeats: 2,
    onRequestedSeatsChange: () => {}, onSelectMode: () => {},
  }));
  assert.ok(stepperModal.includes('المقاعد المتبقية المتاحة: 2 من 4'));
  assert.ok(stepperModal.includes('disabled=""'));
});

test('OP-CORIDE-0029 (7/7): browser-safe & Protocol 14 line-limit audit on new OP-CORIDE-0029 files', () => {
  for (const path of [
    'src/features/coride-sync/services/coride-seat-capacity-and-matrix.ts',
    'src/features/coride-sync/components/SharedRideDiscountAccordion.tsx',
    'src/features/coride-sync/components/TripModeSelectorModal.tsx',
  ]) {
    const src = readFileSync(path, 'utf8');
    assert.equal(src.includes('node:'), false, `${path} must not use node:*`);
    assert.equal(/\bBuffer\b/.test(src), false, `${path} must not use Buffer`);
    assert.equal(/@google\/genai|openai|anthropic/i.test(src), false, `${path} must not use LLM`);
    assert.ok(src.split('\n').length <= 350, `${path} exceeds 350 lines (${src.split('\n').length})`);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  ManualShortTripJoinButton,
  TripModeSelectorModal,
  computeCorideH3Cell,
  containsForbiddenClientPricingKey,
  freezeCaptainPricingSnapshot,
  isCompleteConsentSnapshot,
  isValidCorideConsentSnapshot,
  isValidOptionalDiscountPercent,
  safeFiniteNumber,
  safeNonNegativeInt,
  validateAndFreezeCaptainPricingSnapshot,
  validateStrictReservationPayload,
  type BoardingPassengerItem,
  type CaptainPricingSnapshot,
  type ManualShortTripJoinInput,
} from '../contract';
import { SemiVirtualCorideStore } from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CAPTAIN = '99999999-9999-4999-8999-999999999999';
const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const TRIP_ID = '33333333-3333-4333-8333-333333333333';

const VALID_PRICING: CaptainPricingSnapshot = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 15,
  frozenAt: '2026-12-03T10:00:00.000Z',
  agreementVersion: 'v2.4',
};

const VALID_CONSENT = {
  explicitlyConsented: true,
  passengerId: RIDER_ID,
  tripId: TRIP_ID,
  agreementVersion: 'v2.4',
  consentRecordedAt: '2026-12-03T10:05:00.000Z',
  baseFareBeforeDiscount: 3.75,
};

test('1. Complete consent validation, outer-body pricing guard, and Fail-Closed nesting depth > 8', async () => {
  assert.equal(isCompleteConsentSnapshot(VALID_CONSENT, RIDER_ID, TRIP_ID), true);
  assert.equal(isCompleteConsentSnapshot({ explicitlyConsented: true }), false);
  assert.equal(isCompleteConsentSnapshot({ ...VALID_CONSENT, agreementVersion: '   ' }), false);
  assert.equal(isCompleteConsentSnapshot({ ...VALID_CONSENT, consentRecordedAt: 'not-a-date' }), false);
  assert.equal(isCompleteConsentSnapshot({ ...VALID_CONSENT, baseFareBeforeDiscount: -1 }), false);
  assert.equal(isCompleteConsentSnapshot({ ...VALID_CONSENT, baseFareBeforeDiscount: Number.NaN }), false);
  assert.equal(isCompleteConsentSnapshot(VALID_CONSENT, OTHER_CAPTAIN, TRIP_ID), false);
  assert.equal(isCompleteConsentSnapshot(VALID_CONSENT, RIDER_ID, OTHER_CAPTAIN), false);
  assert.equal(isValidCorideConsentSnapshot(VALID_CONSENT, RIDER_ID, TRIP_ID), true);

  // Extended forbidden keys & outer-body inspection
  for (const key of [
    'minimumFare',
    'shortTripMaxMeters',
    'pricingSnapshot',
    'platformImposedDiscountPercent',
    'platformImposedPenaltyAmount',
    'finalFare',
  ]) {
    const res = validateStrictReservationPayload({
      seatsRequested: 1,
      consentSnapshot: VALID_CONSENT,
      idempotencyKey: 'idem-op18-body-001',
      expectedPassengerId: RIDER_ID,
      expectedTripId: TRIP_ID,
      rawBody: { tripId: TRIP_ID, seatsRequested: 1, consentSnapshot: VALID_CONSENT, [key]: 0 },
    });
    assert.equal(res.valid, false);
    assert.equal(res.errorCode, 'FORBIDDEN_CLIENT_PRICING_FIELD');
  }

  // Fail-Closed nesting depth (> 8 returns true instead of silently allowing)
  let deep: Record<string, unknown> = { ok: 1 };
  for (let i = 0; i < 10; i++) deep = { level: deep };
  assert.equal(containsForbiddenClientPricingKey(deep), true);

  // Incomplete consent rejected by validateStrictReservationPayload & reserveSeatAtomic
  const incomplete = validateStrictReservationPayload({
    seatsRequested: 1,
    consentSnapshot: { explicitlyConsented: true },
    idempotencyKey: 'idem-op18-inc-001',
  });
  assert.equal(incomplete.valid, false);
  assert.equal(incomplete.errorCode, 'INCOMPLETE_CONSENT_SNAPSHOT');

  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    id: TRIP_ID,
    captainId: CAPTAIN_ID,
    originLat: 31.9539,
    originLng: 35.9106,
    destinationLat: 31.995,
    destinationLng: 35.86,
    polyline: 'poly',
    routeSource: 'osrm',
    routeVersion: '1',
    distanceMeters: 6500,
    durationSeconds: 700,
    headingDegrees: 315,
    passengerSeatCapacity: 3,
    pricingSnapshot: VALID_PRICING,
  });

  const storeReject = await store.reserveSeatAtomic({
    callerId: RIDER_ID,
    tripId: trip.id,
    passengerId: RIDER_ID,
    seatsRequested: 1,
    consentSnapshot: { explicitlyConsented: true },
    idempotencyKey: 'idem-op18-store-01',
  });
  assert.deepEqual(storeReject, { ok: false, code: 'INVALID_CONSENT_SNAPSHOT' });

  const storeAccept = await store.reserveSeatAtomic({
    callerId: RIDER_ID,
    tripId: trip.id,
    passengerId: RIDER_ID,
    seatsRequested: 1,
    consentSnapshot: VALID_CONSENT,
    idempotencyKey: 'idem-op18-store-02',
  });
  assert.equal(storeAccept.ok, true);
  const savedReservations = store.getReservationsForTrip(trip.id);
  assert.equal(savedReservations.length, 1);
  assert.equal(Object.isFrozen(savedReservations[0].passengerConsentSnapshot), true);
  assert.throws(() => {
    (savedReservations[0].passengerConsentSnapshot as { baseFareBeforeDiscount: number }).baseFareBeforeDiscount = 0;
  }, TypeError);
});

test('2. createMasterTrip validates pricingSnapshot ownership/bounds and freezes it immutably', () => {
  const frozen = validateAndFreezeCaptainPricingSnapshot(VALID_PRICING, CAPTAIN_ID);
  assert.equal(Object.isFrozen(frozen), true);

  assert.throws(() => validateAndFreezeCaptainPricingSnapshot(VALID_PRICING, OTHER_CAPTAIN), /PRICING_SNAPSHOT_CAPTAIN_MISMATCH/);
  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...VALID_PRICING, perKmRate: -0.1 }, CAPTAIN_ID), /INVALID_PRICING_NUMERIC_FIELDS/);
  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...VALID_PRICING, minimumFare: Number.NaN }, CAPTAIN_ID), /INVALID_PRICING_NUMERIC_FIELDS/);
  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...VALID_PRICING, optionalShareDiscountPercent: 120 }, CAPTAIN_ID), /INVALID_OPTIONAL_SHARE_DISCOUNT/);
  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...VALID_PRICING, shortTripMaxMeters: -50 }, CAPTAIN_ID), /INVALID_SHORT_TRIP_MAX_METERS/);
  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...VALID_PRICING, frozenAt: 'invalid' }, CAPTAIN_ID), /INVALID_FROZEN_AT_TIMESTAMP/);

  const store = new SemiVirtualCorideStore();
  assert.throws(
    () =>
      store.createMasterTrip({
        captainId: CAPTAIN_ID,
        originLat: 31.95,
        originLng: 35.91,
        destinationLat: 31.99,
        destinationLng: 35.86,
        polyline: 'p',
        routeSource: 'osrm',
        routeVersion: '1',
        distanceMeters: 6000,
        durationSeconds: 600,
        headingDegrees: 0,
        passengerSeatCapacity: 3,
        pricingSnapshot: { ...VALID_PRICING, captainId: OTHER_CAPTAIN },
      }),
    /PRICING_SNAPSHOT_CAPTAIN_MISMATCH/,
  );

  const trip = store.createMasterTrip({
    captainId: CAPTAIN_ID,
    originLat: 31.95,
    originLng: 35.91,
    destinationLat: 31.99,
    destinationLng: 35.86,
    polyline: 'p',
    routeSource: 'osrm',
    routeVersion: '1',
    distanceMeters: 6000,
    durationSeconds: 600,
    headingDegrees: 0,
    passengerSeatCapacity: 3,
    pricingSnapshot: VALID_PRICING,
  });
  assert.equal(Object.isFrozen(trip.pricingSnapshot), true);
  assert.equal(Object.isFrozen(store.getTrip(trip.id)?.pricingSnapshot), true);
  assert.throws(() => {
    (trip.pricingSnapshot as { perKmRate: number }).perKmRate = 99;
  }, TypeError);
});

test('3. UI numeric guards survive NaN/negative inputs and BoardingSequenceController displays frozen version & frozenAt', () => {
  assert.equal(safeFiniteNumber(Number.NaN, 5), 5);
  assert.equal(safeFiniteNumber(12.5, 0), 12.5);
  assert.equal(safeNonNegativeInt(-2, 0), 0);
  assert.equal(safeNonNegativeInt(3, 0), 3);
  assert.equal(isValidOptionalDiscountPercent(15), true);
  assert.equal(isValidOptionalDiscountPercent(150), false);
  assert.equal(isValidOptionalDiscountPercent(Number.NaN), false);

  // TripModeSelectorModal fails closed on NaN or fractional availablePassengerSeats
  for (const badAvail of [Number.NaN, -1, 1.5]) {
    assert.equal(
      renderToStaticMarkup(
        React.createElement(TripModeSelectorModal, {
          clientFlag: 'true',
          serverFlag: 'true',
          isShortTripByCaptainTable: false,
          availablePassengerSeats: badAvail,
          requestedSeats: 1,
          onSelectMode: () => {},
        }),
      ),
      '',
    );
  }

  // BoardingSequenceController survives NaN/negative leg telemetry & displays agreementVersion + frozenAt
  const frozenAgreement = freezeCaptainPricingSnapshot({
    tripId: TRIP_ID,
    rule: { ...VALID_PRICING, agreementVersion: 'v2.4' },
  });
  const badLegs: BoardingPassengerItem[] = [
    {
      requestId: 'req-nan',
      passengerId: RIDER_ID,
      displayLabel: 'راكب اختبار',
      distanceMeters: Number.NaN,
      durationSeconds: -120,
      boarded: true,
      droppedOff: false,
    },
  ];
  const boardHtml = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      clientFlag: 'true',
      serverFlag: 'true',
      frozenAgreement,
      passengers: badLegs,
    }),
  );
  assert.match(boardHtml, /نسخة الاتفاق:\s*v2\.4/);
  assert.match(boardHtml, /تاريخ التجميد:\s*2026-12-03T10:00:00\.000Z/);
  assert.doesNotMatch(boardHtml, /NaN/);

  // ManualShortTripJoinButton displays safe label instead of "NaN م"
  const lat = 31.9539;
  const lng = 35.9106;
  const nanJoin: ManualShortTripJoinInput = {
    tripId: TRIP_ID,
    passengerRequestId: 'req-nan-join',
    isMasterTripActive: true,
    hasMasterRouteReference: true,
    passengerLat: lat,
    passengerLng: lng,
    passengerH3: computeCorideH3Cell(lat, lng),
    distanceToMasterCorridorMeters: Number.NaN,
    directionAlignedWithoutReverse: true,
    passengerConsentRecorded: true,
    captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-03T10:15:00.000Z',
    idempotencyKey: 'idem-nan-join-001',
  };
  const joinHtml = renderToStaticMarkup(
    React.createElement(ManualShortTripJoinButton, {
      clientFlag: 'true',
      serverFlag: 'true',
      isShortTripStarted: true,
      joinInput: nanJoin,
    }),
  );
  assert.match(joinHtml, /غير صالحة/);
  assert.doesNotMatch(joinHtml, /NaN/);
});

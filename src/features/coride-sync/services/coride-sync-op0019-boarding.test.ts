import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  evaluatePassengerBoardingStart,
  evaluatePassengerDropoffContinuity,
  freezeCaptainPricingSnapshot,
  type ActiveRidePassengerLeg,
  type BoardingPassengerItem,
  type SovereignPricingRule,
} from '../contract';

const TRIP_ID = 'bbbb1111-1111-4111-8111-111111111111';
const CAPTAIN_ID = '22222222-2222-4222-8222-222222222222';

const RULE: SovereignPricingRule = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.4,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 20,
  frozenAt: '2026-12-03T12:00:00.000Z',
  agreementVersion: 'v1.1-amman',
};

const FROZEN = freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: RULE });

test('OP-CORIDE-0019 (1): Out-of-order boarding uses actual step order & per-rider requestId-bound popup fares', () => {
  const initialLegs: ActiveRidePassengerLeg[] = [
    { requestId: 'req-1', passengerId: 'p1', distanceMeters: 10000, durationSeconds: 1200, boarded: false, droppedOff: false }, // base 5.00, 20% off => 4.00
    { requestId: 'req-2', passengerId: 'p2', distanceMeters: 5000, durationSeconds: 600, boarded: false, droppedOff: false },   // base 2.50, 20% off => 2.00
    { requestId: 'req-3', passengerId: 'p3', distanceMeters: 8000, durationSeconds: 960, boarded: false, droppedOff: false },   // base 4.00, 20% off => 3.20
  ];

  // Captain boards index 1 (req-2) FIRST -> actualStep MUST be 1, NO popup, solo fare unchanged
  const step1 = evaluatePassengerBoardingStart({
    legs: initialLegs,
    startingRequestId: 'req-2',
    frozenAgreement: FROZEN,
  });
  assert.equal(step1.actualStep, 1);
  assert.equal(step1.projectedDistinctActiveRequests, 1);
  assert.equal(step1.decision.captainChimeEnabled, true);
  assert.deepEqual(step1.decision.popupTargets, []);
  assert.equal(step1.decision.passenger1FareUnchangedOnOwnStart, true);
  assert.deepEqual(step1.popupRecipients, []);

  // Captain boards index 0 (req-1) SECOND -> actualStep MUST be 2, popup to BOTH req-2 and req-1 with distinct fares
  const afterP2 = initialLegs.map((l) => (l.requestId === 'req-2' ? { ...l, boarded: true } : l));
  const step2 = evaluatePassengerBoardingStart({
    legs: afterP2,
    startingRequestId: 'req-1',
    frozenAgreement: FROZEN,
  });
  assert.equal(step2.actualStep, 2);
  assert.equal(step2.projectedDistinctActiveRequests, 2);
  assert.deepEqual(step2.decision.popupTargets, ['PASSENGER_1', 'PASSENGER_2']);
  assert.deepEqual(step2.popupRecipients, [
    { requestId: 'req-2', passengerId: 'p2', baseFare: 2.5, fareAfterDiscount: 2.0 },
    { requestId: 'req-1', passengerId: 'p1', baseFare: 5.0, fareAfterDiscount: 4.0 },
  ]);

  // Captain boards req-3 THIRD -> actualStep MUST be 3, popup ONLY to req-3 with its own route fare
  const afterP1 = afterP2.map((l) => (l.requestId === 'req-1' ? { ...l, boarded: true } : l));
  const step3 = evaluatePassengerBoardingStart({
    legs: afterP1,
    startingRequestId: 'req-3',
    frozenAgreement: FROZEN,
  });
  assert.equal(step3.actualStep, 3);
  assert.deepEqual(step3.decision.popupTargets, ['PASSENGER_3']);
  assert.deepEqual(step3.popupRecipients, [
    { requestId: 'req-3', passengerId: 'p3', baseFare: 4.0, fareAfterDiscount: 3.2 },
  ]);
});

test('OP-CORIDE-0019 (2): Dropoff keeps master trip active & blocks captain return while unboarded reservations remain', () => {
  const legsWithPending: ActiveRidePassengerLeg[] = [
    { requestId: 'req-1', passengerId: 'p1', distanceMeters: 10000, durationSeconds: 1200, boarded: true, droppedOff: false },
    { requestId: 'req-2', passengerId: 'p2', distanceMeters: 5000, durationSeconds: 600, boarded: false, droppedOff: false },
  ];

  const dropP1 = evaluatePassengerDropoffContinuity({
    legs: legsWithPending,
    droppingRequestId: 'req-1',
    frozenAgreement: FROZEN,
    captainConfirmedReadiness: true,
  });
  assert.equal(dropP1.remainingActivePassengersCount, 0);
  assert.equal(dropP1.pendingUnboardedPassengersCount, 1);
  assert.equal(dropP1.masterTripRemainsActive, true);
  assert.equal(dropP1.captainCanReturnAvailable, false);
  assert.equal(dropP1.discountContinuesForRemaining, false);

  // When req-2 later boards solo (after req-1 dropped off), actualStep is 1 with no sync popup
  const legsAfterP1Drop = legsWithPending.map((l) => (l.requestId === 'req-1' ? { ...l, droppedOff: true } : l));
  const soloStartP2 = evaluatePassengerBoardingStart({
    legs: legsAfterP1Drop,
    startingRequestId: 'req-2',
    frozenAgreement: FROZEN,
  });
  assert.equal(soloStartP2.actualStep, 1);
  assert.deepEqual(soloStartP2.popupRecipients, []);

  // Once req-2 boards and drops off, zero pending obligations remain
  const legsP2Boarded = legsAfterP1Drop.map((l) => (l.requestId === 'req-2' ? { ...l, boarded: true } : l));
  const dropP2Unconfirmed = evaluatePassengerDropoffContinuity({
    legs: legsP2Boarded,
    droppingRequestId: 'req-2',
    frozenAgreement: FROZEN,
    captainConfirmedReadiness: false,
  });
  assert.equal(dropP2Unconfirmed.pendingUnboardedPassengersCount, 0);
  assert.equal(dropP2Unconfirmed.masterTripRemainsActive, false);
  assert.equal(dropP2Unconfirmed.captainCanReturnAvailable, false);

  const dropP2Confirmed = evaluatePassengerDropoffContinuity({
    legs: legsP2Boarded,
    droppingRequestId: 'req-2',
    frozenAgreement: FROZEN,
    captainConfirmedReadiness: true,
  });
  assert.equal(dropP2Confirmed.captainCanReturnAvailable, true);
});

test('OP-CORIDE-0019 (3): BoardingSequenceController preserves popup across passenger updates, sanitizes dropoff, and uses composite keys', () => {
  const controllerPath = path.resolve(
    process.cwd(),
    'src/features/coride-sync/components/BoardingSequenceController.tsx',
  );
  const source = fs.readFileSync(controllerPath, 'utf8');

  assert.match(source, /\[frozenAgreement\.agreementId,\s*frozenAgreement\.tripId\]/);
  assert.doesNotMatch(source, /const\s+step\s*=\s*index\s*\+\s*1/);
  assert.match(source, /evaluatePassengerBoardingStart/);
  assert.match(source, /key=\{\`\$\{leg\.requestId\}-\$\{idx\}\`\}/);
  assert.match(source, /inFlightActionRef/);

  const malformedPassengers: BoardingPassengerItem[] = [
    {
      requestId: 'req-bad',
      passengerId: 'p-bad',
      displayLabel: 'راكب اختبار',
      distanceMeters: Number.NaN,
      durationSeconds: -50,
      boarded: true,
      droppedOff: false,
    },
  ];
  const html = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      clientFlag: 'true',
      serverFlag: 'true',
      frozenAgreement: FROZEN,
      passengers: malformedPassengers,
    }),
  );
  assert.match(html, /راكب اختبار/);
  assert.doesNotMatch(html, /NaN/);
});

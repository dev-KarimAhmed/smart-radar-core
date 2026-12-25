import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  CaptainPricingFreezeCard,
  createRiderAdRequest,
  evaluatePassengerBoardingStart,
  evaluatePassengerDropoffContinuity,
  freezeCaptainPricingSnapshot,
  listCaptainPriceExchangeOffers,
  publishCaptainAvailabilityAd,
  recordPassengerConsent,
  type ActiveRidePassengerLeg,
  type BoardingPassengerItem,
  type SovereignPricingRule,
} from '../contract';

const TRIP_ID = '17171717-1717-4171-8171-171717171799';
const CAPTAIN_ID = '17171717-1717-4171-8171-171717171701';

const SAR_RULE: SovereignPricingRule = {
  captainId: CAPTAIN_ID,
  perKmRate: 1.25,
  perMinuteRate: 0.2,
  minimumFare: 5.0,
  shortTripMaxMeters: 1000,
  optionalShareDiscountPercent: 20,
  currencyCode: 'SAR',
  minorUnitsPerMajor: 100,
  frozenAt: '2026-12-08T10:00:00.000Z',
  agreementVersion: 'v2.1-p13',
};

test('P8-A: freezeCaptainPricingSnapshot freezes exact minor units, validates ISO currency/scale, and propagates minorUnitsPerMajor in ad exchange', () => {
  const frozen = freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: SAR_RULE });
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(Object.isFrozen(frozen.rule), true);
  assert.equal(frozen.currencyCode, 'SAR');
  assert.equal(frozen.minorUnitsPerMajor, 100);
  assert.equal(frozen.perKmRateMinor, 125);
  assert.equal(frozen.perMinuteRateMinor, 20);
  assert.equal(frozen.minimumFareMinor, 500);
  assert.equal(frozen.agreementChannel, 'VERBAL_OFF_SYSTEM');
  assert.equal(frozen.platformImposedDiscountPercent, 0);
  assert.equal(frozen.platformImposedPenaltyAmount, 0);

  assert.throws(
    () => freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: { ...SAR_RULE, currencyCode: 'BAD1' } }),
    /currencyCode/,
  );
  assert.throws(
    () =>
      freezeCaptainPricingSnapshot({
        tripId: TRIP_ID,
        rule: { ...SAR_RULE, minorUnitsPerMajor: 500 as unknown as 100 },
      }),
    /minorUnitsPerMajor/,
  );

  // Ad exchange respects minorUnitsPerMajor=100 (2 decimal digits, no 3-decimal fils drift)
  const ad = publishCaptainAvailabilityAd({
    captainId: CAPTAIN_ID,
    origin: { lat: 24.7136, lng: 46.6753 },
    destination: { lat: 24.7743, lng: 46.7386 },
    declaredAvailableSeats: 3,
    pricingVenue: {
      captainId: CAPTAIN_ID,
      perKmRate: 1.33,
      perMinuteRate: 0.17,
      minimumFare: 5.0,
      shortTripMaxMeters: null,
      optionalShareDiscountPercent: 15,
      currencyCode: 'SAR',
      minorUnitsPerMajor: 100,
      frozenAt: '2026-12-08T10:00:00.000Z',
    },
    publishedAt: '2026-12-08T10:00:00.000Z',
  });
  const req = createRiderAdRequest({
    riderId: 'rider-sar-01',
    origin: { lat: 24.7136, lng: 46.6753 },
    destination: { lat: 24.7743, lng: 46.7386 },
    requestedSeats: 1,
    estimatedDistanceMeters: 5333,
    estimatedDurationSeconds: 617,
    createdAt: '2026-12-08T10:01:00.000Z',
  });
  const offers = listCaptainPriceExchangeOffers({ request: req, publishedAds: [ad] });
  assert.equal(offers.offers.length, 1);
  // Scaled to 100 minor units: exact integer when multiplied by 100
  assert.equal(Math.round(offers.offers[0].estimatedBaseFare * 100), offers.offers[0].estimatedBaseFare * 100);
  assert.equal(Math.round(offers.offers[0].estimatedFareIfShared * 100), offers.offers[0].estimatedFareIfShared * 100);
});

test('P8-B & P8-C: Consolidated CaptainPricingFreezeCard enforces Dual Fail-Closed, verbal off-system agreement (no system consent gate), and minor-unit pre-boarding reference', () => {
  const frozen = freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: SAR_RULE });

  // Dual Fail-Closed when flags are false
  const closedHtml = renderToStaticMarkup(
    React.createElement(CaptainPricingFreezeCard, {
      clientFlag: 'false',
      serverFlag: 'true',
      viewerRole: 'CAPTAIN',
      tripId: TRIP_ID,
      rule: SAR_RULE,
    }),
  );
  assert.equal(closedHtml, '');

  // CAPTAIN view displays minor units + freeze CTA before freeze
  const captainHtml = renderToStaticMarkup(
    React.createElement(CaptainPricingFreezeCard, {
      clientFlag: 'true',
      serverFlag: 'true',
      viewerRole: 'CAPTAIN',
      tripId: TRIP_ID,
      rule: SAR_RULE,
    }),
  );
  assert.match(captainHtml, /بطاقة تسعير الكابتن وتجميد الوحدات الصغرى/);
  assert.match(captainHtml, /125 وحدة صغرى/);
  assert.match(captainHtml, /500 وحدة صغرى/);
  assert.match(captainHtml, /تجميد لقطة التسعير بالوحدات الصغرى/);
  assert.match(captainHtml, /الاتفاق شفوي ومباشر بين الراكب والكابتن خارج النظام/);

  // RIDER view displays pre-boarding reference fare WITHOUT discount (0%) and NO electronic consent checkbox/gate
  const riderHtml = renderToStaticMarkup(
    React.createElement(CaptainPricingFreezeCard, {
      clientFlag: 'true',
      serverFlag: 'true',
      viewerRole: 'RIDER',
      tripId: TRIP_ID,
      rule: SAR_RULE,
      frozenAgreement: frozen,
      previewDistanceMeters: 8000,
      previewDurationSeconds: 600,
    }),
  );
  assert.match(riderHtml, /مرجع الأجرة الأساسية قبل الصعود/);
  assert.match(riderHtml, /12\.00 ر\.س/);
  assert.match(riderHtml, /1200 وحدة صغرى/);
  assert.match(riderHtml, /الاتفاق شفوي ومباشر بين الراكب والكابتن خارج النظام/);
  assert.doesNotMatch(riderHtml, /type="checkbox"/);

  // Reference consent helper includes minor-unit fields and guards optional minimumFare
  const refConsent = recordPassengerConsent({
    passengerId: 'p1',
    tripId: TRIP_ID,
    agreementVersion: 'v2.1-p13',
    consentRecordedAt: '2026-12-08T10:02:00.000Z',
    explicitlyConsented: true,
    baseFareBeforeDiscount: 12.0,
    minimumFare: 5.0,
    minorUnitsPerMajor: 100,
  });
  assert.equal(refConsent.baseFareBeforeDiscountMinor, 1200);
  assert.equal(refConsent.minorUnitsPerMajor, 100);
  assert.equal(refConsent.preBoardingDiscountPercent, 0);

  assert.throws(
    () =>
      recordPassengerConsent({
        passengerId: 'p1',
        tripId: TRIP_ID,
        agreementVersion: 'v2.1-p13',
        consentRecordedAt: '2026-12-08T10:02:00.000Z',
        explicitlyConsented: true,
        baseFareBeforeDiscount: 3.0,
        minimumFare: 5.0,
        minorUnitsPerMajor: 100,
      }),
    /INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM/,
  );
});

test('P8-D (1): Step 3 Drift Bug fixed — P1 stays while P2 drops off, then P3 boards as Step 3 (popup ONLY to PASSENGER_3, zero system consent blocker)', () => {
  const frozen = freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: SAR_RULE });
  const legsAfterP2Dropped: ActiveRidePassengerLeg[] = [
    { requestId: 'req-1', passengerId: 'p1', distanceMeters: 10000, durationSeconds: 900, boarded: true, droppedOff: false, isFirstPassenger: true, boardingOrder: 1 },
    { requestId: 'req-2', passengerId: 'p2', distanceMeters: 4000, durationSeconds: 300, boarded: true, droppedOff: true, boardingOrder: 2 },
    { requestId: 'req-3', passengerId: 'p3', distanceMeters: 6000, durationSeconds: 600, boarded: false, droppedOff: false },
  ];

  // Boarding succeeds immediately without any electronic system consent gate (verbal off-system agreement)
  const step3 = evaluatePassengerBoardingStart({
    legs: legsAfterP2Dropped,
    startingRequestId: 'req-3',
    frozenAgreement: frozen,
  });
  assert.equal(step3.actualStep, 3);
  assert.equal(step3.projectedDistinctActiveRequests, 2);
  assert.equal(step3.everBoardedDistinctRequests, 3);
  assert.equal(step3.decision.captainChimeEnabled, true);
  assert.deepEqual(step3.decision.popupTargets, ['PASSENGER_3']);
  assert.equal(step3.popupRecipients.length, 1);
  assert.equal(step3.popupRecipients[0].requestId, 'req-3');
  assert.equal(step3.agreementChannel, 'VERBAL_OFF_SYSTEM');
  assert.equal(step3.systemConsentGateEnforced, false);
});

test('P8-D (2): First passenger stays until last dropoff & preserves shared-segment minor-unit discount when dropping off last', () => {
  const frozen = freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: SAR_RULE });
  const legsWithP1AndP2: ActiveRidePassengerLeg[] = [
    {
      requestId: 'req-1', passengerId: 'p1', distanceMeters: 10000, durationSeconds: 900,
      soloDistanceMeters: 4000, sharedDistanceMeters: 6000,
      soloDurationSeconds: 300, sharedDurationSeconds: 600,
      boarded: true, droppedOff: false, isFirstPassenger: true, boardingOrder: 1,
    },
    { requestId: 'req-2', passengerId: 'p2', distanceMeters: 6000, durationSeconds: 600, boarded: true, droppedOff: false, boardingOrder: 2 },
  ];

  // Enforcing first-passenger-until-last blocks dropping P1 while P2 is onboard
  assert.throws(
    () =>
      evaluatePassengerDropoffContinuity({
        legs: legsWithP1AndP2,
        droppingRequestId: 'req-1',
        frozenAgreement: frozen,
        enforceFirstPassengerStaysUntilLastDropoff: true,
      }),
    /FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF/,
  );

  // BoardingSequenceController locks P1 dropoff button when enforceFirstPassengerStaysUntilLastDropoff=true
  const uiPassengers: BoardingPassengerItem[] = legsWithP1AndP2.map((l, i) => ({
    ...l,
    displayLabel: `راكب ${i + 1}`,
  }));
  const uiHtml = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      clientFlag: 'true',
      serverFlag: 'true',
      frozenAgreement: frozen,
      passengers: uiPassengers,
      enforceFirstPassengerStaysUntilLastDropoff: true,
    }),
  );
  assert.match(uiHtml, /يبقى الراكب الأول حتى إنزال آخر راكب/);
  assert.match(uiHtml, /الاتفاق شفوي بين الراكب والكابتن/);

  // Drop P2 first -> P1 remains onboard
  const dropP2 = evaluatePassengerDropoffContinuity({
    legs: legsWithP1AndP2,
    droppingRequestId: 'req-2',
    frozenAgreement: frozen,
    enforceFirstPassengerStaysUntilLastDropoff: true,
  });
  assert.equal(dropP2.firstPassengerRemainsOnboard, true);
  assert.equal(dropP2.masterTripRemainsActive, true);
  assert.equal(dropP2.systemConsentGateEnforced, false);

  // Drop P1 LAST -> solo (4km*1.25 + 5m*0.20 = 6.00 SAR) + shared (6km*1.25 + 10m*0.20 = 9.50 SAR @ 20% off = 7.60 SAR) => 13.60 SAR
  const legsP1Last = legsWithP1AndP2.map((l) => (l.requestId === 'req-2' ? { ...l, droppedOff: true } : l));
  const dropP1Last = evaluatePassengerDropoffContinuity({
    legs: legsP1Last,
    droppingRequestId: 'req-1',
    frozenAgreement: frozen,
    captainConfirmedReadiness: true,
    enforceFirstPassengerStaysUntilLastDropoff: true,
  });
  assert.equal(dropP1Last.droppedPassengerFare, 13.6);
  assert.equal(dropP1Last.masterTripRemainsActive, false);
  assert.equal(dropP1Last.firstPassengerRemainsOnboard, false);
  assert.equal(dropP1Last.captainCanReturnAvailable, true);
});

test('P8-E: Batch 17 SQL migration and Staging ROLLBACK verifier enforce security, minor units, Step 3 Drift fix, and verbal agreement', () => {
  const b17Path = path.join(process.cwd(), 'supabase/migrations/20261208130000_coride_sync_hardening_b17_pricing_boarding.sql');
  const verPath = path.join(process.cwd(), 'docs/coride-sync/verify_coride_sync_b17_pricing_boarding.sql');
  const b17 = fs.readFileSync(b17Path, 'utf8');
  const ver = fs.readFileSync(verPath, 'utf8');

  assert.ok(b17.split(/\r?\n/).length <= 350);
  assert.match(b17, /coride_board_passenger_atomic/);
  assert.match(b17, /coride_dropoff_passenger_atomic/);
  assert.match(b17, /INVALID_MINOR_UNITS_SCALE/);
  assert.match(b17, /VERBAL_OFF_SYSTEM/);
  assert.match(b17, /system_consent_gate_enforced/);
  assert.match(b17, /FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF/);
  assert.match(b17, /lock_timeout = '3s'/);
  assert.match(b17, /statement_timeout = '5s'/);
  assert.match(b17, /grant execute on function public\.coride_board_passenger_atomic[^\n]*to service_role/);
  assert.match(b17, /grant execute on function public\.coride_dropoff_passenger_atomic[^\n]*to service_role/);

  assert.match(ver, /^\s*begin;/im);
  assert.match(ver, /^\s*rollback;\s*$/im);
  assert.match(ver, /FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF/);
  assert.match(ver, /PASSENGER_3/);
});

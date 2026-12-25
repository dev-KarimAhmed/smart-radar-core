import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  ScheduledSyncWindowCard,
  createBrowserSafeUuid,
  evaluateTripEndTimerPopup,
  freezeCaptainPricingSnapshot,
  isCompleteConsentSnapshot,
  prepareUiDeterministicOptionsDisplay,
  validateStrictReservationPayload,
  type CaptainPricingSnapshot,
} from '../contract';
import { SemiVirtualCorideStore } from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_A = '22222222-2222-4222-8222-222222222222';
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PRICING: CaptainPricingSnapshot = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 15,
  frozenAt: '2026-12-04T08:00:00.000Z',
};

test('OP-CORIDE-0022 (1): Recursive PII sanitization strips nested PII & serialId, fails closed > depth 8, preserves non-PII candidateId', () => {
  const deepChain = (depth: number): Record<string, unknown> => {
    let node: Record<string, unknown> = { leak: 'deep-value' };
    for (let i = 0; i < depth; i += 1) {
      node = { nested: node };
    }
    return node;
  };

  const rawOptions = Array.from({ length: 11 }, (_, idx) => ({
    candidateId: `cand-00${idx + 1}`,
    displaySequence: idx + 1,
    serialId: `ACC-SERIAL-${idx + 1}`,
    phone: '+962790000000',
    whatsapp: '+962791111111',
    contact: 'direct-contact',
    rider: {
      fullName: 'Sensitive Rider',
      email: 'rider@example.com',
      serialId: 'NESTED-SERIAL-99',
      pickupH3: '892d44a2a0bffff',
    },
    legs: [{ passengerPhone: '+962792222222', seatCount: 1 }],
    deepExcess: deepChain(10),
  }));

  const prepared = prepareUiDeterministicOptionsDisplay(rawOptions);
  assert.equal(prepared.cappedCount, 9);
  assert.equal(prepared.maxUiDisplayOptions, 9);
  assert.equal(prepared.piiStripped, true);
  assert.equal(prepared.llmUsed, false);
  assert.equal(prepared.createsConfirmedBooking, false);
  assert.equal(prepared.imposesFinancialObligation, false);
  assert.equal(prepared.platformImposedDiscountPercent, 0);

  const first = prepared.options[0] as Record<string, unknown>;
  assert.equal(first.candidateId, 'cand-001');
  assert.equal(first.displaySequence, 1);
  assert.equal('serialId' in first, false);
  assert.equal('phone' in first, false);
  assert.equal('whatsapp' in first, false);
  assert.equal('contact' in first, false);

  const rider = first.rider as Record<string, unknown>;
  assert.equal('fullName' in rider, false);
  assert.equal('email' in rider, false);
  assert.equal('serialId' in rider, false);
  assert.equal(rider.pickupH3, '892d44a2a0bffff');

  const legs = first.legs as Array<Record<string, unknown>>;
  assert.equal('passengerPhone' in legs[0], false);
  assert.equal(legs[0].seatCount, 1);

  // Depth > 8 node is dropped Fail-Closed (leaf value cannot survive past maxDepth=8)
  assert.equal(JSON.stringify(first.deepExcess).includes('deep-value'), false);
});

test('OP-CORIDE-0022 (2): Consent snapshot requires matching passengerId & tripId when expected, and reserveSeatAtomic fails closed on COMPLETED/missing captainState', async () => {
  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    captainId: CAPTAIN_ID,
    originLat: 31.9539,
    originLng: 35.9106,
    destinationLat: 31.995,
    destinationLng: 35.86,
    polyline: 'amman_op0022',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 8000,
    durationSeconds: 780,
    headingDegrees: 315,
    passengerSeatCapacity: 3,
    pricingSnapshot: PRICING,
  });

  const baseConsent = {
    explicitlyConsented: true,
    agreementVersion: 'v22',
    consentRecordedAt: '2026-12-04T08:05:00.000Z',
    baseFareBeforeDiscount: 3.8,
  };

  // Missing passengerId or tripId when expected -> rejected Fail-Closed
  assert.equal(isCompleteConsentSnapshot(baseConsent, RIDER_A, trip.id), false);
  assert.equal(isCompleteConsentSnapshot({ ...baseConsent, passengerId: RIDER_A }, RIDER_A, trip.id), false);
  assert.equal(isCompleteConsentSnapshot({ ...baseConsent, tripId: trip.id }, RIDER_A, trip.id), false);
  assert.equal(
    isCompleteConsentSnapshot({ ...baseConsent, passengerId: null, tripId: 123 }, RIDER_A, trip.id),
    false,
  );
  assert.equal(
    validateStrictReservationPayload({
      seatsRequested: 1,
      consentSnapshot: baseConsent,
      idempotencyKey: 'idem-op0022-missing-id',
      expectedPassengerId: RIDER_A,
      expectedTripId: trip.id,
    }).errorCode,
    'INCOMPLETE_CONSENT_SNAPSHOT',
  );

  // Valid bound consent passes
  const validConsent = { ...baseConsent, passengerId: RIDER_A, tripId: trip.id };
  assert.equal(isCompleteConsentSnapshot(validConsent, RIDER_A, trip.id), true);

  // Store fails closed when captainState is COMPLETED
  store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'COMPLETED' });
  const rejectedCompleted = await store.reserveSeatAtomic({
    callerId: RIDER_A,
    tripId: trip.id,
    passengerId: RIDER_A,
    seatsRequested: 1,
    consentSnapshot: validConsent,
    idempotencyKey: 'idem-op0022-completed-cap',
  });
  assert.deepEqual(rejectedCompleted, { ok: false, code: 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS' });
  assert.equal(store.getTrip(trip.id)?.availablePassengerSeats, 3);

  // After captain explicitly confirms readiness back to AVAILABLE, reservation succeeds
  store.setCaptainState({
    captainId: CAPTAIN_ID,
    vehicleState: 'AVAILABLE',
    captainConfirmedReadiness: true,
  });
  const missingIdentityRes = await store.reserveSeatAtomic({
    callerId: RIDER_A,
    tripId: trip.id,
    passengerId: RIDER_A,
    seatsRequested: 1,
    consentSnapshot: baseConsent,
    idempotencyKey: 'idem-op0022-missing-store',
  });
  assert.deepEqual(missingIdentityRes, { ok: false, code: 'INVALID_CONSENT_SNAPSHOT' });

  const accepted = await store.reserveSeatAtomic({
    callerId: RIDER_A,
    tripId: trip.id,
    passengerId: RIDER_A,
    seatsRequested: 1,
    consentSnapshot: validConsent,
    idempotencyKey: 'idem-op0022-valid-ok',
  });
  assert.equal(accepted.ok, true);
});

test('OP-CORIDE-0022 (3): UI guards (try/catch unlock + once-per-request 10m chime) and crypto.getRandomValues UUID v4 fallback', () => {
  // 1. Cryptographic UUID v4 fallback when crypto.randomUUID is absent
  const origCrypto = globalThis.crypto;
  const mockCrypto = {
    getRandomValues: (arr: Uint8Array) => origCrypto.getRandomValues(arr),
  };
  Object.defineProperty(globalThis, 'crypto', { value: mockCrypto, configurable: true });
  try {
    const fallbackUuid = createBrowserSafeUuid();
    assert.match(fallbackUuid, UUID_V4_REGEX);
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: origCrypto, configurable: true });
  }

  // 2. ScheduledSyncWindowCard wraps handlers in try/catch to release inFlightActionRef on error
  const schedSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/features/coride-sync/components/ScheduledSyncWindowCard.tsx'),
    'utf8',
  );
  assert.equal(schedSrc.includes('inFlightActionRef.current = null;\n      throw err;'), true);
  const schedHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      clientFlag: 'true',
      serverFlag: 'true',
      minutesUntilDeparture: 70,
      requestedSeats: 1,
      riderConfirmed: false,
      captainLocked: false,
    }),
  );
  assert.equal(schedHtml.includes('تأكيد الراكب (90–60 دقيقة)'), true);

  // 3. BoardingSequenceController wires once-per-request onTripEndChime without silent forced termination
  const boardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/features/coride-sync/components/BoardingSequenceController.tsx'),
    'utf8',
  );
  assert.equal(boardSrc.includes('lastTripEndChimeRequestRef'), true);
  assert.equal(boardSrc.includes('onTripEndChime?.(tripEndPrompt.requestId)'), true);

  const agreement = freezeCaptainPricingSnapshot({
    tripId: 'trip-op0022',
    rule: { ...PRICING, agreementVersion: 'v22' },
  });
  const timerDecision = evaluateTripEndTimerPopup({
    tripId: 'trip-op0022',
    requestId: 'req-op0022-1',
    deviceReferenceTimeMs: 1_000_000,
    currentTimeMs: 1_000_000 + 10 * 60 * 1000,
    hasRecordedEnd: false,
  });
  assert.equal(timerDecision.showEndTripPopup, true);
  assert.equal(timerDecision.chimeEnabled, true);
  assert.equal(timerDecision.silentForcedTermination, false);

  const boardHtml = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      clientFlag: 'true',
      serverFlag: 'true',
      frozenAgreement: agreement,
      passengers: [
        {
          requestId: 'req-op0022-1',
          passengerId: RIDER_A,
          displayLabel: 'الراكب الأول',
          distanceMeters: 4200,
          durationSeconds: 480,
          boarded: true,
          droppedOff: false,
        },
      ],
      tripEndPrompt: timerDecision,
      onTripEndChime: () => undefined,
    }),
  );
  assert.equal(boardHtml.includes('تنبيه 10 دقائق · تأكيد إنهاء المقطع (req-op0022-1)'), true);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CORIDE_NEUTRAL_CLOSURE_LABELS_AR,
  advanceRiderAtomicSequence,
  buildNeutralPendingClosureAuditEvent,
  compareRiderRequestRoutes,
  compareRiderRequestTimeWindows,
  createRiderAdRequest,
  createRiderAtomicReference,
  extractRiderSpatiotemporalSnapshot,
  publishCaptainAvailabilityAd,
  recordAutonomousMutualConsent,
  resolvePendingCaptainConsentsOptionB,
  type PendingCaptainOfferLink,
} from '../contract';

const AMMAN_ABDALI = { lat: 31.9631, lng: 35.9082 };
const AMMAN_ABDALI_NEAR = { lat: 31.9645, lng: 35.9095 };
const AMMAN_JU = { lat: 32.0156, lng: 35.8729 };
const AMMAN_JU_NEAR = { lat: 32.0169, lng: 35.8741 };
const AMMAN_AIRPORT = { lat: 31.7226, lng: 35.9932 };

test('OP-CORIDE-0028 (1/6): rider_atomic_id + monotonic atomicSeq validation and progression', () => {
  const ref1 = createRiderAtomicReference('  rider-atomic-9001  ', 1);
  assert.equal(ref1.riderAtomicId, 'rider-atomic-9001');
  assert.equal(ref1.atomicSeq, 1);
  assert.equal(ref1.canonicalKey, 'rider-atomic-9001#1');
  assert.equal(Object.isFrozen(ref1), true);

  const ref2 = advanceRiderAtomicSequence(ref1);
  assert.equal(ref2.atomicSeq, 2);
  assert.equal(ref2.canonicalKey, 'rider-atomic-9001#2');
  assert.equal(ref1.atomicSeq, 1);

  assert.throws(() => createRiderAtomicReference('', 1), /VALID_RIDER_ATOMIC_ID_REQUIRED/);
  assert.throws(() => createRiderAtomicReference('rider-1', 0), /VALID_MONOTONIC_ATOMIC_SEQ_REQUIRED/);
  assert.throws(() => createRiderAtomicReference('rider-1', -3), /VALID_MONOTONIC_ATOMIC_SEQ_REQUIRED/);
  assert.throws(() => createRiderAtomicReference('rider-1', Number.NaN), /VALID_MONOTONIC_ATOMIC_SEQ_REQUIRED/);
  assert.throws(() => createRiderAtomicReference('rider-1', 1.5), /VALID_MONOTONIC_ATOMIC_SEQ_REQUIRED/);
});

test('OP-CORIDE-0028 (2/6): two-request route comparison verifies coordinates, heading, H3 cells, and Fail-Closed NaN', () => {
  const sameRoute = compareRiderRequestRoutes(
    { origin: AMMAN_ABDALI, destination: AMMAN_JU },
    { origin: AMMAN_ABDALI_NEAR, destination: AMMAN_JU_NEAR },
  );
  assert.equal(sameRoute.valid, true);
  assert.equal(sameRoute.sameCorridorAndDirection, true);
  assert.ok(sameRoute.originDeltaMeters < 300);
  assert.ok(sameRoute.destinationDeltaMeters < 300);
  assert.ok(sameRoute.headingDeltaDegrees < 5);

  const oppositeHeading = compareRiderRequestRoutes(
    { origin: AMMAN_ABDALI, destination: AMMAN_JU },
    { origin: AMMAN_JU, destination: AMMAN_ABDALI },
  );
  assert.equal(oppositeHeading.valid, true);
  assert.equal(oppositeHeading.sameCorridorAndDirection, false);
  assert.ok(oppositeHeading.headingDeltaDegrees > 170);

  const differentDest = compareRiderRequestRoutes(
    { origin: AMMAN_ABDALI, destination: AMMAN_JU },
    { origin: AMMAN_ABDALI, destination: AMMAN_AIRPORT },
  );
  assert.equal(differentDest.valid, true);
  assert.equal(differentDest.sameOriginH3, true);
  assert.equal(differentDest.sameDestinationH3, false);
  assert.equal(differentDest.sameCorridorAndDirection, false);

  const invalidCoords = compareRiderRequestRoutes(
    { origin: { lat: Number.NaN, lng: 35.9 }, destination: AMMAN_JU },
    { origin: AMMAN_ABDALI, destination: AMMAN_JU },
  );
  assert.equal(invalidCoords.valid, false);
  assert.equal(invalidCoords.sameCorridorAndDirection, false);
});

test('OP-CORIDE-0028 (3/6): execution time window & duration differentiate concurrent vs distinct sequential requests', () => {
  const overlapping = compareRiderRequestTimeWindows(
    { executionStartAt: '2026-12-05T08:00:00.000Z', estimatedDurationSeconds: 1800 },
    { executionStartAt: '2026-12-05T08:15:00.000Z', estimatedDurationSeconds: 1500 },
  );
  assert.equal(overlapping.valid, true);
  assert.equal(overlapping.intervalsOverlap, true);
  assert.equal(overlapping.overlapDurationMs, 15 * 60 * 1000);

  const distinctSequential = compareRiderRequestTimeWindows(
    { executionStartAt: '2026-12-05T08:00:00.000Z', estimatedDurationSeconds: 1200 },
    { executionStartAt: '2026-12-05T14:00:00.000Z', estimatedDurationSeconds: 1200 },
  );
  assert.equal(distinctSequential.valid, true);
  assert.equal(distinctSequential.intervalsOverlap, false);
  assert.equal(distinctSequential.overlapDurationMs, 0);

  const invalidWindow = compareRiderRequestTimeWindows(
    { executionStartAt: 'not-a-date', estimatedDurationSeconds: 900 },
    { executionStartAt: '2026-12-05T08:00:00.000Z', estimatedDurationSeconds: 900 },
  );
  assert.equal(invalidWindow.valid, false);
  assert.equal(invalidWindow.intervalsOverlap, false);
});

test('OP-CORIDE-0028 (4/6): Option-B closes unselected, superseded, mismatched, and stale offers neutrally while preserving selected and independent windows', () => {
  const nowIso = '2026-12-05T08:01:00.000Z';
  const nowMs = Date.parse(nowIso);

  const activeRequest = {
    requestId: 'req-active-2',
    riderAtomicId: 'rider-atomic-77',
    riderAtomicSeq: 2,
    origin: AMMAN_ABDALI,
    destination: AMMAN_JU,
    executionStartAt: '2026-12-05T08:00:00.000Z',
    estimatedDurationSeconds: 1800,
  };

  const pendingOffers: PendingCaptainOfferLink[] = [
    {
      offerLinkId: 'link-selected',
      adId: 'ad-cap-1',
      captainId: 'cap-1',
      requestId: 'req-active-2',
      riderAtomicId: 'rider-atomic-77',
      riderAtomicSeq: 2,
      origin: AMMAN_ABDALI_NEAR,
      destination: AMMAN_JU_NEAR,
      executionStartAt: '2026-12-05T08:02:00.000Z',
      estimatedDurationSeconds: 1700,
      offerCreatedAt: '2026-12-05T08:00:10.000Z',
      offerExpiresAt: '2026-12-05T08:03:10.000Z',
    },
    {
      offerLinkId: 'link-unselected-cap',
      adId: 'ad-cap-2',
      captainId: 'cap-2',
      requestId: 'req-active-2',
      riderAtomicId: 'rider-atomic-77',
      riderAtomicSeq: 2,
      origin: AMMAN_ABDALI,
      destination: AMMAN_JU,
      executionStartAt: '2026-12-05T08:00:00.000Z',
      estimatedDurationSeconds: 1800,
      offerCreatedAt: '2026-12-05T08:00:15.000Z',
      offerExpiresAt: '2026-12-05T08:03:15.000Z',
    },
    {
      offerLinkId: 'link-stale-expired',
      adId: 'ad-cap-3',
      captainId: 'cap-3',
      requestId: 'req-old-1',
      riderAtomicId: 'rider-atomic-77',
      riderAtomicSeq: 1,
      origin: AMMAN_ABDALI,
      destination: AMMAN_JU,
      executionStartAt: '2026-12-05T08:00:00.000Z',
      estimatedDurationSeconds: 1800,
      offerCreatedAt: '2026-12-05T07:55:00.000Z',
      offerExpiresAt: '2026-12-05T07:58:00.000Z',
    },
    {
      offerLinkId: 'link-independent-evening',
      adId: 'ad-cap-4',
      captainId: 'cap-4',
      requestId: 'req-evening-9',
      riderAtomicId: 'rider-atomic-77',
      riderAtomicSeq: 1,
      origin: AMMAN_ABDALI,
      destination: AMMAN_AIRPORT,
      executionStartAt: '2026-12-05T19:00:00.000Z',
      estimatedDurationSeconds: 2400,
      offerCreatedAt: '2026-12-05T08:00:20.000Z',
      offerExpiresAt: '2026-12-05T08:03:20.000Z',
    },
  ];

  const decisions = resolvePendingCaptainConsentsOptionB({
    activeRequest,
    pendingOffers,
    selectedCaptainId: 'cap-1',
    selectedAdId: 'ad-cap-1',
    nowMs,
  });

  assert.equal(decisions[0].action, 'KEEP_SELECTED_ACTIVE');
  assert.equal(decisions[0].neutralTechnicalReason, null);

  assert.equal(decisions[1].action, 'CLOSE_PENDING_NEUTRAL');
  assert.equal(decisions[1].neutralTechnicalReason, 'SESSION_STATE_SUPERSEDED');
  assert.equal(decisions[1].neutralDisplayNoticeAr, CORIDE_NEUTRAL_CLOSURE_LABELS_AR.SESSION_STATE_SUPERSEDED);

  assert.equal(decisions[2].action, 'CLOSE_PENDING_NEUTRAL');
  assert.equal(decisions[2].neutralTechnicalReason, 'STALE_OFFER_STATE');
  assert.equal(decisions[2].neutralDisplayNoticeAr, CORIDE_NEUTRAL_CLOSURE_LABELS_AR.STALE_OFFER_STATE);

  assert.equal(decisions[3].action, 'KEEP_ACTIVE_INDEPENDENT');
  assert.equal(decisions[3].neutralTechnicalReason, null);

  // Route mismatch check without captain selection
  const mismatchDecisions = resolvePendingCaptainConsentsOptionB({
    activeRequest: { ...activeRequest, destination: AMMAN_AIRPORT, riderAtomicSeq: 3 },
    pendingOffers: [pendingOffers[1]],
    nowMs,
  });
  assert.equal(mismatchDecisions[0].action, 'CLOSE_PENDING_NEUTRAL');
  assert.equal(mismatchDecisions[0].neutralTechnicalReason, 'ROUTE_OR_TIME_WINDOW_MISMATCH');
  assert.equal(mismatchDecisions[0].neutralDisplayNoticeAr, CORIDE_NEUTRAL_CLOSURE_LABELS_AR.ROUTE_OR_TIME_WINDOW_MISMATCH);

  for (const d of [...decisions, ...mismatchDecisions]) {
    assert.equal(d.captainProtectedFromHang, true);
    assert.equal(d.intervenesInDisputes, false);
    assert.equal(d.penalizesUsers, false);
    assert.equal(d.suppressesOrShadowbansUsers, false);
    assert.equal(d.imposesOperationalRestrictionsOnUsers, false);
    assert.equal(d.platformCommissionPercent, 0);
    assert.equal(d.platformImposedDiscountPercent, 0);
    assert.equal(d.platformImposedPenaltyAmount, 0);
    assert.equal(d.piiStripped, true);
    assert.equal(d.llmUsed, false);
    assert.equal(d.doctrine.networkModel, 'DIGITAL_ADVERTISING_NETWORK');
  }
});

test('OP-CORIDE-0028 (5/6): coride-ad-exchange propagates atomic tracking metadata and builds PII-free neutral audit events', () => {
  const ref = createRiderAtomicReference('rider-atom-55', 4);
  const req = createRiderAdRequest({
    riderId: 'rider-55',
    riderAtomicId: ref.riderAtomicId,
    riderAtomicSeq: ref.atomicSeq,
    origin: AMMAN_ABDALI,
    destination: AMMAN_JU,
    requestedSeats: 1,
    executionStartAt: '2026-12-05T10:00:00.000Z',
    estimatedDurationSeconds: 1200,
    createdAt: '2026-12-05T09:58:00.000Z',
  });
  assert.equal(req.riderAtomicId, 'rider-atom-55');
  assert.equal(req.riderAtomicSeq, 4);
  assert.equal(req.executionStartAt, '2026-12-05T10:00:00.000Z');

  const snapshot = extractRiderSpatiotemporalSnapshot(req);
  assert.equal(snapshot.riderAtomicId, 'rider-atom-55');
  assert.equal(snapshot.riderAtomicSeq, 4);

  const ad = publishCaptainAvailabilityAd({
    captainId: 'cap-55',
    origin: AMMAN_ABDALI,
    destination: AMMAN_JU,
    declaredAvailableSeats: 3,
    pricingVenue: {
      captainId: 'cap-55',
      perKmRate: 0.35,
      perMinuteRate: 0.05,
      minimumFare: 1.5,
      optionalShareDiscountPercent: 0,
      shortTripMaxMeters: null,
      frozenAt: '2026-12-05T09:50:00.000Z',
    },
    publishedAt: '2026-12-05T09:50:00.000Z',
  });
  const consent = recordAutonomousMutualConsent({
    ad,
    request: req,
    riderSelectedOffer: true,
    captainAcceptedRequest: true,
    recordedAt: '2026-12-05T09:59:00.000Z',
  });
  assert.equal(consent.riderAtomicId, 'rider-atom-55');
  assert.equal(consent.riderAtomicSeq, 4);

  const [closure] = resolvePendingCaptainConsentsOptionB({
    activeRequest: snapshot,
    pendingOffers: [{
      offerLinkId: 'link-old-3',
      adId: 'ad-other',
      captainId: 'cap-other',
      requestId: 'req-prev',
      riderAtomicId: 'rider-atom-55',
      riderAtomicSeq: 3,
      origin: AMMAN_ABDALI,
      destination: AMMAN_JU,
      executionStartAt: '2026-12-05T10:00:00.000Z',
      estimatedDurationSeconds: 1200,
      offerCreatedAt: '2026-12-05T09:57:00.000Z',
      offerExpiresAt: '2026-12-05T10:05:00.000Z',
    }],
    nowMs: Date.parse('2026-12-05T09:59:00.000Z'),
  });
  const audit = buildNeutralPendingClosureAuditEvent(closure, '2026-12-05T09:59:05.000Z');
  assert.equal(audit.actionType, 'PENDING_CONSENT_NEUTRAL_CLOSURE');
  assert.equal(audit.riderAtomicKey, 'rider-atom-55#3');
  assert.equal(audit.activeAtomicKey, 'rider-atom-55#4');
  assert.equal(audit.neutralTechnicalReason, 'SESSION_STATE_SUPERSEDED');
  assert.equal(audit.piiStripped, true);
  assert.equal(audit.platformCommissionPercent, 0);
});

test('OP-CORIDE-0028 (6/6): browser-safe SSOT guarantees (zero node:*, zero Buffer, zero LLM, <= 350 lines)', () => {
  const src = readFileSync('src/features/coride-sync/services/coride-rider-atomic-tracker.ts', 'utf8');
  assert.equal(src.includes('node:'), false);
  assert.equal(/\bBuffer\b/.test(src), false);
  assert.equal(/@google\/genai|openai|anthropic/i.test(src), false);
  assert.ok(src.split('\n').length <= 350, `Expected <= 350 lines, got ${src.split('\n').length}`);
});

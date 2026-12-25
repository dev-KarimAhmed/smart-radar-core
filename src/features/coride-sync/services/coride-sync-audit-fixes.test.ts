import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ScheduledSyncWindowCard,
  TripModeSelectorModal,
  computeCorideH3Cell,
  evaluateCandidateLocallyForCaptain,
  evaluateManualShortTripJoinFromTripGeometry,
  isValidCorideConsentSnapshot,
  selectServerCandidatesWithoutPII,
  validateRestorableSession,
  verifyRouteViaOsrmSafely,
  type CaptainPricingSnapshot,
  type ServerRawCandidateRecord,
} from '../contract';
import {
  ManualShortTripJoinIdempotencyLedger,
  SemiVirtualCorideStore,
  executeManualShortTripJoinAtomic,
  verifyOsrmAndAudit,
} from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_ID = '22222222-2222-4222-8222-222222222222';

const CORRIDOR = [
  { lat: 31.950, lng: 35.910 },
  { lat: 31.968, lng: 35.910 },
  { lat: 31.986, lng: 35.910 },
];

const PRICING: CaptainPricingSnapshot = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 2000,
  optionalShareDiscountPercent: 10,
  frozenAt: '2026-12-03T10:00:00.000Z',
};

function makeCandidate(overrides: Partial<ServerRawCandidateRecord> = {}): ServerRawCandidateRecord {
  const pickupLat = overrides.pickupLat ?? 31.955;
  const pickupLng = overrides.pickupLng ?? 35.910;
  const dropoffLat = overrides.dropoffLat ?? 31.980;
  const dropoffLng = overrides.dropoffLng ?? 35.910;
  return {
    candidateId: 'cand-audit-1',
    passengerId: RIDER_ID,
    pickupLat,
    pickupLng,
    pickupH3: overrides.pickupH3 ?? computeCorideH3Cell(pickupLat, pickupLng),
    dropoffLat,
    dropoffLng,
    dropoffH3: overrides.dropoffH3 ?? computeCorideH3Cell(dropoffLat, dropoffLng),
    requestedSeats: 1,
    departureWindowStart: '2026-12-03T10:00:00.000Z',
    departureWindowEnd: '2026-12-03T10:30:00.000Z',
    headingDegrees: 0,
    ...overrides,
  };
}

test('1. OSRM road detour/heading/timeout/unavailable NEVER auto-accept and ALWAYS append coride_audit_events', () => {
  const store = new SemiVirtualCorideStore();
  const tripId = '00000000-0000-4000-8000-000000000777';

  const timedOut = verifyOsrmAndAudit(store, {
    actorId: CAPTAIN_ID,
    tripId,
    osrmInput: { reachable: true, timedOut: true, routeDistanceMeters: 5000, routeDurationSeconds: 600 },
  });
  assert.equal(timedOut.check.verified, false);
  assert.equal(timedOut.check.autoAcceptAllowed, false);
  assert.equal(timedOut.check.outcome, 'REJECTED_TIMEOUT');
  assert.equal(timedOut.auditEvent.actionType, 'OSRM_ROUTE_VERIFICATION');

  const detour = verifyOsrmAndAudit(store, {
    actorId: CAPTAIN_ID,
    tripId,
    osrmInput: {
      reachable: true,
      timedOut: false,
      routeDistanceMeters: 8000,
      routeDurationSeconds: 700,
      baselineDistanceMeters: 5000,
      maxDetourRatio: 1.35,
    },
  });
  assert.equal(detour.check.verified, false);
  assert.equal(detour.check.outcome, 'REJECTED_EXCESSIVE_DETOUR');
  assert.equal(detour.check.autoAcceptAllowed, false);

  const heading = verifyOsrmAndAudit(store, {
    actorId: CAPTAIN_ID,
    tripId,
    osrmInput: {
      reachable: true,
      timedOut: false,
      routeDistanceMeters: 5200,
      routeDurationSeconds: 600,
      baselineDistanceMeters: 5000,
      expectedHeadingDegrees: 0,
      routeHeadingDegrees: 165,
      maxHeadingDeltaDegrees: 35,
    },
  });
  assert.equal(heading.check.verified, false);
  assert.equal(heading.check.outcome, 'REJECTED_HEADING_MISMATCH');
  assert.equal(heading.check.autoAcceptAllowed, false);

  const ok = verifyRouteViaOsrmSafely({
    reachable: true,
    timedOut: false,
    routeDistanceMeters: 5200,
    routeDurationSeconds: 600,
    baselineDistanceMeters: 5000,
    expectedHeadingDegrees: 5,
    routeHeadingDegrees: 12,
  });
  assert.equal(ok.verified, true);
  assert.equal(ok.autoAcceptAllowed, false);
  assert.equal(store.getAuditEvents().length, 3);
});

test('2. Auto-sync matcher excludes captain shortTripMaxMeters trips & legs, validates H3/coords, and uses 25m metric backtrack guard', () => {
  const store = new SemiVirtualCorideStore();
  const shortTrip = store.createMasterTrip({
    captainId: CAPTAIN_ID,
    status: 'OPEN',
    originLat: 31.950,
    originLng: 35.910,
    destinationLat: 31.964,
    destinationLng: 35.910,
    polyline: 'short_trip_poly',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 1600, // <= 2000m shortTripMaxMeters
    durationSeconds: 240,
    headingDegrees: 0,
    passengerSeatCapacity: 3,
    pricingSnapshot: PRICING,
  });

  const nowMs = Date.parse('2026-12-03T10:10:00.000Z');
  assert.equal(
    selectServerCandidatesWithoutPII({
      trip: shortTrip,
      captainState: store.getCaptainState(CAPTAIN_ID),
      rawCandidates: [makeCandidate()],
      isBlockedPair: () => false,
      nowMs,
    }).length,
    0,
  );

  const longStore = new SemiVirtualCorideStore();
  const longTrip = longStore.createMasterTrip({
    captainId: CAPTAIN_ID,
    status: 'ACTIVE',
    originLat: CORRIDOR[0].lat,
    originLng: CORRIDOR[0].lng,
    destinationLat: CORRIDOR[2].lat,
    destinationLng: CORRIDOR[2].lng,
    corridorPoints: CORRIDOR,
    polyline: 'long_trip_poly',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 10000, // 10 km -> 2% would have been 200m, metric guard must reject 150m backtrack!
    durationSeconds: 900,
    headingDegrees: 0,
    passengerSeatCapacity: 3,
    pricingSnapshot: PRICING,
  });

  // Spoofed H3 mismatch + short candidate leg (<= 2000m) must both be rejected by server pre-filter
  const spoofedH3 = makeCandidate({
    candidateId: 'cand-spoof',
    pickupH3: computeCorideH3Cell(31.980, 35.910),
  });
  const shortLeg = makeCandidate({
    candidateId: 'cand-short-leg',
    pickupLat: 31.955,
    pickupLng: 35.910,
    dropoffLat: 31.965, // ~1.1km <= 2000m
    dropoffLng: 35.910,
  });
  const validLongLeg = makeCandidate({ candidateId: 'cand-valid-long' });
  const selected = selectServerCandidatesWithoutPII({
    trip: longTrip,
    captainState: longStore.getCaptainState(CAPTAIN_ID),
    rawCandidates: [spoofedH3, shortLeg, validLongLeg],
    isBlockedPair: () => false,
    nowMs,
  });
  assert.deepEqual(selected.map((c) => c.candidateId), ['cand-valid-long']);

  // On a 10km route, 0.015 behind captain = 150m backtrack > 25m metric tolerance -> must reject!
  const behindEval = evaluateCandidateLocallyForCaptain({
    trip: longTrip,
    candidate: selected[0],
    captainCurrentProgress: 0.16, // pickup is ~0.139 -> ~210m behind (> 25m)
  });
  assert.equal(behindEval.noBacktracking, false);
  assert.ok(behindEval.reasons.includes('BACKTRACKING_DETECTED'));
});

test('3. Geometry-derived 150m Manual Short-Trip Join + atomic Idempotency + && consent/ack + 0% discount + audit trail', () => {
  const store = new SemiVirtualCorideStore();
  const ledger = new ManualShortTripJoinIdempotencyLedger();
  const activeTrip = store.createMasterTrip({
    captainId: CAPTAIN_ID,
    status: 'ACTIVE',
    originLat: CORRIDOR[0].lat,
    originLng: CORRIDOR[0].lng,
    destinationLat: CORRIDOR[2].lat,
    destinationLng: CORRIDOR[2].lng,
    corridorPoints: CORRIDOR,
    polyline: 'active_short_corridor',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 4000,
    durationSeconds: 420,
    headingDegrees: 0,
    passengerSeatCapacity: 3,
    pricingSnapshot: PRICING,
  });

  // Inside 150m (~47m east of corridor at 31.960, 35.9105)
  const validLat = 31.960;
  const validLng = 35.9105;
  const validH3 = computeCorideH3Cell(validLat, validLng);

  const ok = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_ID,
    tripId: activeTrip.id,
    passengerRequestId: 'req-manual-001',
    passengerLat: validLat,
    passengerLng: validLng,
    passengerH3: validH3,
    passengerHeadingDegrees: 5,
    captainCurrentProgress: 0.2,
    passengerConsentRecorded: true,
    captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-03T10:15:00.000Z',
    idempotencyKey: 'idem-manual-geom-0001',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.idempotentReplay, false);
  assert.equal(ok.platformImposedDiscountPercent, 0);
  assert.equal(ok.auditEvent.outcome, 'ACTIVATED');

  // Same key + same payload replays safely
  const replay = executeManualShortTripJoinAtomic(store, ledger, {
    captainId: CAPTAIN_ID,
    tripId: activeTrip.id,
    passengerRequestId: 'req-manual-001',
    passengerLat: validLat,
    passengerLng: validLng,
    passengerH3: validH3,
    passengerHeadingDegrees: 5,
    captainCurrentProgress: 0.2,
    passengerConsentRecorded: true,
    captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-03T10:15:00.000Z',
    idempotencyKey: 'idem-manual-geom-0001',
  });
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(replay.idempotentReplay, true);

  // Outside 150m (~280m east) rejected by geometry even without trusting caller distance
  const farLng = 35.913;
  const farDecision = evaluateManualShortTripJoinFromTripGeometry({
    trip: activeTrip,
    passengerRequestId: 'req-manual-002',
    passengerLat: 31.960,
    passengerLng: farLng,
    passengerH3: computeCorideH3Cell(31.960, farLng),
    passengerHeadingDegrees: 0,
    passengerConsentRecorded: true,
    captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-03T10:16:00.000Z',
    idempotencyKey: 'idem-manual-geom-0002',
  });
  assert.equal(farDecision.allowed, false);
  assert.equal(farDecision.platformImposedDiscountPercent, 0);
  assert.ok(farDecision.failedConditions.includes('OUTSIDE_150M_CORRIDOR'));

  // Opposite heading or missing either side of && is rejected
  const reverseOrSingleSide = evaluateManualShortTripJoinFromTripGeometry({
    trip: activeTrip,
    passengerRequestId: 'req-manual-003',
    passengerLat: validLat,
    passengerLng: validLng,
    passengerH3: validH3,
    passengerHeadingDegrees: 180,
    passengerConsentRecorded: false,
    captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-03T10:16:00.000Z',
    idempotencyKey: 'idem-manual-geom-0003',
  });
  assert.equal(reverseOrSingleSide.allowed, false);
  assert.ok(reverseOrSingleSide.failedConditions.includes('DIRECTION_NOT_ALIGNED'));
  assert.ok(reverseOrSingleSide.failedConditions.includes('BOTH_CONSENT_AND_ACK_REQUIRED'));
});

test('4. Unified explicitlyConsented gate, session restore non-empty IDs, and UI invalid requestedSeats fail-closed', () => {
  assert.equal(isValidCorideConsentSnapshot({ agreed: true }), false);
  assert.equal(isValidCorideConsentSnapshot({ explicitlyConsented: false }), false);
  assert.equal(isValidCorideConsentSnapshot({ explicitlyConsented: true }), false);
  assert.equal(isValidCorideConsentSnapshot({ explicitlyConsented: true, agreementVersion: 'v1', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 2.5 }), true);
  const badSession = validateRestorableSession(
    { savedAtIso: '2026-12-03T10:00:00.000Z', captainCurrentProgress: 0.4, lastCandidateIds: ['  '] },
    Date.parse('2026-12-03T10:05:00.000Z'),
  );
  assert.equal(badSession.valid, false);
  assert.equal(badSession.reason, 'INVALID_CANDIDATE_IDS');

  // UI invalid requestedSeats (0, -1, 1.5) fail-closed to empty markup
  for (const badSeats of [0, -1, 1.5, 99]) {
    assert.equal(
      renderToStaticMarkup(
        React.createElement(TripModeSelectorModal, {
          clientFlag: 'true',
          serverFlag: 'true',
          isShortTripByCaptainTable: false,
          requestedSeats: badSeats,
          onSelectMode: () => {},
        }),
      ),
      '',
    );
    assert.equal(
      renderToStaticMarkup(
        React.createElement(ScheduledSyncWindowCard, {
          clientFlag: 'true',
          serverFlag: 'true',
          minutesUntilDeparture: 75,
          requestedSeats: badSeats,
          riderConfirmed: false,
          captainLocked: false,
        }),
      ),
      '',
    );
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActiveSessionOpportunitiesCard,
  computeCorideH3Cell,
  createRiderAdRequest,
  publishCaptainAvailabilityAd,
  rankCandidatesLocallyForCaptain,
  recordAutonomousMutualConsent,
  type CandidateSummaryWithoutPII,
  type CorideTripRecord,
  type LatLngPoint,
} from '../contract';
import {
  evaluateActiveSessionCandidateWithOsrm,
  handleOsrmVerifyRequest,
  SemiVirtualCorideStore,
  type ActiveSessionOsrmDedupEntry,
} from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const TRIP_ID = '33333333-3333-4333-8333-333333333333';
const ORIGIN: LatLngPoint = { lat: 31.9500, lng: 35.9100 };
const MID: LatLngPoint = { lat: 31.9650, lng: 35.9100 };
const DEST: LatLngPoint = { lat: 31.9800, lng: 35.9100 };

function encodePolyline5(points: readonly LatLngPoint[]): string {
  let lastLat = 0, lastLng = 0, out = '';
  const enc = (val: number) => {
    let v = val < 0 ? ~(val << 1) : val << 1;
    while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    out += String.fromCharCode(v + 63);
  };
  for (const pt of points) {
    const lat = Math.round(pt.lat * 1e5), lng = Math.round(pt.lng * 1e5);
    enc(lat - lastLat); enc(lng - lastLng);
    lastLat = lat; lastLng = lng;
  }
  return out;
}

const NORTH_POLY = encodePolyline5([ORIGIN, MID, DEST]);

function buildTestContext(availablePassengerSeats = 2) {
  const store = new SemiVirtualCorideStore();
  const pricing = {
    captainId: CAPTAIN_ID, perKmRate: 0.25, perMinuteRate: 0.05, minimumFare: 1.5,
    shortTripMaxMeters: 1500, optionalShareDiscountPercent: 0,
    currencyCode: 'JOD', minorUnitsPerMajor: 1000 as const,
    frozenAt: '2026-12-08T08:00:00.000Z', agreementVersion: 'v1.0',
  };
  const created = store.createMasterTrip({
    captainId: CAPTAIN_ID, status: 'ACTIVE',
    originLat: ORIGIN.lat, originLng: ORIGIN.lng, destinationLat: DEST.lat, destinationLng: DEST.lng,
    corridorPoints: [ORIGIN, MID, DEST], polyline: NORTH_POLY,
    routeSource: 'osrm', routeVersion: '1', distanceMeters: 3340, durationSeconds: 420,
    headingDegrees: 0, passengerSeatCapacity: 4, pricingSnapshot: pricing,
  });
  const trip: CorideTripRecord = { ...created, availablePassengerSeats };
  const ad = publishCaptainAvailabilityAd({
    captainId: CAPTAIN_ID, origin: ORIGIN, destination: DEST,
    declaredAvailableSeats: 4, pricingVenue: pricing, publishedAt: '2026-12-08T08:00:00.000Z',
  });
  const req = createRiderAdRequest({
    riderId: RIDER_ID, origin: { lat: 31.9550, lng: 35.9100 }, destination: { lat: 31.9750, lng: 35.9100 },
    requestedSeats: 1, estimatedDistanceMeters: 2220, createdAt: '2026-12-08T08:01:00.000Z',
  });
  const mutualConsent = recordAutonomousMutualConsent({
    ad, request: req, riderSelectedOffer: true, captainAcceptedRequest: true,
    recordedAt: '2026-12-08T08:02:00.000Z',
  });
  return { store, trip, mutualConsent };
}

function makeCandidate(id: string, pickupLat: number, dropoffLat: number, requestedSeats = 1, headingDegrees = 0): CandidateSummaryWithoutPII {
  return {
    candidateId: id,
    pickupLat, pickupLng: 35.9100, pickupH3: computeCorideH3Cell(pickupLat, 35.9100),
    dropoffLat, dropoffLng: 35.9100, dropoffH3: computeCorideH3Cell(dropoffLat, 35.9100),
    requestedSeats,
    departureWindowStart: '2026-12-08T08:00:00.000Z',
    departureWindowEnd: '2026-12-08T09:00:00.000Z',
    headingDegrees,
    roadDistanceMeters: Math.max(300, Math.round(Math.abs(dropoffLat - pickupLat) * 111_000)),
  };
}

test('S6-A & S6-E: Pipeline rejects 0 seats, over-seat, self-consent, and route H3 mismatch before OSRM', async () => {
  let fetchCalls = 0;
  const fetchImpl: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 3500, duration: 450, geometry: NORTH_POLY }] }), { status: 200 });
  };
  const osrmConfig = { baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'], fetchImpl };
  const cand = makeCandidate('cand-1', 31.9550, 31.9750, 1);

  const ctx0 = buildTestContext(0);
  const zeroSeatRes = await evaluateActiveSessionCandidateWithOsrm(ctx0.store, {
    trip: ctx0.trip, captainState: ctx0.store.getCaptainState(CAPTAIN_ID), candidate: cand, mutualConsent: ctx0.mutualConsent, osrmConfig,
  });
  assert.equal(zeroSeatRes.eligible, false);
  assert.equal(zeroSeatRes.stage, 'PRECONDITION_REJECTED');
  assert.equal(zeroSeatRes.osrmInvoked, false);
  assert.ok(zeroSeatRes.reasons.includes('NO_AVAILABLE_SEATS_SCAN_CLOSED'));

  const ctx1 = buildTestContext(1);
  const overSeatRes = await evaluateActiveSessionCandidateWithOsrm(ctx1.store, {
    trip: ctx1.trip, captainState: ctx1.store.getCaptainState(CAPTAIN_ID), candidate: makeCandidate('cand-2', 31.9550, 31.9750, 2),
    mutualConsent: ctx1.mutualConsent, osrmConfig,
  });
  assert.equal(overSeatRes.osrmInvoked, false);
  assert.ok(overSeatRes.reasons.includes('INSUFFICIENT_SEATS'));

  const ctx2 = buildTestContext(2);
  const selfConsentRes = await evaluateActiveSessionCandidateWithOsrm(ctx2.store, {
    trip: ctx2.trip, captainState: ctx2.store.getCaptainState(CAPTAIN_ID), candidate: cand,
    mutualConsent: { ...ctx2.mutualConsent, riderId: CAPTAIN_ID }, osrmConfig,
  });
  assert.equal(selfConsentRes.osrmInvoked, false);
  assert.ok(selfConsentRes.reasons.includes('MUTUAL_CONSENT_NOT_CONFIRMED'));

  const badH3Trip: CorideTripRecord = {
    ...ctx2.trip,
    route: { ...ctx2.trip.route, originH3: computeCorideH3Cell(32.5, 35.8) },
  };
  const badH3Res = await evaluateActiveSessionCandidateWithOsrm(ctx2.store, {
    trip: badH3Trip, captainState: ctx2.store.getCaptainState(CAPTAIN_ID), candidate: cand, mutualConsent: ctx2.mutualConsent, osrmConfig,
  });
  assert.equal(badH3Res.osrmInvoked, false);
  assert.ok(badH3Res.reasons.includes('TRIP_ROUTE_COORDINATES_NOT_CONFIRMED'));
  assert.equal(fetchCalls, 0);
});

test('S6-F: Bounded TTL dedupCache prevents redundant OSRM HTTP hits and re-queries after expiry', async () => {
  const { store, trip, mutualConsent } = buildTestContext(2);
  let fetchCalls = 0;
  const fetchImpl: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({ code: 'Ok', routes: [{ distance: 3500, duration: 450, geometry: NORTH_POLY }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const cand = makeCandidate('cand-dedup', 31.9550, 31.9750, 1);
  const dedupCache = new Map<string, ActiveSessionOsrmDedupEntry>();
  const osrmConfig = { baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'], fetchImpl };
  const captainState = store.getCaptainState(CAPTAIN_ID);

  const r1 = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState, candidate: cand, mutualConsent, osrmConfig, dedupCache, dedupTtlMs: 30_000, nowMs: 1_000_000,
  });
  assert.equal(r1.eligible, true);
  assert.equal(r1.stage, 'VERIFIED_MANUAL_DECISION_REQUIRED');
  assert.equal(r1.osrmInvoked, true);
  assert.equal(r1.autoAcceptAllowed, false);
  assert.equal(fetchCalls, 1);

  const r2 = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState, candidate: cand, mutualConsent, osrmConfig, dedupCache, dedupTtlMs: 30_000, nowMs: 1_010_000,
  });
  assert.equal(r2.eligible, true);
  assert.equal(r2.osrmInvoked, false);
  assert.equal(fetchCalls, 1);

  const r3 = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState, candidate: cand, mutualConsent, osrmConfig, dedupCache, dedupTtlMs: 30_000, nowMs: 1_040_000,
  });
  assert.equal(r3.osrmInvoked, true);
  assert.equal(fetchCalls, 2);
});

test('S6-B: rankCandidatesLocallyForCaptain ranks deterministically, caps by seats, and closes at 0 seats', () => {
  const closed = rankCandidatesLocallyForCaptain({
    trip: buildTestContext(0).trip,
    candidates: [makeCandidate('c1', 31.9550, 31.9750, 1)],
  });
  assert.equal(closed.scanClosed, true);
  assert.equal(closed.reason, 'NO_AVAILABLE_SEATS_SCAN_CLOSED');
  assert.equal(closed.ranked.length, 0);

  const batch = rankCandidatesLocallyForCaptain({
    trip: buildTestContext(2).trip,
    candidates: [
      makeCandidate('c-over', 31.9550, 31.9750, 3),
      makeCandidate('c-reverse', 31.9750, 31.9550, 1, 180),
      makeCandidate('c-ok-b', 31.9600, 31.9780, 1),
      makeCandidate('c-ok-a', 31.9520, 31.9780, 1),
    ],
    bindCapToAvailableSeats: true,
  });
  assert.equal(batch.scanClosed, false);
  assert.equal(batch.ranked.length, 2);
  assert.equal(batch.rejectedCount, 2);
  assert.ok(batch.ranked[0].evaluation.score >= batch.ranked[1].evaluation.score);
});

test('S6-D: handleOsrmVerifyRequest enforces Dual Fail-Closed, Captain-only, H3 coherence, 0-seat closure, and 501 Sandbox', async () => {
  const enabledEnv = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };
  const cand = makeCandidate('cand-api', 31.9550, 31.9750, 1);
  const makeReq = (body: Record<string, unknown>) =>
    new Request('http://localhost/api/coride-sync/osrm/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  const baseDeps = {
    env: enabledEnv,
    getClientIp: () => '127.0.0.1',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok' as const, user: { id: CAPTAIN_ID, role: 'captain' } }),
  };

  const disabled = await handleOsrmVerifyRequest(makeReq({}), { ...baseDeps, env: { CORIDE_SYNC_ENABLED: 'false', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'false' } });
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.reason, 'CORIDE_SYNC_DISABLED');

  const riderBlocked = await handleOsrmVerifyRequest(makeReq({}), {
    ...baseDeps, verifyUser: async () => ({ status: 'ok' as const, user: { id: RIDER_ID, role: 'rider' } }),
  });
  assert.equal(riderBlocked.status, 403);
  assert.equal(riderBlocked.body.reason, 'ROLE_FORBIDDEN');

  const pricingBlocked = await handleOsrmVerifyRequest(makeReq({ tripId: TRIP_ID, candidateId: 'c1', finalFare: 10 }), baseDeps);
  assert.equal(pricingBlocked.status, 400);
  assert.equal(pricingBlocked.body.reason, 'FORBIDDEN_CLIENT_PRICING_FIELD');

  const validBody = {
    tripId: TRIP_ID, candidateId: cand.candidateId,
    pickupLat: cand.pickupLat, pickupLng: cand.pickupLng, dropoffLat: cand.dropoffLat, dropoffLng: cand.dropoffLng,
    pickupH3: cand.pickupH3, dropoffH3: cand.dropoffH3, requestedSeats: 1,
  };
  const fullClosed = await handleOsrmVerifyRequest(makeReq(validBody), {
    ...baseDeps, resolveTripMatchState: async () => ({ captainId: CAPTAIN_ID, passengerSeatCapacity: 4, availablePassengerSeats: 0 }),
  });
  assert.equal(fullClosed.status, 200);
  assert.equal(fullClosed.body.scanClosed, true);
  assert.equal(fullClosed.body.reason, 'NO_AVAILABLE_SEATS_SCAN_CLOSED');

  const sandbox501 = await handleOsrmVerifyRequest(makeReq(validBody), {
    ...baseDeps, resolveTripMatchState: async () => ({ captainId: CAPTAIN_ID, passengerSeatCapacity: 4, availablePassengerSeats: 2 }),
  });
  assert.equal(sandbox501.status, 501);
  assert.equal(sandbox501.body.targetAdapter, 'fetchAndVerifyOsrmRouteSafely');
  assert.equal(sandbox501.body.autoAcceptAllowed, false);
  assert.equal(sandbox501.body.llmUsed, false);
});

test('S6-C: ActiveSessionOpportunitiesCard enforces Dual Fail-Closed, 0-seat closure, OSRM Fail-Closed Arabic copy, and zero background workers', () => {
  const { trip } = buildTestContext(2);
  const cand = makeCandidate('cand-ui-1', 31.9550, 31.9750, 1);

  const offHtml = renderToStaticMarkup(React.createElement(ActiveSessionOpportunitiesCard, {
    clientFlag: 'false', serverFlag: 'false', trip, mutualConsentConfirmed: true, candidates: [cand],
  }));
  assert.equal(offHtml, '');

  const closedHtml = renderToStaticMarkup(React.createElement(ActiveSessionOpportunitiesCard, {
    clientFlag: 'true', serverFlag: 'true', trip: buildTestContext(0).trip, mutualConsentConfirmed: true, candidates: [cand],
  }));
  assert.match(closedHtml, /اكتملت المقاعد الشاغرة/);

  const activeHtml = renderToStaticMarkup(React.createElement(ActiveSessionOpportunitiesCard, {
    clientFlag: 'true', serverFlag: 'true', trip, mutualConsentConfirmed: true, candidates: [cand],
    osrmVerificationByCandidate: { 'cand-ui-1': { status: 'REJECTED_FAIL_CLOSED', reason: 'OSRM_TIMEOUT_SAFE_REJECT' } },
  }));
  assert.match(activeHtml, /فرص المسار النشط/);
  assert.match(activeHtml, /تجاوز مهلة OSRM/);

  const cardSrc = fs.readFileSync(path.join(process.cwd(), 'src/features/coride-sync/components/ActiveSessionOpportunitiesCard.tsx'), 'utf8');
  assert.match(cardSrc, /visibilitychange/);
  assert.match(cardSrc, /saveCaptainSessionSnapshot/);
  assert.match(cardSrc, /restoreCaptainSessionSnapshot/);
  assert.doesNotMatch(cardSrc, /serviceWorker|BackgroundSync|@google\/genai|openai/i);
});

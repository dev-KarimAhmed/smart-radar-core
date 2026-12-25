import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCorideH3Cell,
  createRiderAdRequest,
  publishCaptainAvailabilityAd,
  recordAutonomousMutualConsent,
  type CandidateSummaryWithoutPII,
  type LatLngPoint,
} from '../contract';
import {
  evaluateActiveSessionCandidateWithOsrm,
  fetchVerifyOsrmAndAudit,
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

const CAPTAIN_ID = '11111111-1111-4111-8111-00000000c006';
const RIDER_ID = '22222222-2222-4222-8222-00000000a006';
const ORIGIN: LatLngPoint = { lat: 31.9500, lng: 35.9100 };
const PICKUP: LatLngPoint = { lat: 31.9650, lng: 35.9100 };
const DROPOFF: LatLngPoint = { lat: 31.9850, lng: 35.9100 };
const DEST: LatLngPoint = { lat: 32.0000, lng: 35.9100 };
const NORTH_POLY = encodePolyline5([ORIGIN, PICKUP, DROPOFF, DEST]);

function buildFixture() {
  const store = new SemiVirtualCorideStore();
  const pricing = {
    captainId: CAPTAIN_ID, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
    shortTripMaxMeters: 1500, optionalShareDiscountPercent: 10,
    noShowOrCancelRuleNote: null, frozenAt: '2026-12-06T08:00:00.000Z', agreementVersion: 'v1.0',
  };
  const ad = publishCaptainAvailabilityAd({
    captainId: CAPTAIN_ID, origin: ORIGIN, destination: DEST,
    declaredAvailableSeats: 3, pricingVenue: pricing, publishedAt: '2026-12-06T08:00:00.000Z',
  });
  const req = createRiderAdRequest({
    riderId: RIDER_ID, origin: PICKUP, destination: DROPOFF,
    requestedSeats: 1, estimatedDistanceMeters: 2200, createdAt: '2026-12-06T08:01:00.000Z',
  });
  const mutualConsent = recordAutonomousMutualConsent({
    ad, request: req, riderSelectedOffer: true, captainAcceptedRequest: true,
    recordedAt: '2026-12-06T08:02:00.000Z',
  });
  const trip = store.createMasterTrip({
    captainId: CAPTAIN_ID, status: 'ACTIVE',
    originLat: ORIGIN.lat, originLng: ORIGIN.lng, destinationLat: DEST.lat, destinationLng: DEST.lng,
    corridorPoints: [ORIGIN, PICKUP, DROPOFF, DEST], polyline: NORTH_POLY,
    routeSource: 'osrm', routeVersion: '1', distanceMeters: 5560, durationSeconds: 540,
    headingDegrees: 0, passengerSeatCapacity: 3, pricingSnapshot: pricing,
  });
  const candidate: CandidateSummaryWithoutPII = {
    candidateId: 'cand-cmd06-01',
    pickupLat: PICKUP.lat, pickupLng: PICKUP.lng, pickupH3: computeCorideH3Cell(PICKUP.lat, PICKUP.lng),
    dropoffLat: DROPOFF.lat, dropoffLng: DROPOFF.lng, dropoffH3: computeCorideH3Cell(DROPOFF.lat, DROPOFF.lng),
    requestedSeats: 1, departureWindowStart: '2026-12-06T08:00:00.000Z',
    departureWindowEnd: '2026-12-06T08:30:00.000Z', headingDegrees: 0, roadDistanceMeters: 2224,
  };
  return { store, trip, mutualConsent, candidate };
}

test('SYNC-CMD-06 #1: Precondition Fail-Closed blocks missing consent or OFFLINE_PRIVATE_TRIP without calling OSRM', async () => {
  const { store, trip, mutualConsent, candidate } = buildFixture();
  let fetchCalled = 0;
  const mockFetch: typeof fetch = async () => { fetchCalled += 1; return new Response('{}'); };

  const noConsent = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState: store.getCaptainState(CAPTAIN_ID), mutualConsent: null, candidate,
    osrmConfig: { baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'], fetchImpl: mockFetch },
  });
  assert.equal(noConsent.eligible, false);
  assert.equal(noConsent.stage, 'PRECONDITION_REJECTED');
  assert.equal(noConsent.osrmInvoked, false);
  assert.equal(noConsent.autoAcceptAllowed, false);
  assert.ok(noConsent.reasons.includes('MUTUAL_CONSENT_NOT_CONFIRMED'));
  assert.equal(fetchCalled, 0);

  store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'OFFLINE_PRIVATE_TRIP', isPrivateOffplatform: true });
  const privateCap = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState: store.getCaptainState(CAPTAIN_ID), mutualConsent, candidate,
    osrmConfig: { baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'], fetchImpl: mockFetch },
  });
  assert.equal(privateCap.eligible, false);
  assert.equal(privateCap.stage, 'PRECONDITION_REJECTED');
  assert.equal(privateCap.osrmInvoked, false);
  assert.equal(fetchCalled, 0);
  assert.equal(store.getAuditEvents().length, 2);
});

test('SYNC-CMD-06 #2: Local geometric failure (backtracking/heading) stops early & logs audit without calling OSRM', async () => {
  const { store, trip, mutualConsent, candidate } = buildFixture();
  let fetchCalled = 0;
  const mockFetch: typeof fetch = async () => { fetchCalled += 1; return new Response('{}'); };

  const backtracked = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState: store.getCaptainState(CAPTAIN_ID), mutualConsent, candidate,
    captainCurrentProgress: 0.75,
    osrmConfig: { baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'], fetchImpl: mockFetch },
  });
  assert.equal(backtracked.eligible, false);
  assert.equal(backtracked.stage, 'LOCAL_GEOMETRY_REJECTED');
  assert.equal(backtracked.osrmInvoked, false);
  assert.equal(backtracked.autoAcceptAllowed, false);
  assert.ok(backtracked.reasons.includes('BACKTRACKING_DETECTED'));
  assert.equal(fetchCalled, 0);
  assert.equal(store.getAuditEvents().at(-1)?.outcome, 'REJECTED_LOCAL_GEOMETRY');
});

test('SYNC-CMD-06 #3: Guarded HTTP OSRM failures (timeout/SSRF/detour) ALWAYS fail closed & write coride_audit_events', async () => {
  const { store, trip } = buildFixture();

  const ssrf = await fetchVerifyOsrmAndAudit(store, {
    actorId: CAPTAIN_ID, tripId: trip.id,
    osrmFetch: {
      baseUrl: 'http://169.254.169.254/latest/meta-data', allowedHosts: ['osrm.bynkcom.com'],
      origin: ORIGIN, destination: DEST,
    },
  });
  assert.equal(ssrf.check.verified, false);
  assert.equal(ssrf.autoAcceptAllowed, false);
  assert.equal(ssrf.urlRejectedReason, 'OSRM_HOST_PRIVATE_OR_METADATA_BLOCKED');
  assert.equal(ssrf.auditEvent.actionType, 'OSRM_ROUTE_VERIFICATION');
  assert.equal(ssrf.auditEvent.payload.urlRejectedReason, 'OSRM_HOST_PRIVATE_OR_METADATA_BLOCKED');

  const timedOut = await fetchVerifyOsrmAndAudit(store, {
    actorId: CAPTAIN_ID, tripId: trip.id,
    osrmFetch: {
      baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'],
      origin: ORIGIN, destination: DEST, timeoutMs: 200,
      fetchImpl: ((_u: unknown, init?: RequestInit) =>
        new Promise((_r, rej) => { init?.signal?.addEventListener('abort', () => rej(new Error('Aborted'))); })) as typeof fetch,
    },
  });
  assert.equal(timedOut.check.verified, false);
  assert.equal(timedOut.check.outcome, 'REJECTED_TIMEOUT');
  assert.equal(timedOut.autoAcceptAllowed, false);
  assert.equal(timedOut.auditEvent.outcome, 'REJECTED_TIMEOUT');
  assert.equal(store.getAuditEvents().length, 2);
});

test('SYNC-CMD-06 #4: Full active-session pipeline verifies road geometry & NEVER auto-accepts (0% commission, zero LLM/PII)', async () => {
  const { store, trip, mutualConsent, candidate } = buildFixture();
  const mockOkFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({ code: 'Ok', routes: [{ distance: 5900, duration: 600, geometry: NORTH_POLY }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

  const ok = await evaluateActiveSessionCandidateWithOsrm(store, {
    trip, captainState: store.getCaptainState(CAPTAIN_ID), mutualConsent, candidate,
    captainCurrentProgress: 0.1,
    osrmConfig: { baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'], fetchImpl: mockOkFetch },
  });
  assert.equal(ok.eligible, true);
  assert.equal(ok.stage, 'VERIFIED_MANUAL_DECISION_REQUIRED');
  assert.equal(ok.osrmInvoked, true);
  assert.equal(ok.autoAcceptAllowed, false);
  assert.equal(ok.piiStripped, true);
  assert.equal(ok.llmUsed, false);
  assert.equal(ok.platformCommissionPercent, 0);
  assert.equal(ok.platformImposedDiscountPercent, 0);
  assert.equal(ok.platformImposedPenaltyAmount, 0);
  assert.equal(ok.auditEvent.actionType, 'OSRM_ROUTE_VERIFICATION');
  assert.equal(ok.auditEvent.outcome, 'VERIFIED');
  assert.equal(store.getAuditEvents().length, 1);
});

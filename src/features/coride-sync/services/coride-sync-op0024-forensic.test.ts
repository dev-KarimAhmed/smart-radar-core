import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CORIDE_OSRM_MAX_RESPONSE_BYTES,
  fetchAndVerifyOsrmRouteSafely,
  validateOsrmServerBaseUrl,
} from './osrm-server-adapter';
import {
  classifyCorideOperationMode,
  handleManualShortTripJoinRequest,
  type CorideSandboxRouteDeps,
} from './coride-api-handlers';
import {
  executeManualShortTripJoinAtomic,
  ManualShortTripJoinIdempotencyLedger,
} from './coride-sandbox-audit-ops';
import { computeCorideH3Cell } from './h3-spatial';
import { SemiVirtualCorideStore } from './semi-virtual-store';

function makePricing(captainId: string) {
  return {
    captainId,
    perKmRate: 0.35,
    perMinuteRate: 0.08,
    minimumFare: 1.5,
    shortTripMaxMeters: 150,
    optionalShareDiscountPercent: null,
    noShowOrCancelRuleNote: null,
    frozenAt: '2026-12-04T00:00:00.000Z',
  };
}

function makeConsent(passengerId: string, tripId: string) {
  return {
    explicitlyConsented: true,
    passengerId,
    tripId,
    agreementVersion: 'v1.0',
    consentRecordedAt: '2026-12-04T00:05:00.000Z',
    baseFareBeforeDiscount: 3.25,
  };
}

async function runTests(): Promise<void> {
  // 1. Manual-join idempotency ownership, captain state & user_blocks parity
  {
    const store = new SemiVirtualCorideStore();
    const ledger = new ManualShortTripJoinIdempotencyLedger();
    const trip = store.createMasterTrip({
      id: '11111111-1111-4111-8111-111111111111',
      captainId: 'cap-op24-1',
      status: 'ACTIVE',
      originLat: 31.9539,
      originLng: 35.9106,
      destinationLat: 31.9939,
      destinationLng: 35.9106,
      polyline: 'encoded_corridor_op24',
      routeSource: 'osrm-jordan',
      routeVersion: 'v1',
      distanceMeters: 4450,
      durationSeconds: 420,
      headingDegrees: 0,
      passengerSeatCapacity: 3,
      pricingSnapshot: makePricing('cap-op24-1'),
    });
    const passengerH3 = computeCorideH3Cell(31.9700, 35.9106);
    const baseInput = {
      captainId: 'cap-op24-1',
      tripId: trip.id,
      passengerRequestId: '22222222-2222-4222-8222-222222222222',
      passengerId: 'pass-op24-1',
      passengerLat: 31.9700,
      passengerLng: 35.9106,
      passengerH3,
      passengerHeadingDegrees: 0,
      captainCurrentProgress: 0.1,
      passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true,
      activatedAt: '2026-12-04T00:10:00.000Z',
      idempotencyKey: 'mj-op0024-key-0001',
    };

    const first = executeManualShortTripJoinAtomic(store, ledger, baseInput);
    assert.equal(first.ok, true);
    assert.equal(first.ok && first.idempotentReplay, false);

    const replay = executeManualShortTripJoinAtomic(store, ledger, baseInput);
    assert.equal(replay.ok, true);
    assert.equal(replay.ok && replay.idempotentReplay, true);

    const crossCaptain = executeManualShortTripJoinAtomic(store, ledger, {
      ...baseInput,
      captainId: 'cap-other',
    });
    assert.equal(crossCaptain.ok, false);
    assert.equal(!crossCaptain.ok && crossCaptain.code, 'IDEMPOTENCY_KEY_CONFLICT');

    const payloadMismatch = executeManualShortTripJoinAtomic(store, ledger, {
      ...baseInput,
      passengerId: 'pass-other',
    });
    assert.equal(payloadMismatch.ok, false);
    assert.equal(!payloadMismatch.ok && payloadMismatch.code, 'IDEMPOTENCY_PAYLOAD_MISMATCH');

    const selfJoin = executeManualShortTripJoinAtomic(store, ledger, {
      ...baseInput,
      passengerId: 'cap-op24-1',
      idempotencyKey: 'mj-op0024-key-0002',
    });
    assert.equal(selfJoin.ok, false);
    assert.equal(!selfJoin.ok && selfJoin.code, 'SELF_RESERVATION_FORBIDDEN');

    store.addUserBlock('cap-op24-1', 'pass-blocked');
    const blockedJoin = executeManualShortTripJoinAtomic(store, ledger, {
      ...baseInput,
      passengerId: 'pass-blocked',
      idempotencyKey: 'mj-op0024-key-0003',
    });
    assert.equal(blockedJoin.ok, false);
    assert.equal(!blockedJoin.ok && blockedJoin.code, 'BLOCKED_PAIR');

    store.setCaptainState({ captainId: 'cap-op24-1', vehicleState: 'OFFLINE_PRIVATE_TRIP', isPrivateOffplatform: true });
    const privateCapJoin = executeManualShortTripJoinAtomic(store, ledger, {
      ...baseInput,
      passengerId: 'pass-op24-2',
      idempotencyKey: 'mj-op0024-key-0004',
    });
    assert.equal(privateCapJoin.ok, false);
    assert.equal(!privateCapJoin.ok && privateCapJoin.code, 'MASTER_TRIP_NOT_ACTIVE');
  }

  // 2. OSRM adapter: mandatory allowlist, IPv4-mapped IPv6, CGNAT, and 256 KiB bounded body
  {
    const noAllowlist = validateOsrmServerBaseUrl('https://osrm.bynkcom.com');
    assert.equal(noAllowlist.valid, false);
    assert.equal(noAllowlist.reason, 'OSRM_ALLOWLIST_REQUIRED');

    for (const blockedUrl of [
      'https://[::ffff:127.0.0.1]',
      'https://[::ffff:7f00:1]',
      'https://[::ffff:169.254.169.254]',
      'https://100.64.0.1',
      'https://100.127.255.254',
    ]) {
      const check = validateOsrmServerBaseUrl(blockedUrl, { allowedHosts: ['osrm.bynkcom.com'] });
      assert.equal(check.valid, false, `Expected ${blockedUrl} to be blocked`);
      assert.equal(check.reason, 'OSRM_HOST_PRIVATE_OR_METADATA_BLOCKED');
    }

    const oversizedChunk = new Uint8Array(CORIDE_OSRM_MAX_RESPONSE_BYTES + 2048).fill(65);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversizedChunk);
        controller.close();
      },
    });
    const oversizedRes = await fetchAndVerifyOsrmRouteSafely({
      baseUrl: 'https://osrm.bynkcom.com',
      allowedHosts: ['osrm.bynkcom.com'],
      origin: { lat: 31.9539, lng: 35.9106 },
      destination: { lat: 31.9939, lng: 35.9106 },
      fetchImpl: (async () => new Response(stream, { status: 200 })) as typeof fetch,
    });
    assert.equal(oversizedRes.check.verified, false);
    assert.equal(oversizedRes.check.autoAcceptAllowed, false);
    assert.equal(oversizedRes.polyline, null);
    assert.equal(oversizedRes.urlRejectedReason, 'OSRM_RESPONSE_TOO_LARGE');
  }

  // 3. Required passengerHeadingDegrees, CAPTAIN_ALREADY_HAS_OPEN_TRIP, CAPTAIN_BOUND_TO_ANOTHER_TRIP, and classifyCorideOperationMode
  {
    const store = new SemiVirtualCorideStore();
    const baseRoute = {
      originLat: 31.9539, originLng: 35.9106, destinationLat: 31.9939, destinationLng: 35.9106,
      routeSource: 'osrm-jordan', routeVersion: 'v1', distanceMeters: 4450, durationSeconds: 420,
      headingDegrees: 0, passengerSeatCapacity: 3,
    };
    const tripA = store.createMasterTrip({
      ...baseRoute, id: '33333333-3333-4333-8333-333333333333', captainId: 'cap-single-op24',
      status: 'ACTIVE', polyline: 'poly_a', pricingSnapshot: makePricing('cap-single-op24'),
    });
    assert.throws(
      () => store.createMasterTrip({
        ...baseRoute, id: '44444444-4444-4444-8444-444444444444', captainId: 'cap-single-op24',
        status: 'OPEN', polyline: 'poly_b', pricingSnapshot: makePricing('cap-single-op24'),
      }),
      /CAPTAIN_ALREADY_HAS_OPEN_TRIP/,
    );
    const tripBound = store.createMasterTrip({
      ...baseRoute, id: '44444444-4444-4444-8444-444444444444', captainId: 'cap-bound-op24',
      status: 'OPEN', polyline: 'poly_b', pricingSnapshot: makePricing('cap-bound-op24'),
    });
    store.setCaptainState({ captainId: 'cap-bound-op24', vehicleState: 'ON_TRIP', activeTripId: tripA.id });

    const resA = await store.reserveSeatAtomic({
      callerId: 'pass-a', tripId: tripA.id, passengerId: 'pass-a', seatsRequested: 1,
      consentSnapshot: makeConsent('pass-a', tripA.id), idempotencyKey: 'res-op24-trip-a-1',
    });
    assert.equal(resA.ok, true);

    const resB = await store.reserveSeatAtomic({
      callerId: 'pass-b', tripId: tripBound.id, passengerId: 'pass-b', seatsRequested: 1,
      consentSnapshot: makeConsent('pass-b', tripBound.id), idempotencyKey: 'res-op24-trip-b-1',
    });
    assert.equal(resB.ok, false);
    assert.equal(!resB.ok && resB.code, 'CAPTAIN_BOUND_TO_ANOTHER_TRIP');

    const resA2 = await store.reserveSeatAtomic({
      callerId: 'pass-b', tripId: tripA.id, passengerId: 'pass-b', seatsRequested: 1,
      consentSnapshot: makeConsent('pass-b', tripA.id), idempotencyKey: 'res-op24-trip-a-2',
    });
    assert.equal(resA2.ok, true);

    const deps: CorideSandboxRouteDeps = {
      env: { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' },
      getClientIp: () => '198.51.100.10',
      consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
      verifyUser: async () => ({ status: 'ok', user: { id: 'cap-single-op24', role: 'captain' } }),
      resolveTripForManualJoin: async (id) => (id === tripA.id ? tripA : null),
    };
    const h3 = computeCorideH3Cell(31.9700, 35.9106);
    const missingHeadingReq = new Request('https://example.com/api/coride-sync/manual-join', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-op24-heading-01' },
      body: JSON.stringify({
        tripId: tripA.id,
        passengerRequestId: '55555555-5555-4555-8555-555555555555',
        isMasterTripActive: true,
        hasMasterRouteReference: true,
        passengerLat: 31.9700,
        passengerLng: 35.9106,
        passengerH3: h3,
        distanceToMasterCorridorMeters: 50,
        directionAlignedWithoutReverse: true,
        passengerConsentRecorded: true,
        captainAcknowledgmentRecorded: true,
        activatedAt: '2026-12-04T00:10:00.000Z',
      }),
    });
    const headingOut = await handleManualShortTripJoinRequest(missingHeadingReq, deps);
    assert.equal(headingOut.status, 400);
    assert.equal(headingOut.body.reason, 'MISSING_OR_INVALID_PASSENGER_HEADING');

    const nowMs = Date.parse('2026-12-04T00:00:00.000Z');
    const priv = classifyCorideOperationMode({ requestedPath: 'PRIVATE_TRIP', nowMs });
    assert.equal(priv.allowed && priv.mode, 'PRIVATE_EXISTING_SYSTEM');
    assert.equal(priv.allowed && priv.handledByCorideSync, false);

    const sched = classifyCorideOperationMode({
      requestedPath: 'SHARED_OR_SYNC',
      desiredDepartureAt: '2026-12-05T00:00:00.000Z',
      nowMs,
      captainVehicleState: 'AVAILABLE',
    });
    assert.equal(sched.allowed && sched.mode, 'SCHEDULED_SYNC_POOL');

    const badWindow = classifyCorideOperationMode({
      requestedPath: 'SHARED_OR_SYNC',
      desiredDepartureAt: '2026-12-04T03:00:00.000Z',
      nowMs,
    });
    assert.equal(badWindow.allowed, false);
    assert.equal(!badWindow.allowed && badWindow.reason, 'OUTSIDE_SCHEDULED_SYNC_WINDOW_6_TO_72H');

    const shortTrip = classifyCorideOperationMode({ requestedPath: 'SHARED_OR_SYNC', isShortTrip: true, nowMs });
    assert.equal(shortTrip.allowed, false);
    assert.equal(!shortTrip.allowed && shortTrip.reason, 'SHORT_TRIP_MANUAL_JOIN_ONLY_AFTER_START');

    const offlineCap = classifyCorideOperationMode({
      requestedPath: 'SHARED_OR_SYNC',
      captainVehicleState: 'OFFLINE_PRIVATE_TRIP',
      nowMs,
    });
    assert.equal(offlineCap.allowed, false);
    assert.equal(!offlineCap.allowed && offlineCap.reason, 'CAPTAIN_NOT_AVAILABLE_FOR_SYNC');

    const instant = classifyCorideOperationMode({
      requestedPath: 'SHARED_OR_SYNC',
      captainVehicleState: 'AVAILABLE',
      nowMs,
    });
    assert.equal(instant.allowed && instant.mode, 'INSTANT_CO_RIDE_SYNC');
  }

  // 4. Migration #5 & SQL verifier static security clauses
  {
    const mig5 = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261203090000_coride_sync_hardening_b5.sql'),
      'utf8',
    );
    const verifier = fs.readFileSync(
      path.join(process.cwd(), 'docs/coride-sync/verify_coride_sync_migration.sql'),
      'utf8',
    );
    for (const token of [
      'idx_coride_audit_manual_join_idem',
      'IDEMPOTENCY_KEY_CONFLICT',
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
      'CAPTAIN_BOUND_TO_ANOTHER_TRIP',
      'FORBIDDEN_CLIENT_PRICING_FIELD',
      'coride_enqueue_scheduled_pool_atomic',
      'coride_upsert_leg_atomic',
      'to service_role',
    ]) {
      assert.ok(mig5.includes(token), `Migration #5 missing token: ${token}`);
    }
    assert.ok(verifier.includes('idx_coride_audit_manual_join_idem'));
    assert.ok(verifier.includes('coride_enqueue_scheduled_pool_atomic'));
    assert.ok(verifier.includes('coride_upsert_leg_atomic'));
  }

  console.log('OP-CORIDE-0024 FORENSIC TESTS PASSED (4/4)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

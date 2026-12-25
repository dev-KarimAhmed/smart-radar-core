import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCorridorH3Cells,
  computeCorideH3Cell,
  evaluateCandidateLocallyForCaptain,
  evaluateManualShortTripJoin,
  isAllowedCorideRole,
  isCandidateWithinCorridorH3,
  isValidCorideConsentSnapshot,
  isValidCorideIdempotencyKey,
  isValidRequestedSeatCount,
  restoreCaptainSessionSnapshot,
  saveCaptainSessionSnapshot,
  selectServerCandidatesWithoutPII,
  verifyRouteViaOsrmSafely,
  type CaptainPricingSnapshot,
  type LatLngPoint,
  type ServerRawCandidateRecord,
  type SessionStorageAdapter,
} from '../contract';
import { SemiVirtualCorideStore } from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_A = '22222222-2222-4222-8222-222222222222';
const RIDER_B = '33333333-3333-4333-8333-333333333333';

const BASE_PRICING: CaptainPricingSnapshot = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: null,
  frozenAt: '2026-12-03T08:00:00.000Z',
};

// Amman NW corridor: Abdoun -> 5th Circle -> Sports City -> University of Jordan
const AMMAN_CORRIDOR: LatLngPoint[] = [
  { lat: 31.947, lng: 35.893 },
  { lat: 31.959, lng: 35.881 },
  { lat: 31.984, lng: 35.898 },
  { lat: 32.015, lng: 35.872 },
];

function createAmmanCorridorTrip(store: SemiVirtualCorideStore, capacity = 3) {
  return store.createMasterTrip({
    captainId: CAPTAIN_ID,
    originLat: AMMAN_CORRIDOR[0].lat,
    originLng: AMMAN_CORRIDOR[0].lng,
    destinationLat: AMMAN_CORRIDOR[3].lat,
    destinationLng: AMMAN_CORRIDOR[3].lng,
    corridorPoints: AMMAN_CORRIDOR,
    polyline: 'amman_corridor_v1',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 9200,
    durationSeconds: 960,
    headingDegrees: 345,
    passengerSeatCapacity: capacity,
    pricingSnapshot: BASE_PRICING,
  });
}

function makeRawCandidate(idx: number, overrides: Partial<ServerRawCandidateRecord> = {}): ServerRawCandidateRecord {
  const pickupLat = overrides.pickupLat ?? 31.9592;
  const pickupLng = overrides.pickupLng ?? 35.8812;
  const dropoffLat = overrides.dropoffLat ?? 31.9841;
  const dropoffLng = overrides.dropoffLng ?? 35.8979;
  return {
    candidateId: `cand-${idx}`,
    passengerId: `44444444-4444-4444-8444-00000000000${idx}`,
    pickupLat,
    pickupLng,
    pickupH3: computeCorideH3Cell(pickupLat, pickupLng),
    dropoffLat,
    dropoffLng,
    dropoffH3: computeCorideH3Cell(dropoffLat, dropoffLng),
    requestedSeats: 1,
    departureWindowStart: '2026-12-03T08:05:00.000Z',
    departureWindowEnd: '2026-12-03T08:25:00.000Z',
    headingDegrees: 30,
    phone: '+962790000000',
    email: 'private@example.com',
    fullName: 'Secret Rider',
    serialId: 'SER-999',
    ...overrides,
  };
}

async function runTests(): Promise<void> {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Running Co-Ride Sync Batch 1.5 & Phase 3 Deterministic Suite...');

  await check('1. B1.5 H3 corridor covers intermediate waypoints and rejects off-corridor points', () => {
    const cells = buildCorridorH3Cells(AMMAN_CORRIDOR);
    assert.ok(cells.length >= 20);
    const midPickup = computeCorideH3Cell(31.9592, 35.8812);
    const midDropoff = computeCorideH3Cell(31.9841, 35.8979);
    const irbidFar = computeCorideH3Cell(32.5568, 35.8469);
    assert.equal(isCandidateWithinCorridorH3(cells, midPickup, midDropoff), true);
    assert.equal(isCandidateWithinCorridorH3(cells, midPickup, irbidFar), false);
  });

  await check('2. B1.5 Store enforces payload mismatch, duplicate active booking, state sync, and safe seat release', async () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanCorridorTrip(store, 3);
    assert.ok(trip.route.corridorH3Cells.length >= 20);

    const validConsent = { explicitlyConsented: true, passengerId: RIDER_A, tripId: trip.id, agreementVersion: 'v1.5', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 3.5 };
    const first = await store.reserveSeatAtomic({
      callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A,
      seatsRequested: 1, consentSnapshot: validConsent, idempotencyKey: 'idem-b15-0001',
    });
    assert.equal(first.ok, true);
    assert.equal(store.getCaptainState(CAPTAIN_ID)?.vehicleState, 'RESERVED');

    // Same key + mutated seatsRequested -> IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatch = await store.reserveSeatAtomic({
      callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A,
      seatsRequested: 2, consentSnapshot: validConsent, idempotencyKey: 'idem-b15-0001',
    });
    assert.deepEqual(mismatch, { ok: false, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

    // Same rider + new key while active -> DUPLICATE_ACTIVE_RESERVATION
    const dupActive = await store.reserveSeatAtomic({
      callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A,
      seatsRequested: 1, consentSnapshot: validConsent, idempotencyKey: 'idem-b15-0002',
    });
    assert.deepEqual(dupActive, { ok: false, code: 'DUPLICATE_ACTIVE_RESERVATION' });

    // Cannot reset captain to AVAILABLE while active reservation exists
    assert.throws(() => store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'AVAILABLE' }));

    // Safe seat release restores capacity and replays idempotently
    if (!first.ok) throw new Error('expected ok');
    const rel1 = await store.releaseSeatAtomic({
      callerId: RIDER_A, reservationId: first.reservationId,
      targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-0001',
    });
    assert.equal(rel1.ok, true);
    if (rel1.ok) {
      assert.equal(rel1.remainingSeats, 3);
      assert.equal(rel1.idempotentReplay, false);
    }
    const rel2 = await store.releaseSeatAtomic({
      callerId: RIDER_A, reservationId: first.reservationId,
      targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-0001',
    });
    assert.equal(rel2.ok && rel2.idempotentReplay, true);
    assert.equal(store.getTrip(trip.id)?.availablePassengerSeats, 3);
    assert.ok(store.getAuditEvents().some((e) => e.outcome === 'REJECTED_IDEMPOTENCY_PAYLOAD_MISMATCH'));

    // Captain on OFFLINE_PRIVATE_TRIP cannot open a new master trip
    store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'OFFLINE_PRIVATE_TRIP' });
    assert.throws(() => createAmmanCorridorTrip(store, 2));
  });

  await check('3. B1.5 Gate validators & SQL hardening/verifier static audit', () => {
    assert.equal(isAllowedCorideRole('RIDER'), true);
    assert.equal(isAllowedCorideRole('CAPTAIN'), true);
    assert.equal(isAllowedCorideRole('DRIVER'), true);
    assert.equal(isAllowedCorideRole('GUEST'), false);
    assert.equal(isValidCorideIdempotencyKey('valid-key_1234'), true);
    assert.equal(isValidCorideIdempotencyKey('bad'), false);
    assert.equal(isValidCorideIdempotencyKey('bad key with spaces'), false);
    assert.equal(isValidRequestedSeatCount(1), true);
    assert.equal(isValidRequestedSeatCount(9), false);
    assert.equal(isValidCorideConsentSnapshot({ explicitlyConsented: true, agreementVersion: 'v1.5', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 3.5 }), true);
    assert.equal(isValidCorideConsentSnapshot({ explicitlyConsented: true }), false);
    assert.equal(isValidCorideConsentSnapshot({}), false);
    assert.equal(isValidCorideConsentSnapshot({ discountPercent: 15, explicitlyConsented: true, agreementVersion: 'v1.5', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 3.5 }), false);
    assert.equal(isValidCorideConsentSnapshot({ huge: 'x'.repeat(5000) }), false);

    const b15Sql = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/20261203060000_coride_sync_hardening_b15.sql'), 'utf8');
    for (const token of [
      'corridor_h3_cells', 'idx_coride_trips_corridor_h3_active', 'using gin (corridor_h3_cells)', 'next_transition_at',
      'trg_coride_audit_no_truncate', 'idx_coride_res_active_trip_passenger',
      'IDEMPOTENCY_PAYLOAD_MISMATCH', 'DUPLICATE_ACTIVE_RESERVATION',
      'coride_release_seat_atomic', 'coride_claim_due_scheduled_pool', 'for update skip locked',
    ]) {
      assert.ok(b15Sql.includes(token), `Missing B1.5 SQL token: ${token}`);
    }
    const verifySql = fs.readFileSync(path.resolve(process.cwd(), 'docs/coride-sync/verify_coride_sync_migration.sql'), 'utf8');
    assert.ok(verifySql.includes('begin;') && verifySql.includes('rollback;'));
    assert.equal(fs.existsSync(path.resolve(process.cwd(), 'supabase/migrations/verify_coride_sync_migration.sql')), false);
  });

  await check('4. Phase 3 Server pre-filter strips ALL PII, enforces H3/blocks/500m, and caps at 3..5', () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanCorridorTrip(store, 2);
    store.addUserBlock(CAPTAIN_ID, '44444444-4444-4444-8444-000000000001');

    const rawCandidates: ServerRawCandidateRecord[] = [
      makeRawCandidate(1), // blocked
      makeRawCandidate(2, { requestedSeats: 4 }), // exceeds capacity
      makeRawCandidate(3, { pickupLat: 32.5568, pickupLng: 35.8469 }), // off-corridor
      ...Array.from({ length: 8 }, (_, i) => makeRawCandidate(i + 4)),
    ];

    const selected = selectServerCandidatesWithoutPII({
      trip,
      captainState: store.getCaptainState(CAPTAIN_ID),
      rawCandidates,
      isBlockedPair: (a, b) => store.isBlockedPair(a, b),
      traditionalCircleOrigin: { lat: 31.959, lng: 35.881 },
      maxCount: 10, // must clamp to 5
      nowMs: Date.parse('2026-12-03T08:10:00.000Z'),
    });

    assert.equal(selected.length, 5);
    for (const c of selected) {
      assert.equal('phone' in c, false);
      assert.equal('email' in c, false);
      assert.equal('fullName' in c, false);
      assert.equal('serialId' in c, false);
      assert.equal('passengerId' in c, false);
    }

    // Captain on private trip receives 0 candidates
    store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'OFFLINE_PRIVATE_TRIP' });
    assert.equal(selectServerCandidatesWithoutPII({
      trip, captainState: store.getCaptainState(CAPTAIN_ID),
      rawCandidates, isBlockedPair: () => false,
      nowMs: Date.parse('2026-12-03T08:10:00.000Z'),
    }).length, 0);
  });

  await check('5. Phase 3 Captain local geometric matcher + active-session recovery', () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanCorridorTrip(store, 3);
    const [cand] = selectServerCandidatesWithoutPII({
      trip, captainState: store.getCaptainState(CAPTAIN_ID),
      rawCandidates: [makeRawCandidate(1)], isBlockedPair: () => false,
      nowMs: Date.parse('2026-12-03T08:10:00.000Z'),
    });

    const okEval = evaluateCandidateLocallyForCaptain({ trip, candidate: cand, captainCurrentProgress: 0.1 });
    assert.equal(okEval.eligible, true);
    assert.equal(okEval.stopOrderValid, true);
    assert.equal(okEval.noBacktracking, true);
    assert.ok(okEval.score > 500);

    // Reversed pickup/dropoff -> INVALID_STOP_ORDER
    const reversed = evaluateCandidateLocallyForCaptain({
      trip,
      candidate: { ...cand, pickupLat: cand.dropoffLat, pickupLng: cand.dropoffLng, dropoffLat: cand.pickupLat, dropoffLng: cand.pickupLng },
    });
    assert.equal(reversed.eligible, false);
    assert.ok(reversed.reasons.includes('INVALID_STOP_ORDER'));

    // Captain already passed pickup -> BACKTRACKING_DETECTED
    const backtrack = evaluateCandidateLocallyForCaptain({ trip, candidate: cand, captainCurrentProgress: 0.8 });
    assert.equal(backtrack.eligible, false);
    assert.ok(backtrack.reasons.includes('BACKTRACKING_DETECTED'));

    // Heading mismatch > 35 deg -> HEADING_MISMATCH
    const wrongHeading = evaluateCandidateLocallyForCaptain({ trip, candidate: { ...cand, headingDegrees: 165 } });
    assert.equal(wrongHeading.eligible, false);
    assert.ok(wrongHeading.reasons.includes('HEADING_MISMATCH'));

    // Active-session snapshot recovery
    const mem = new Map<string, string>();
    const storage: SessionStorageAdapter = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => { mem.set(k, v); },
      removeItem: (k) => { mem.delete(k); },
    };
    saveCaptainSessionSnapshot(storage, {
      tripId: trip.id, captainId: CAPTAIN_ID, captainCurrentProgress: 0.25,
      lastCandidateIds: [cand.candidateId], savedAt: '2026-12-03T08:10:00.000Z',
    });
    const restored = restoreCaptainSessionSnapshot(storage, CAPTAIN_ID, {
      nowMs: Date.parse('2026-12-03T08:15:00.000Z'),
    });
    assert.equal(restored?.tripId, trip.id);
    assert.equal(restored?.captainCurrentProgress, 0.25);
  });

  await check('6. Phase 3 Safe OSRM failure handling NEVER auto-accepts', () => {
    const tOut = verifyRouteViaOsrmSafely({ reachable: true, timedOut: true, routeDistanceMeters: 5000, routeDurationSeconds: 600 });
    assert.deepEqual({ v: tOut.verified, a: tOut.autoAcceptAllowed, o: tOut.outcome }, { v: false, a: false, o: 'REJECTED_TIMEOUT' });
    assert.equal(tOut.auditEvent.actionType, 'OSRM_ROUTE_VERIFICATION');
    const down = verifyRouteViaOsrmSafely({ reachable: false, timedOut: false });
    assert.deepEqual({ v: down.verified, a: down.autoAcceptAllowed, o: down.outcome }, { v: false, a: false, o: 'REJECTED_UNAVAILABLE' });
    const bad = verifyRouteViaOsrmSafely({ reachable: true, timedOut: false, routeDistanceMeters: 0, routeDurationSeconds: -5 });
    assert.deepEqual({ v: bad.verified, a: bad.autoAcceptAllowed, o: bad.outcome }, { v: false, a: false, o: 'REJECTED_INVALID_ROUTE' });
    const ok = verifyRouteViaOsrmSafely({ reachable: true, timedOut: false, routeDistanceMeters: 4200, routeDurationSeconds: 510 });
    assert.deepEqual({ v: ok.verified, a: ok.autoAcceptAllowed, o: ok.outcome }, { v: true, a: false, o: 'VERIFIED' });
  });

  await check('7. Phase 3 Manual Short-Trip Join enforces strict 150m rule and all 4 constitutional conditions', () => {
    const validH3 = computeCorideH3Cell(31.9592, 35.8812);
    const validReq = {
      tripId: 'trip-001',
      passengerRequestId: 'req-short-001',
      passengerId: RIDER_B,
      passengerLat: 31.9592,
      passengerLng: 35.8812,
      passengerH3: validH3,
      distanceToMasterCorridorMeters: 120,
      directionAlignedWithoutReverse: true,
      isMasterTripActive: true,
      hasMasterRouteReference: true,
      passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true,
      activatedAt: '2026-12-03T08:15:00.000Z',
      idempotencyKey: 'idem-short-150m-ok',
    };
    assert.deepEqual(evaluateManualShortTripJoin(validReq), { allowed: true, failedConditions: [], platformImposedDiscountPercent: 0 });

    const tooFar = evaluateManualShortTripJoin({ ...validReq, distanceToMasterCorridorMeters: 151 });
    assert.equal(tooFar.allowed, false);
    assert.ok(tooFar.failedConditions.includes('OUTSIDE_150M_CORRIDOR'));

    const missingAll = evaluateManualShortTripJoin({
      ...validReq,
      isMasterTripActive: false,
      hasMasterRouteReference: false,
      directionAlignedWithoutReverse: false,
      passengerConsentRecorded: false,
      captainAcknowledgmentRecorded: false,
      idempotencyKey: 'x',
    });
    assert.equal(missingAll.allowed, false);
    assert.equal(missingAll.failedConditions.length, 5);
  });

  console.log(`\n✅ Co-Ride Sync Batch 1.5 & Phase 3 Suite passed (${passed}/${passed}).`);
}

runTests().catch((err) => {
  console.error('❌ Co-Ride Sync Batch 1.5 & Phase 3 Suite failed:', err);
  process.exit(1);
});

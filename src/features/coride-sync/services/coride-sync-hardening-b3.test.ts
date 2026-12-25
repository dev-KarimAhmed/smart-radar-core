import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyOptionalShareDiscount,
  areConsentSnapshotsEquivalent,
  calculateBaseTripFare,
  computeCorideH3Cell,
  computeSegmentBearingDegrees,
  evaluateCandidateLocallyForCaptain,
  evaluatePassengerDropoffContinuity,
  freezeCaptainPricingSnapshot,
  fromMinorCurrencyUnits,
  readBoundedJsonBody,
  resolveTripStartSequence,
  restoreCaptainSessionSnapshot,
  saveCaptainSessionSnapshot,
  selectServerCandidatesWithoutPII,
  toMinorCurrencyUnits,
  validateRestorableSession,
  type ActiveRidePassengerLeg,
  type LatLngPoint,
  type ServerRawCandidateRecord,
  type SessionStorageAdapter,
  type SovereignPricingRule,
} from '../contract';
import { SemiVirtualCorideStore } from '../server-contract';

const ROOT = process.cwd();
const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_A = '22222222-2222-4222-8222-222222222222';

const RULE: SovereignPricingRule = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.333,
  perMinuteRate: 0.05,
  minimumFare: 1.0,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 15,
  frozenAt: '2026-12-03T10:00:00.000Z',
  agreementVersion: 'v3-b3',
};

async function runBatch3Tests(): Promise<void> {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Running Co-Ride Sync Batch 3 Immediate Hardening Suite...');

  await check('1. SQL Migration #3 & Verifier enforce release idempotency, canonical lock order, AVAILABLE sync, jsonb consent & service_role', () => {
    const b3Sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261203070000_coride_sync_hardening_b3.sql'), 'utf8');
    for (const token of [
      'release_idempotency_key text unique',
      'coride_trips_capacity_sanity_cap',
      'v_existing.passenger_consent_snapshot is distinct from p_consent_snapshot',
      'select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;',
      'select * into v_trip from public.coride_trips where id = v_trip_id for update;',
      'select * into v_res from public.coride_reservations where id = p_reservation_id for update;',
      "set vehicle_state = 'AVAILABLE'",
      "'idempotent_replay', true",
      'IDEMPOTENCY_KEY_CONFLICT',
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
      "if v_jwt_role <> 'service_role' then\n    raise exception 'UNAUTHORIZED_CALLER';",
    ]) {
      assert.ok(b3Sql.includes(token), `Missing Batch 3 SQL token: ${token}`);
    }
    const verifySql = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_migration.sql'), 'utf8');
    assert.ok(verifySql.includes('explicitlyConsented'));
    assert.ok(verifySql.includes('Release idempotent replay failed'));
  });

  await check('2. Canonical consent equality, PEND-CORIDE-01 seat cap, and streaming chunked JSON body abort', async () => {
    assert.equal(
      areConsentSnapshotsEquivalent(
        { explicitlyConsented: true, meta: { version: 'v1', fare: 3.5 } },
        { meta: { fare: 3.5, version: 'v1' }, explicitlyConsented: true },
      ),
      true,
    );
    assert.equal(
      areConsentSnapshotsEquivalent(
        { explicitlyConsented: true, meta: { version: 'v1' } },
        { explicitlyConsented: true, meta: { version: 'v2' } },
      ),
      false,
    );

    const store = new SemiVirtualCorideStore();
    assert.throws(() =>
      store.createMasterTrip({
        captainId: CAPTAIN_ID, originLat: 31.95, originLng: 35.89, destinationLat: 31.99, destinationLng: 35.89,
        polyline: 'p', routeSource: 'osrm', routeVersion: '1', distanceMeters: 4500, durationSeconds: 500,
        headingDegrees: 0, passengerSeatCapacity: 9, pricingSnapshot: RULE,
      }),
    );

    const trip = store.createMasterTrip({
      captainId: CAPTAIN_ID, originLat: 31.95, originLng: 35.89, destinationLat: 31.99, destinationLng: 35.89,
      polyline: 'p', routeSource: 'osrm', routeVersion: '1', distanceMeters: 4500, durationSeconds: 500,
      headingDegrees: 0, passengerSeatCapacity: 4, pricingSnapshot: RULE,
    });

    const r1 = await store.reserveSeatAtomic({
      callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1,
      consentSnapshot: { explicitlyConsented: true, passengerId: RIDER_A, tripId: trip.id, agreementVersion: 'v3', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 2.8, nested: { a: 1, b: 2 } },
      idempotencyKey: 'idem-canon-0001',
    });
    assert.equal(r1.ok, true);
    // Same key + reordered keys -> idempotentReplay: true (zero false mismatch)
    const r2 = await store.reserveSeatAtomic({
      callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1,
      consentSnapshot: { nested: { b: 2, a: 1 }, baseFareBeforeDiscount: 2.8, consentRecordedAt: '2026-12-03T10:05:00.000Z', agreementVersion: 'v3', tripId: trip.id, passengerId: RIDER_A, explicitlyConsented: true },
      idempotencyKey: 'idem-canon-0001',
    });
    assert.equal(r2.ok && r2.idempotentReplay, true);

    // Mutated consent value -> IDEMPOTENCY_PAYLOAD_MISMATCH
    const rMut = await store.reserveSeatAtomic({
      callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1,
      consentSnapshot: { explicitlyConsented: true, passengerId: RIDER_A, tripId: trip.id, agreementVersion: 'v9', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 2.8, nested: { a: 1, b: 2 } },
      idempotencyKey: 'idem-canon-0001',
    });
    assert.deepEqual(rMut, { ok: false, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

    // Releasing last active reservation returns captain to AVAILABLE (when trip not ACTIVE/private)
    if (!r1.ok) throw new Error('expected ok');
    const rel1 = await store.releaseSeatAtomic({ callerId: RIDER_A, reservationId: r1.reservationId, targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-b3-01' });
    const rel2 = await store.releaseSeatAtomic({ callerId: RIDER_A, reservationId: r1.reservationId, targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-b3-01' });
    assert.equal(rel1.ok && !rel1.idempotentReplay, true);
    assert.equal(rel2.ok && rel2.idempotentReplay, true);
    assert.equal(store.getCaptainState(CAPTAIN_ID)?.vehicleState, 'AVAILABLE');

    // Streaming chunked body without Content-Length aborts immediately on byte overflow
    let pulledChunks = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledChunks += 1;
        if (pulledChunks > 20) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(1024).fill(97));
      },
    });
    const chunkedReq = new Request('http://localhost/chunked', {
      method: 'POST',
      body: oversizedStream,
      // @ts-expect-error Node fetch requires duplex for ReadableStream requests
      duplex: 'half',
    });
    const bounded = await readBoundedJsonBody(chunkedReq, 2048);
    assert.deepEqual(bounded, { ok: false, statusCode: 413, reason: 'PAYLOAD_TOO_LARGE' });
    assert.ok(pulledChunks < 10, `Stream was not aborted early (pulled ${pulledChunks} chunks)`);
  });

  await check('3. Deterministic candidate ranking, expired window rejection, and curved-corridor local segment bearing', () => {
    // L-shaped corridor: Segment 0->1 heads North (~0 deg), Segment 1->2 heads East (~90 deg); overall global heading = 45 deg
    const lCorridor: LatLngPoint[] = [
      { lat: 31.940, lng: 35.880 },
      { lat: 31.960, lng: 35.880 },
      { lat: 31.960, lng: 35.910 },
    ];
    assert.ok(Math.abs(computeSegmentBearingDegrees(lCorridor[0], lCorridor[1]) - 0) < 1);
    assert.ok(Math.abs(computeSegmentBearingDegrees(lCorridor[1], lCorridor[2]) - 90) < 1);

    const store = new SemiVirtualCorideStore();
    const trip = store.createMasterTrip({
      captainId: CAPTAIN_ID,
      originLat: lCorridor[0].lat, originLng: lCorridor[0].lng,
      destinationLat: lCorridor[2].lat, destinationLng: lCorridor[2].lng,
      corridorPoints: lCorridor, polyline: 'l_poly', routeSource: 'osrm', routeVersion: '1',
      distanceMeters: 5000, durationSeconds: 600, headingDegrees: 45, passengerSeatCapacity: 4, pricingSnapshot: RULE,
    });

    const nowMs = Date.parse('2026-12-03T10:10:00.000Z');
    const nearPickup = { lat: 31.942, lng: 35.880 };
    const farPickup = { lat: 31.960, lng: 35.890 };
    const endDrop = { lat: 31.960, lng: 35.908 };

    const raw: ServerRawCandidateRecord[] = [
      {
        candidateId: 'expired-1', passengerId: 'p-exp', pickupLat: nearPickup.lat, pickupLng: nearPickup.lng,
        pickupH3: computeCorideH3Cell(nearPickup.lat, nearPickup.lng), dropoffLat: endDrop.lat, dropoffLng: endDrop.lng,
        dropoffH3: computeCorideH3Cell(endDrop.lat, endDrop.lng), requestedSeats: 1,
        departureWindowStart: '2026-12-03T09:00:00.000Z', departureWindowEnd: '2026-12-03T09:55:00.000Z', headingDegrees: 0,
      },
      {
        candidateId: 'far-east', passengerId: 'p-far', pickupLat: farPickup.lat, pickupLng: farPickup.lng,
        pickupH3: computeCorideH3Cell(farPickup.lat, farPickup.lng), dropoffLat: endDrop.lat, dropoffLng: endDrop.lng,
        dropoffH3: computeCorideH3Cell(endDrop.lat, endDrop.lng), requestedSeats: 1,
        departureWindowStart: '2026-12-03T10:05:00.000Z', departureWindowEnd: '2026-12-03T10:30:00.000Z', headingDegrees: 90,
      },
      {
        candidateId: 'near-north', passengerId: 'p-near', pickupLat: nearPickup.lat, pickupLng: nearPickup.lng,
        pickupH3: computeCorideH3Cell(nearPickup.lat, nearPickup.lng), dropoffLat: endDrop.lat, dropoffLng: endDrop.lng,
        dropoffH3: computeCorideH3Cell(endDrop.lat, endDrop.lng), requestedSeats: 1,
        departureWindowStart: '2026-12-03T10:05:00.000Z', departureWindowEnd: '2026-12-03T10:30:00.000Z', headingDegrees: 0,
      },
    ];

    const selected = selectServerCandidatesWithoutPII({
      trip, captainState: store.getCaptainState(CAPTAIN_ID), rawCandidates: raw, isBlockedPair: () => false, nowMs,
    });
    assert.deepEqual(selected.map((c) => c.candidateId), ['near-north', 'far-east']);

    // East-bound candidate on East segment (90 deg) passes local segment bearing despite global heading 45 deg
    const eastCand = selected.find((c) => c.candidateId === 'far-east')!;
    assert.equal(evaluateCandidateLocallyForCaptain({ trip, candidate: eastCand }).eligible, true);
    // North-heading candidate placed on East segment is rejected by local segment bearing
    const wrongOnEast = evaluateCandidateLocallyForCaptain({ trip, candidate: { ...eastCand, headingDegrees: 0 } });
    assert.equal(wrongOnEast.eligible, false);
    assert.ok(wrongOnEast.reasons.includes('HEADING_MISMATCH'));
  });

  await check('4. Session restore TTL/bounds guard, >3 passenger boarding, requestId dropoff keying, and integer minor-unit currency math', () => {
    const nowMs = Date.parse('2026-12-03T10:20:00.000Z');
    assert.equal(validateRestorableSession({ savedAtIso: '2026-12-03T10:10:00.000Z', captainCurrentProgress: 0.4, lastCandidateIds: ['c1'] }, nowMs).valid, true);
    assert.equal(validateRestorableSession({ savedAtIso: '2026-12-03T09:50:00.000Z', captainCurrentProgress: 0.4, lastCandidateIds: ['c1'] }, nowMs).reason, 'SESSION_EXPIRED_OR_INVALID_TIMESTAMP');
    assert.equal(validateRestorableSession({ savedAtIso: '2026-12-03T10:25:00.000Z', captainCurrentProgress: 0.4, lastCandidateIds: ['c1'] }, nowMs).reason, 'SESSION_EXPIRED_OR_INVALID_TIMESTAMP');
    assert.equal(validateRestorableSession({ savedAtIso: '2026-12-03T10:15:00.000Z', captainCurrentProgress: 1.5, lastCandidateIds: ['c1'] }, nowMs).reason, 'INVALID_ROUTE_PROGRESS');
    assert.equal(validateRestorableSession({ savedAtIso: '2026-12-03T10:15:00.000Z', captainCurrentProgress: 0.4, lastCandidateIds: [123] }, nowMs).reason, 'INVALID_CANDIDATE_IDS');

    const mem = new Map<string, string>();
    const storage: SessionStorageAdapter = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); }, removeItem: (k) => { mem.delete(k); } };
    saveCaptainSessionSnapshot(storage, { tripId: 't1', captainId: CAPTAIN_ID, captainCurrentProgress: 0.3, lastCandidateIds: ['c1'], savedAt: '2026-12-03T09:00:00.000Z' });
    assert.equal(restoreCaptainSessionSnapshot(storage, CAPTAIN_ID, { nowMs }), null);

    // Multi-passenger > 3 boarding sequence
    assert.deepEqual(resolveTripStartSequence(4).popupTargets, ['PASSENGER_4']);
    assert.deepEqual(resolveTripStartSequence(5).popupTargets, ['PASSENGER_5']);
    assert.throws(() => resolveTripStartSequence(0));

    // Dropoff keyed by unique requestId isolates two legs belonging to the same passengerId
    const frozen = freezeCaptainPricingSnapshot({ tripId: 't1', rule: RULE });
    const legs: ActiveRidePassengerLeg[] = [
      { requestId: 'req-a', passengerId: 'same-rider', distanceMeters: 3000, durationSeconds: 600, boarded: true, droppedOff: false },
      { requestId: 'req-b', passengerId: 'same-rider', distanceMeters: 6000, durationSeconds: 900, boarded: true, droppedOff: false },
    ];
    const dropA = evaluatePassengerDropoffContinuity({ legs, droppingRequestId: 'req-a', frozenAgreement: frozen });
    assert.equal(dropA.droppedRequestId, 'req-a');
    assert.equal(dropA.remainingActivePassengersCount, 1);
    assert.equal(dropA.masterTripRemainsActive, true);

    // Integer minor-unit JOD fils (3 decimals) exact math with zero platform discount
    assert.equal(toMinorCurrencyUnits(1.005), 1005);
    assert.equal(fromMinorCurrencyUnits(1005), 1.005);
    // 3km * 0.333 = 0.999 JOD + 10min * 0.05 = 0.500 JOD => 1.499 JOD exact (not rounded to 1.50)
    const exactBase = calculateBaseTripFare({ distanceMeters: 3000, durationSeconds: 600, rule: RULE });
    assert.equal(exactBase, 1.499);
    // Optional 15% captain discount: 1499 * 8500 / 10000 = 1274.15 -> 1274 fils = 1.274 JOD
    assert.equal(applyOptionalShareDiscount({ baseFare: exactBase, optionalDiscountPercent: 15, activeDistinctRequestsCount: 2 }), 1.274);
    assert.equal(applyOptionalShareDiscount({ baseFare: exactBase, optionalDiscountPercent: null, activeDistinctRequestsCount: 2 }), 1.499);
  });

  console.log(`\n✅ Co-Ride Sync Batch 3 Immediate Hardening Suite passed (${passed}/${passed}).`);
}

runBatch3Tests().catch((err) => {
  console.error('❌ Co-Ride Sync Batch 3 Immediate Hardening Suite failed:', err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyOptionalShareDiscount, buildCorridorH3Cells, calculateBaseTripFare, computeCorideH3Cell,
  evaluateCandidateLocallyForCaptain, evaluateManualShortTripJoin, evaluateOfflinePrivateTripRecovery,
  evaluatePassengerBoardingStart, evaluatePassengerDropoffContinuity, evaluateScheduledPoolTransition,
  evaluateTripEndTimerPopup, evaluateVehicleStateTransition, freezeCaptainPricingSnapshot,
  isCandidateWithinCorridorH3, preserveStateOnDisconnectOrTimeout, readBoundedJsonBody,
  recordPassengerConsent, resolveTripStartSequence, selectServerCandidatesWithoutPII,
  shouldStopAcceptingNewRequests, validateScheduledPoolEntryWindow, validateStrictReservationPayload,
  verifyRouteViaOsrmSafely, type ActiveRidePassengerLeg, type LatLngPoint,
  type ServerRawCandidateRecord, type SovereignPricingRule,
} from '../contract';
import { SemiVirtualCorideStore, runCoridePhase5Benchmark } from '../server-contract';

const ROOT = process.cwd();

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listFilesRecursive(full));
    else results.push(full);
  }
  return results;
}

async function runAcceptanceSuite(): Promise<void> {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Running Co-Ride Sync Phase 5 Acceptance, Security, Non-Regression & Benchmark Suite...');

  await check('1. Non-regression & isolation: Fail-Closed defaults, zero legacy router, zero LLM, zero external sector coupling', () => {
    const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    assert.ok(envExample.includes('CORIDE_SYNC_ENABLED="false"'));
    assert.ok(envExample.includes('NEXT_PUBLIC_CORIDE_SYNC_ENABLED="false"'));
    assert.equal(fs.existsSync(path.join(ROOT, 'src/server/coride-sync-router.ts')), false);

    // Zero imports of coride-sync in untouched core sectors
    for (const protectedDir of [
      'src/features/whatsapp-groups',
      'src/features/rider',
      'src/features/captain',
      'src/features/wallet',
    ]) {
      for (const file of listFilesRecursive(path.join(ROOT, protectedDir))) {
        const content = fs.readFileSync(file, 'utf8');
        assert.equal(content.includes('coride-sync'), false, `Unexpected coride-sync import in ${file}`);
      }
    }

    // Zero LLM SDKs or forbidden external tables inside coride-sync implementation & SQL
    const corideProdFiles = [
      ...listFilesRecursive(path.join(ROOT, 'src/features/coride-sync')).filter((f) => !f.endsWith('.test.ts')),
      ...listFilesRecursive(path.join(ROOT, 'src/app/api/coride-sync')).filter((f) => !f.endsWith('.test.ts')),
      path.join(ROOT, 'supabase/migrations/20261203050000_coride_sync_init.sql'),
      path.join(ROOT, 'supabase/migrations/20261203060000_coride_sync_hardening_b15.sql'),
      path.join(ROOT, 'supabase/migrations/20261203070000_coride_sync_hardening_b3.sql'),
    ];
    for (const file of corideProdFiles) {
      const text = fs.readFileSync(file, 'utf8');
      for (const forbidden of ['@google/genai', 'openai', 'anthropic', 'market_pulse', 'wallet_accounts', 'whatsapp_group']) {
        assert.equal(text.includes(forbidden), false, `Forbidden token "${forbidden}" found in ${file}`);
      }
    }
  });

  await check('2. Security, RBAC, sandbox-unbound APIs, and append-only audit immutability (UPDATE/DELETE/TRUNCATE blocked)', () => {
    for (const routeRel of [
      'src/app/api/coride-sync/health/route.ts',
      'src/app/api/coride-sync/reservations/route.ts',
      'src/app/api/coride-sync/reservations/release/route.ts',
      'src/app/api/coride-sync/match/candidates/route.ts',
      'src/app/api/coride-sync/manual-join/route.ts',
      'src/app/api/coride-sync/scheduled-pool/route.ts',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, routeRel), 'utf8');
      assert.ok(src.includes('isCorideSyncEnabledFromEnv'), `${routeRel} missing Fail-Closed flag check`);
      assert.ok(src.includes('consumeRateLimit'), `${routeRel} missing rate limit`);
      assert.ok(src.includes('getVerifiedUserResult'), `${routeRel} missing JWT check`);
    }
    const resRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/coride-sync/reservations/route.ts'), 'utf8');
    const matchRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/coride-sync/match/candidates/route.ts'), 'utf8');
    const handlersSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/services/coride-api-handlers.ts'), 'utf8');
    assert.ok(resRoute.includes('SANDBOX_MODE_LIVE_DB_UNBOUND'));
    assert.ok(matchRoute.includes('SANDBOX_MODE_LIVE_DB_UNBOUND'));
    assert.ok(handlersSrc.includes('SANDBOX_MODE_LIVE_DB_UNBOUND'));

    const initSql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261203050000_coride_sync_init.sql'), 'utf8');
    const b15Sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261203060000_coride_sync_hardening_b15.sql'), 'utf8');
    assert.ok(initSql.includes('trg_coride_audit_immutable'));
    assert.ok(b15Sql.includes('trg_coride_audit_no_truncate'));
    assert.ok(b15Sql.includes('revoke all on table public.coride_audit_events from public, anon, authenticated'));
    assert.ok(b15Sql.includes('for update skip locked'));
  });

  await check('3. Integrated End-to-End 3-Passenger Co-Ride Sync Journey (Phases 1 -> 4)', async () => {
    const store = new SemiVirtualCorideStore();
    const captainId = '11111111-1111-4111-8111-111111111111';
    const riders = [
      '22222222-2222-4222-8222-000000000001',
      '22222222-2222-4222-8222-000000000002',
      '22222222-2222-4222-8222-000000000003',
      '22222222-2222-4222-8222-000000000004', // 4th rider -> must fail oversell
    ];
    const corridor: LatLngPoint[] = [
      { lat: 31.947, lng: 35.893 },
      { lat: 31.959, lng: 35.881 },
      { lat: 31.984, lng: 35.898 },
      { lat: 32.015, lng: 35.872 },
    ];
    const pricingRule: SovereignPricingRule = {
      captainId,
      perKmRate: 0.4,
      perMinuteRate: 0.05,
      minimumFare: 1.5,
      shortTripMaxMeters: 1500,
      optionalShareDiscountPercent: 20,
      frozenAt: '2026-12-03T10:00:00.000Z',
      agreementVersion: 'e2e-v1',
    };

    const trip = store.createMasterTrip({
      captainId,
      originLat: corridor[0].lat,
      originLng: corridor[0].lng,
      destinationLat: corridor[3].lat,
      destinationLng: corridor[3].lng,
      corridorPoints: corridor,
      polyline: 'e2e_amman_polyline',
      routeSource: 'osrm-sandbox',
      routeVersion: '1',
      distanceMeters: 9200,
      durationSeconds: 960,
      headingDegrees: 345,
      passengerSeatCapacity: 3,
      pricingSnapshot: pricingRule,
    });
    const frozen = freezeCaptainPricingSnapshot({ tripId: trip.id, rule: pricingRule });

    // Server pre-filter strips PII and caps batch at 3..5
    const blockedId = '99999999-9999-4999-8999-999999999999';
    store.addUserBlock(captainId, blockedId);
    const pH3 = computeCorideH3Cell(31.9592, 35.8812);
    const dH3 = computeCorideH3Cell(31.9841, 35.8979);
    const raw: ServerRawCandidateRecord[] = [
      {
        candidateId: 'blocked-c', passengerId: blockedId, pickupLat: 31.9592, pickupLng: 35.8812, pickupH3: pH3,
        dropoffLat: 31.9841, dropoffLng: 35.8979, dropoffH3: dH3, requestedSeats: 1,
        departureWindowStart: '2026-12-03T10:05:00.000Z', departureWindowEnd: '2026-12-03T10:25:00.000Z',
        headingDegrees: 350, phone: '+962790000099', fullName: 'Blocked',
      },
      ...riders.slice(0, 3).map((pid, idx) => ({
        candidateId: `cand-${idx + 1}`, passengerId: pid, pickupLat: 31.9592, pickupLng: 35.8812, pickupH3: pH3,
        dropoffLat: 31.9841, dropoffLng: 35.8979, dropoffH3: dH3, requestedSeats: 1,
        departureWindowStart: '2026-12-03T10:05:00.000Z', departureWindowEnd: '2026-12-03T10:25:00.000Z',
        headingDegrees: 30, phone: '+962790000011', email: 'hidden@test.local', fullName: `Rider ${idx + 1}`,
      })),
    ];

    const filtered = selectServerCandidatesWithoutPII({
      trip, captainState: store.getCaptainState(captainId), rawCandidates: raw,
      isBlockedPair: (a, b) => store.isBlockedPair(a, b),
      nowMs: Date.parse('2026-12-03T10:10:00.000Z'),
    });
    assert.equal(filtered.length, 3);
    assert.equal(filtered.every((c) => !('phone' in c) && !('email' in c) && !('fullName' in c)), true);

    // Local captain geometric match + OSRM failure guard + 150m manual short-trip join
    assert.equal(evaluateCandidateLocallyForCaptain({ trip, candidate: filtered[0] }).eligible, true);
    assert.equal(verifyRouteViaOsrmSafely({ reachable: false, timedOut: false }).autoAcceptAllowed, false);
    assert.equal(
      evaluateManualShortTripJoin({
        tripId: trip.id, passengerRequestId: 'short-1',
        passengerLat: 31.9592, passengerLng: 35.8812, passengerH3: pH3,
        distanceToMasterCorridorMeters: 145, directionAlignedWithoutReverse: true,
        isMasterTripActive: true, hasMasterRouteReference: true,
        passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
        activatedAt: '2026-12-03T10:12:00.000Z', idempotencyKey: 'e2e-short-150m-01',
      }).allowed,
      true,
    );

    // Explicit rider consent + atomic reservations (3 succeed, 4th rejected as INSUFFICIENT_SEATS)
    const baseFare = calculateBaseTripFare({ distanceMeters: 10000, durationSeconds: 1200, rule: frozen.rule });
    const [r1, r2, r3, r4] = await Promise.all(
      riders.map((rid, idx) => {
        const consent = recordPassengerConsent({
          passengerId: rid, tripId: trip.id, agreementVersion: frozen.rule.agreementVersion,
          consentRecordedAt: '2026-12-03T10:06:00.000Z', explicitlyConsented: true, baseFareBeforeDiscount: baseFare,
        });
        return store.reserveSeatAtomic({
          callerId: rid, tripId: trip.id, passengerId: rid, seatsRequested: 1,
          consentSnapshot: { ...consent }, idempotencyKey: `e2e-res-key-000${idx + 1}`,
        });
      }),
    );
    assert.equal([r1, r2, r3, r4].filter((r) => r.ok).length, 3);
    assert.equal([r1, r2, r3, r4].filter((r) => !r.ok).length, 1);
    assert.equal(shouldStopAcceptingNewRequests({
      availableSeats: store.getTrip(trip.id)?.availablePassengerSeats ?? 0,
      tripClosedOrEnded: false, hasSafeValidSegment: true, captainPausedIntake: false, routeFeasibilitySatisfied: true,
    }).stopAcceptingNewRequests, true);

    // Boarding chime + actual-order popup sequence (P1 -> P2 -> P3), dropoff continuity & 10m non-forced prompt
    assert.deepEqual(resolveTripStartSequence(1).popupTargets, []);
    assert.deepEqual(resolveTripStartSequence(2).popupTargets, ['PASSENGER_1', 'PASSENGER_2']);
    assert.deepEqual(resolveTripStartSequence(3).popupTargets, ['PASSENGER_3']);
    assert.equal(applyOptionalShareDiscount({ baseFare, optionalDiscountPercent: 20, activeDistinctRequestsCount: 3 }), 4.0);

    const legs: ActiveRidePassengerLeg[] = [
      { requestId: 'rq1', passengerId: riders[0], distanceMeters: 10000, durationSeconds: 1200, boarded: true, droppedOff: false },
      { requestId: 'rq2', passengerId: riders[1], distanceMeters: 5000, durationSeconds: 600, boarded: false, droppedOff: false },
      { requestId: 'rq3', passengerId: riders[2], distanceMeters: 8000, durationSeconds: 900, boarded: false, droppedOff: false },
    ];
    const b2 = evaluatePassengerBoardingStart({ legs, startingRequestId: 'rq2', frozenAgreement: frozen });
    assert.equal(b2.actualStep, 2);
    assert.equal(b2.popupRecipients.length, 2);
    const legsAllBoarded = legs.map((l) => ({ ...l, boarded: true }));
    const drop1 = evaluatePassengerDropoffContinuity({ legs: legsAllBoarded, droppingRequestId: 'rq2', frozenAgreement: frozen });
    assert.equal(drop1.masterTripRemainsActive, true);
    assert.equal(drop1.discountContinuesForRemaining, true);
    assert.equal(evaluateTripEndTimerPopup({ tripId: trip.id, requestId: 'rq1', deviceReferenceTimeMs: 0, currentTimeMs: 600_000, hasRecordedEnd: false }).showEndTripPopup, true);

    // Vehicle state machine + OFFLINE_PRIVATE_TRIP recovery + disconnect safety + 6-72h scheduled pool
    assert.equal(evaluateVehicleStateTransition({ currentState: 'OFFLINE_PRIVATE_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainExplicitlyEndedPrivateTrip: false }).allowed, false);
    assert.equal(evaluateOfflinePrivateTripRecovery({ captainId, currentState: 'OFFLINE_PRIVATE_TRIP', trigger: 'RECONNECT', confirmation: 'PENDING_CONFIRMATION', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainConfirmedReadiness: false, recordedAt: '2026-12-03T10:30:00.000Z' }).canReturnAvailable, false);
    assert.equal(preserveStateOnDisconnectOrTimeout('ON_TRIP').autoReturnedToRadar, false);
    assert.equal(validateScheduledPoolEntryWindow(600), true);
    assert.equal(evaluateScheduledPoolTransition({ minutesUntilDeparture: 75, riderConfirmed: false, captainLocked: false }).nextPoolStatus, 'RIDER_CONFIRM_WINDOW');
    assert.equal(evaluateScheduledPoolTransition({ minutesUntilDeparture: 35, riderConfirmed: true, captainLocked: true }).pricingComputedAtActualDeparture, false);
    assert.equal(evaluateScheduledPoolTransition({ minutesUntilDeparture: 15, riderConfirmed: true, captainLocked: true }).pricingComputedAtActualDeparture, true);
  });

  await check('4. Measured Semi-Virtual Sandbox Performance, Payload Bytes & DB Ops Benchmark (50 iterations)', async () => {
    const report = await runCoridePhase5Benchmark({ iterations: 50 });
    assert.equal(report.liveDatabaseContacted, false);
    assert.equal(report.llmInvocations, 0);
    assert.ok(report.latencyMs.h3CorridorBuild.medianMs >= 0);
    assert.ok(report.latencyMs.serverPreFilter50To5.medianMs >= 0);
    assert.ok(report.latencyMs.captainLocalGeometricMatch.medianMs >= 0);
    assert.ok(report.latencyMs.atomicSeatReserveAndRelease.medianMs >= 0);
    assert.ok(report.payloadBytesUtf8.serverPreFilterBatch5NoPiiBytes > 0);
    assert.ok(report.payloadBytesUtf8.serverPreFilterBatch5NoPiiBytes < 2048);
    console.log('\n--- MEASURED PHASE 5 SANDBOX BENCHMARK (JSON) ---');
    console.log(JSON.stringify(report, null, 2));
  });

  await check('5. Hardening Batch 2 (Steps 1-3): browser-safe contract, strict payload guard, gap-free H3 corridor, strict && join, release auth & state guards', async () => {
    // Step 1: Browser-safe contract closure must contain ZERO node:* imports or Buffer usage
    for (const rel of [
      'src/features/coride-sync/contract.ts',
      'src/features/coride-sync/browser-safe-utils.ts',
      'src/features/coride-sync/services/coride-gate.ts',
      'src/features/coride-sync/services/strict-payload-guard.ts',
      'src/features/coride-sync/services/h3-spatial.ts',
      'src/features/coride-sync/services/route-geometry.ts',
      'src/features/coride-sync/services/phase3-matcher.ts',
      'src/features/coride-sync/services/osrm-and-manual-join.ts',
      'src/features/coride-sync/services/phase4-pricing-and-boarding.ts',
      'src/features/coride-sync/services/phase4-state-and-schedule.ts',
      'src/features/coride-sync/services/coride-operational-controls.ts',
      'src/features/coride-sync/services/coride-route-validators.ts',
      'src/features/coride-sync/services/coride-api-handlers.ts',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.equal(src.includes("from 'node:"), false, `Node built-in leaked into browser module ${rel}`);
      assert.equal(src.includes('Buffer.'), false, `Node Buffer leaked into browser module ${rel}`);
    }

    // Step 2: Strict reservation payload guard & bounded JSON reader
    const validConsent = { explicitlyConsented: true, agreementVersion: 'v1', consentRecordedAt: '2026-12-03T10:05:00.000Z', baseFareBeforeDiscount: 3.1 };
    assert.equal(validateStrictReservationPayload({ seatsRequested: '1', consentSnapshot: validConsent, idempotencyKey: 'idem-strict-01' }).errorCode, 'INVALID_SEATS_REQUESTED');
    assert.equal(validateStrictReservationPayload({ seatsRequested: true, consentSnapshot: validConsent, idempotencyKey: 'idem-strict-01' }).errorCode, 'INVALID_SEATS_REQUESTED');
    assert.equal(validateStrictReservationPayload({ seatsRequested: 1, consentSnapshot: {}, idempotencyKey: 'idem-strict-01' }).errorCode, 'INVALID_CONSENT_SNAPSHOT_SIZE');
    assert.equal(validateStrictReservationPayload({ seatsRequested: 1, consentSnapshot: { explicitlyConsented: true, nested: { discountPercent: 25 } }, idempotencyKey: 'idem-strict-01' }).errorCode, 'FORBIDDEN_CLIENT_PRICING_FIELD');
    assert.equal(validateStrictReservationPayload({ seatsRequested: 1, consentSnapshot: { agreed: true }, idempotencyKey: 'idem-strict-01' }).errorCode, 'MISSING_EXPLICIT_CONSENT');
    assert.equal(validateStrictReservationPayload({ seatsRequested: 1, consentSnapshot: validConsent, idempotencyKey: 'idem-strict-01' }).valid, true);
    const bigReq = new Request('http://localhost/test', { method: 'POST', body: JSON.stringify({ pad: 'a'.repeat(9000) }) });
    const bounded = await readBoundedJsonBody(bigReq, 8192);
    assert.equal(bounded.ok === false && bounded.statusCode === 413, true);

    // Step 3a: Continuous H3 corridor covers exact midpoint of a 4km straight segment (zero blind gaps)
    const straight4km: LatLngPoint[] = [{ lat: 31.947, lng: 35.893 }, { lat: 31.983, lng: 35.893 }];
    const corridorCells = buildCorridorH3Cells(straight4km);
    const midCell = computeCorideH3Cell(31.965, 35.893);
    assert.equal(isCandidateWithinCorridorH3(corridorCells, midCell, midCell), true);

    // Step 3b: Strict manual short-trip join requires BOTH passengerConsentRecorded && captainAcknowledgmentRecorded + geo bounds + requestId
    const pH3 = computeCorideH3Cell(31.965, 35.893);
    const baseJoin = {
      tripId: 'trip-1', passengerRequestId: 'req-1', passengerLat: 31.965, passengerLng: 35.893, passengerH3: pH3,
      distanceToMasterCorridorMeters: 100, directionAlignedWithoutReverse: true, isMasterTripActive: true,
      hasMasterRouteReference: true, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
      activatedAt: '2026-12-03T10:15:00.000Z', idempotencyKey: 'idem-join-0001',
    };
    assert.equal(evaluateManualShortTripJoin({ ...baseJoin, captainAcknowledgmentRecorded: false }).allowed, false);
    assert.equal(evaluateManualShortTripJoin({ ...baseJoin, passengerConsentRecorded: false }).allowed, false);
    assert.equal(evaluateManualShortTripJoin({ ...baseJoin, passengerRequestId: '  ' }).failedConditions.includes('MISSING_PASSENGER_REQUEST_ID'), true);
    assert.equal(evaluateManualShortTripJoin({ ...baseJoin, passengerLat: 95 }).failedConditions.includes('INVALID_COORDINATES'), true);

    // Step 3c: releaseSeatAtomic auth-before-replay + payload mismatch + scheduled seats cap + vehicle state edge guards
    const store = new SemiVirtualCorideStore();
    const trip = store.createMasterTrip({
      captainId: '11111111-1111-4111-8111-111111111111', originLat: 31.947, originLng: 35.893, destinationLat: 31.983, destinationLng: 35.893,
      polyline: 'p', routeSource: 'osrm', routeVersion: '1', distanceMeters: 4000, durationSeconds: 420, headingDegrees: 0,
      passengerSeatCapacity: 2, pricingSnapshot: { captainId: '11111111-1111-4111-8111-111111111111', perKmRate: 0.4, perMinuteRate: 0.05, minimumFare: 1.5, shortTripMaxMeters: 1500, optionalShareDiscountPercent: null, frozenAt: '2026-12-03T10:00:00.000Z' },
    });
    const res = await store.reserveSeatAtomic({ callerId: 'rider-1', tripId: trip.id, passengerId: 'rider-1', seatsRequested: 1, consentSnapshot: { ...validConsent, passengerId: 'rider-1', tripId: trip.id }, idempotencyKey: 'idem-rel-guard-1' });
    if (!res.ok) throw new Error('expected ok');
    const rel = await store.releaseSeatAtomic({ callerId: 'rider-1', reservationId: res.reservationId, targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-key-01' });
    assert.equal(rel.ok, true);
    assert.equal(store.getCaptainState('11111111-1111-4111-8111-111111111111')?.vehicleState, 'AVAILABLE');
    const unauthReplay = await store.releaseSeatAtomic({ callerId: 'intruder', reservationId: res.reservationId, targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-key-01' });
    assert.deepEqual(unauthReplay, { ok: false, code: 'UNAUTHORIZED_CALLER' });
    const stageMismatch = await store.releaseSeatAtomic({ callerId: 'rider-1', reservationId: res.reservationId, targetStage: 'COMPLETED', idempotencyKey: 'idem-rel-key-01' });
    assert.deepEqual(stageMismatch, { ok: false, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    assert.throws(() => store.enqueueScheduledPool({ requesterId: 'rider-1', desiredDepartureAt: '2026-12-04T10:00:00.000Z', originLat: 31.95, originLng: 35.89, destinationLat: 31.98, destinationLng: 35.89, requestedSeats: 0, nowMs: Date.parse('2026-12-03T10:00:00.000Z') }));
    assert.equal(evaluateVehicleStateTransition({ currentState: 'RESERVED', targetState: 'ON_TRIP', activeReservationsCount: 0, remainingBoardedPassengers: 0 }).allowed, false);
    assert.equal(evaluateVehicleStateTransition({ currentState: 'ON_TRIP', targetState: 'COMPLETED', activeReservationsCount: 1, remainingBoardedPassengers: 0 }).allowed, false);
  });

  console.log(`\n✅ Co-Ride Sync Phase 5 Acceptance & Non-Regression Suite passed (${passed}/${passed}).`);
}

runAcceptanceSuite().catch((err) => {
  console.error('❌ Co-Ride Sync Phase 5 Acceptance Suite failed:', err);
  process.exit(1);
});

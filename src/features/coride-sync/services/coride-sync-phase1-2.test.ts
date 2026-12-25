import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CORIDE_H3_RESOLUTION,
  CORIDE_SYNC_FEATURE_FLAG_ENV,
  computeCorideH3Cell,
  evaluateCorideApiGate,
  getCorideInstantSearchCells,
  isCellWithinCorideInstantDisk,
  isCorideSyncEnabled,
  isCorideSyncEnabledFromEnv,
  type CaptainPricingSnapshot,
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
  frozenAt: '2026-12-02T10:00:00.000Z',
};

const makeConsent = (passengerId: string, tripId: string) => ({
  explicitlyConsented: true,
  passengerId,
  tripId,
  agreementVersion: 'v1.0',
  consentRecordedAt: '2026-12-02T10:05:00.000Z',
  baseFareBeforeDiscount: 4.25,
});

function createAmmanTrip(store: SemiVirtualCorideStore, capacity: number) {
  return store.createMasterTrip({
    captainId: CAPTAIN_ID,
    originLat: 31.9539,
    originLng: 35.9106,
    destinationLat: 31.995,
    destinationLng: 35.86,
    polyline: 'mock_polyline_v1',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 8500,
    durationSeconds: 900,
    headingDegrees: 310,
    passengerSeatCapacity: capacity,
    pricingSnapshot: BASE_PRICING,
  });
}

async function runTests(): Promise<void> {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Running Co-Ride Sync Phase 1 & 2 Semi-Virtual Verification Suite...');

  await check('1. Dual Fail-Closed flags require BOTH client and server true', () => {
    assert.equal(isCorideSyncEnabled({}), false);
    assert.equal(isCorideSyncEnabled({ clientFlag: 'true', serverFlag: 'false' }), false);
    assert.equal(isCorideSyncEnabled({ clientFlag: 'false', serverFlag: 'true' }), false);
    assert.equal(isCorideSyncEnabled({ clientFlag: 'true', serverFlag: 'true' }), true);
    assert.equal(
      isCorideSyncEnabledFromEnv({
        [CORIDE_SYNC_FEATURE_FLAG_ENV.client]: 'false',
        [CORIDE_SYNC_FEATURE_FLAG_ENV.server]: 'false',
      }),
      false,
    );
  });

  await check('2. Deterministic API gate enforces flag -> auth -> block -> idempotency', () => {
    assert.equal(evaluateCorideApiGate({ isFeatureEnabled: false, isAuthenticated: true, isBlockedByUserBlocks: false, hasIdempotencyKey: true, requiresIdempotency: true }).reason, 'CORIDE_SYNC_DISABLED');
    assert.equal(evaluateCorideApiGate({ isFeatureEnabled: true, isAuthenticated: false, isBlockedByUserBlocks: false, hasIdempotencyKey: true, requiresIdempotency: true }).reason, 'UNAUTHENTICATED');
    assert.equal(evaluateCorideApiGate({ isFeatureEnabled: true, isAuthenticated: true, isBlockedByUserBlocks: true, hasIdempotencyKey: true, requiresIdempotency: true }).reason, 'USER_BLOCKED');
    assert.equal(evaluateCorideApiGate({ isFeatureEnabled: true, isAuthenticated: true, isBlockedByUserBlocks: false, hasIdempotencyKey: false, requiresIdempotency: true }).reason, 'MISSING_IDEMPOTENCY_KEY');
    assert.deepEqual(evaluateCorideApiGate({ isFeatureEnabled: true, isAuthenticated: true, isBlockedByUserBlocks: false, hasIdempotencyKey: true, requiresIdempotency: true }), { allowed: true, statusCode: 200, reason: 'OK' });
  });

  await check('3. Env flags default to Fail-Closed when unset', () => {
    const prevClient = process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
    const prevServer = process.env.CORIDE_SYNC_ENABLED;
    delete process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;
    delete process.env.CORIDE_SYNC_ENABLED;
    try {
      assert.equal(isCorideSyncEnabledFromEnv(process.env), false);
    } finally {
      if (prevClient !== undefined) process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED = prevClient;
      if (prevServer !== undefined) process.env.CORIDE_SYNC_ENABLED = prevServer;
    }
  });

  await check('4. H3 Resolution 9 (k=1) builds 7-cell instant disk (rings A & B)', () => {
    assert.equal(CORIDE_H3_RESOLUTION, 9);
    const originCell = computeCorideH3Cell(31.9539, 35.9106);
    const nearbyCell = computeCorideH3Cell(31.9548, 35.9114);
    const farCell = computeCorideH3Cell(32.5568, 35.8469);
    assert.equal(getCorideInstantSearchCells(originCell).length, 7);
    assert.equal(isCellWithinCorideInstantDisk(originCell, nearbyCell), true);
    assert.equal(isCellWithinCorideInstantDisk(originCell, farCell), false);
  });

  await check('5. Concurrent race on last seat accepts exactly ONE rider', async () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanTrip(store, 1);
    const [resA, resB] = await Promise.all([
      store.reserveSeatAtomic({ callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-race-a' }),
      store.reserveSeatAtomic({ callerId: RIDER_B, tripId: trip.id, passengerId: RIDER_B, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_B, trip.id), idempotencyKey: 'idem-race-b' }),
    ]);
    const successes = [resA, resB].filter((r) => r.ok);
    const failures = [resA, resB].filter((r) => !r.ok);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].ok === false ? failures[0].code : '', 'INSUFFICIENT_SEATS');
    assert.equal(store.getTrip(trip.id)?.availablePassengerSeats, 0);
    assert.equal(store.getReservationsForTrip(trip.id).length, 1);
  });

  await check('6. Concurrent duplicate Idempotency-Key replays safely and blocks hijacking', async () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanTrip(store, 3);
    const [first, second] = await Promise.all([
      store.reserveSeatAtomic({ callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-dup-001' }),
      store.reserveSeatAtomic({ callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-dup-001' }),
    ]);
    assert.equal(first.ok && second.ok, true);
    if (first.ok && second.ok) {
      assert.equal(first.reservationId, second.reservationId);
      assert.equal(first.idempotentReplay, false);
      assert.equal(second.idempotentReplay, true);
    }
    assert.equal(store.getTrip(trip.id)?.availablePassengerSeats, 2);
    assert.equal(store.getAuditEvents().length, 1);

    const hijack = await store.reserveSeatAtomic({ callerId: RIDER_B, tripId: trip.id, passengerId: RIDER_B, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_B, trip.id), idempotencyKey: 'idem-dup-001' });
    assert.deepEqual(hijack, { ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });

  await check('7. Caller impersonation, self-booking, OFFLINE_PRIVATE_TRIP, and user_blocks', async () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanTrip(store, 2);
    assert.deepEqual(await store.reserveSeatAtomic({ callerId: RIDER_B, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-imp' }), { ok: false, code: 'UNAUTHORIZED_CALLER' });
    assert.deepEqual(await store.reserveSeatAtomic({ callerId: CAPTAIN_ID, tripId: trip.id, passengerId: CAPTAIN_ID, seatsRequested: 1, consentSnapshot: makeConsent(CAPTAIN_ID, trip.id), idempotencyKey: 'idem-self' }), { ok: false, code: 'SELF_RESERVATION_FORBIDDEN' });

    store.setCaptainState({ captainId: CAPTAIN_ID, vehicleState: 'OFFLINE_PRIVATE_TRIP' });
    assert.deepEqual(await store.reserveSeatAtomic({ callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-priv' }), { ok: false, code: 'CAPTAIN_ON_PRIVATE_TRIP' });

    store.setCaptainState({
      captainId: CAPTAIN_ID,
      vehicleState: 'AVAILABLE',
      captainExplicitlyEndedPrivateTrip: true,
      captainConfirmedReadiness: true,
    });
    store.addUserBlock(RIDER_A, CAPTAIN_ID);
    assert.deepEqual(await store.reserveSeatAtomic({ callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-blk' }), { ok: false, code: 'BLOCKED_PAIR' });
  });

  await check('8. Append-only audit immutability & 6-72h scheduled pool window', async () => {
    const store = new SemiVirtualCorideStore();
    const trip = createAmmanTrip(store, 2);
    await store.reserveSeatAtomic({ callerId: RIDER_A, tripId: trip.id, passengerId: RIDER_A, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_A, trip.id), idempotencyKey: 'idem-audit-1' });
    const events = store.getAuditEvents();
    assert.equal(events.length, 1);
    assert.equal(Object.isFrozen(events) && Object.isFrozen(events[0]), true);
    assert.throws(() => { (events[0] as { outcome: string }).outcome = 'TAMPERED'; }, TypeError);

    const nowMs = Date.parse('2026-12-02T10:00:00.000Z');
    const pooled = store.enqueueScheduledPool({ requesterId: RIDER_A, desiredDepartureAt: '2026-12-03T10:00:00.000Z', originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.86, requestedSeats: 1, nowMs });
    assert.equal(pooled.expiresAt, '2026-12-03T10:00:00.000Z');
    assert.ok(pooled.originH3.length > 0 && pooled.destinationH3.length > 0);
    assert.throws(() => store.enqueueScheduledPool({ requesterId: RIDER_A, desiredDepartureAt: '2026-12-02T12:00:00.000Z', originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.86, requestedSeats: 1, nowMs }));
  });

  await check('9. Export SQL migration passes structural, security, H3, and isolation checks', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/20261203050000_coride_sync_init.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    for (const token of [
      'coride_captain_states', 'coride_trips', 'coride_legs', 'coride_scheduled_pool',
      'coride_reservations', 'coride_audit_events', 'origin_h3 text not null',
      'destination_h3 text not null', 'idx_coride_trips_h3_status', 'idx_coride_pool_h3_departure',
      'expires_at timestamptz not null', 'PEND-CORIDE-01', 'trg_coride_audit_immutable',
      'set search_path = public', 'pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0))',
      'IDEMPOTENCY_KEY_CONFLICT', 'SELF_RESERVATION_FORBIDDEN',
      'revoke all on function public.coride_reserve_seat_atomic',
      'grant execute on function public.coride_reserve_seat_atomic',
    ]) {
      assert.ok(sql.includes(token), `Missing required SQL token: ${token}`);
    }
    assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/server/coride-sync-router.ts')), false);
    assert.equal(sql.includes('whatsapp_group'), false);
  });

  console.log(`\n✅ Co-Ride Sync Phase 1 & 2 Verification Suite passed (${passed}/${passed}).`);
}

runTests().catch((err) => {
  console.error('❌ Co-Ride Sync Phase 1 & 2 Verification Suite failed:', err);
  process.exit(1);
});

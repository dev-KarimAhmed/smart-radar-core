import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  resolveAndBuildNeutralClosureAuditBatch,
  type PendingCaptainOfferLink,
  type RiderRequestSpatiotemporalSnapshot,
} from '../contract';
import {
  handleCreateReservationRequest,
  handleMatchCandidatesRequest,
  type CorideSandboxRouteDeps,
} from './coride-api-handlers';
import { validateStrictScheduledPoolPayload } from './coride-route-validators';
import { ManualShortTripJoinIdempotencyLedger } from './coride-sandbox-audit-ops';
import { SemiVirtualCorideStore } from './semi-virtual-store';
import { validateStrictReservationPayload } from './strict-payload-guard';

const ROOT = process.cwd();
const ENABLED_ENV = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };
const TRIP_UUID_1 = '11111111-1111-4111-8111-111111111111';
const TRIP_UUID_2 = '22222222-2222-4222-8222-222222222222';
const CONSENT_UUID_1 = '33333333-3333-4333-8333-333333333333';
const CAPTAIN_1 = 'cap-phase5-01';
const CAPTAIN_2 = 'cap-phase5-02';
const RIDER_1 = 'rid-phase5-01';
const RIDER_2 = 'rid-phase5-02';

function makeTripInput(captainId: string, id: string) {
  return {
    id, captainId, originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.865,
    polyline: 'p5_poly', routeSource: 'OSRM' as const, routeVersion: 'v1', distanceMeters: 6200,
    durationSeconds: 720, headingDegrees: 315, passengerSeatCapacity: 2,
    pricingSnapshot: {
      captainId, minimumFare: 2.5, perKmRate: 0.35, perMinuteRate: 0.05, shortTripMaxMeters: 1500,
      optionalShareDiscountPercent: null, currency: 'JOD' as const, frozenAt: '2026-12-07T08:00:00.000Z', agreementVersion: 'v1',
    },
  };
}

function makeConsent(passengerId: string, tripId: string, extra: Record<string, unknown> = {}) {
  return {
    explicitlyConsented: true, agreementVersion: 'v1', consentRecordedAt: '2026-12-07T08:05:00.000Z',
    baseFareBeforeDiscount: 2.5, passengerId, tripId, ...extra,
  };
}

test('Phase5 F4-01/02/03: b12.sql RPC hardening, lock/statement timeouts, and single open trip guard', () => {
  const store = new SemiVirtualCorideStore();
  store.createMasterTrip(makeTripInput(CAPTAIN_1, TRIP_UUID_1));
  assert.throws(
    () => store.createMasterTrip(makeTripInput(CAPTAIN_1, TRIP_UUID_2)),
    /CAPTAIN_ALREADY_HAS_OPEN_TRIP/,
  );

  const b12 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261207100000_coride_sync_hardening_b12.sql'), 'utf8');
  assert.match(b12, /idx_coride_trips_idempotency_key/);
  assert.match(b12, /coride_is_valid_idempotency_key/);
  assert.match(b12, /coride_jsonb_has_forbidden_platform_key/);
  assert.match(b12, /PRICING_SNAPSHOT_CAPTAIN_MISMATCH/);
  assert.match(b12, /INVALID_PRICING_NUMERIC_FIELDS/);
  assert.match(b12, /CAPTAIN_ALREADY_HAS_OPEN_TRIP/);
  assert.match(b12, /INVALID_TRIP_STATUS_TRANSITION/);
  assert.match(b12, /ACTIVE_RESERVATIONS_PREVENT_CANCELLATION/);
  assert.match(b12, /CAPTAIN_READINESS_CONFIRMATION_REQUIRED/);
  assert.match(b12, /INVALID_STATE_TRANSITION/);
  assert.match(b12, /set lock_timeout = '3s'/i);
  assert.match(b12, /set statement_timeout = '5s'/i);
  assert.match(b12, /set search_path = pg_catalog, public/i);
});

test('Phase5 F4-04: Paired riderAtomicId + riderAtomicSeq & adExchangeConsentId validation across API and store', async () => {
  const baseBody = {
    tripId: TRIP_UUID_1, seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_1, { riderAtomicId: 'ratom_001' }),
  };
  const missingSeq = validateStrictReservationPayload({
    seatsRequested: 1, consentSnapshot: baseBody.consentSnapshot,
    idempotencyKey: 'idem_phase5_atomic_01', expectedPassengerId: RIDER_1, expectedTripId: TRIP_UUID_1, rawBody: baseBody,
  });
  assert.equal(missingSeq.valid, false);
  assert.equal(missingSeq.errorCode, 'INVALID_RIDER_ATOMIC_REF');

  const floatSeq = validateStrictReservationPayload({
    seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_1, { riderAtomicId: 'ratom_001', riderAtomicSeq: 1.5 }),
    idempotencyKey: 'idem_phase5_atomic_02', expectedPassengerId: RIDER_1, expectedTripId: TRIP_UUID_1, rawBody: {},
  });
  assert.equal(floatSeq.valid, false);
  assert.equal(floatSeq.errorCode, 'INVALID_RIDER_ATOMIC_REF');

  const validRes = validateStrictReservationPayload({
    seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_1, {
      riderAtomicId: 'ratom_001', riderAtomicSeq: 1, adExchangeConsentId: CONSENT_UUID_1,
    }),
    idempotencyKey: 'idem_phase5_atomic_03', expectedPassengerId: RIDER_1, expectedTripId: TRIP_UUID_1, rawBody: {},
  });
  assert.equal(validRes.valid, true);

  const nowMs = Date.parse('2026-12-07T08:00:00.000Z');
  const poolBase = {
    desiredDepartureAt: '2026-12-08T08:00:00.000Z', originLat: 31.9539, originLng: 35.9106,
    destinationLat: 31.995, destinationLng: 35.865, requestedSeats: 1,
  };
  const badPool = validateStrictScheduledPoolPayload({
    body: { ...poolBase, riderAtomicSeq: 2 }, idempotencyKey: 'idem_phase5_pool_01', nowMs,
  });
  assert.equal(badPool.valid, false);
  assert.equal(badPool.errorCode, 'INVALID_RIDER_ATOMIC_REF');

  const goodPool = validateStrictScheduledPoolPayload({
    body: { ...poolBase, riderAtomicId: 'ratom_001', riderAtomicSeq: 2, adExchangeConsentId: CONSENT_UUID_1 },
    idempotencyKey: 'idem_phase5_pool_02', nowMs,
  });
  assert.equal(goodPool.valid, true);
  assert.equal(goodPool.normalized?.riderAtomicId, 'ratom_001');
  assert.equal(goodPool.normalized?.riderAtomicSeq, 2);

  const store = new SemiVirtualCorideStore();
  assert.throws(
    () => store.enqueueScheduledPool({ requesterId: RIDER_1, ...poolBase, riderAtomicId: 'ratom_001', nowMs }),
    /INVALID_RIDER_ATOMIC_REF/,
  );
  const pooled = store.enqueueScheduledPool({
    requesterId: RIDER_1, ...poolBase, riderAtomicId: 'ratom_001', riderAtomicSeq: 2,
    adExchangeConsentId: CONSENT_UUID_1, nowMs,
  });
  assert.equal(pooled.riderAtomicId, 'ratom_001');
  assert.equal(pooled.riderAtomicSeq, 2);
  assert.equal(pooled.adExchangeConsentId, CONSENT_UUID_1);
});

test('Phase5 F4-05: Neutral cross-trip active reservation conflict, duplicate atomic ref, and Option-B closure batch', async () => {
  const store = new SemiVirtualCorideStore();
  store.createMasterTrip(makeTripInput(CAPTAIN_1, TRIP_UUID_1));
  store.createMasterTrip(makeTripInput(CAPTAIN_2, TRIP_UUID_2));

  const first = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: TRIP_UUID_1, passengerId: RIDER_1, seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_1, { riderAtomicId: 'ratom_900', riderAtomicSeq: 1 }),
    idempotencyKey: 'idem_phase5_cross_01',
  });
  assert.equal(first.ok, true);

  const crossTrip = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: TRIP_UUID_2, passengerId: RIDER_1, seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_2, { riderAtomicId: 'ratom_900', riderAtomicSeq: 2 }),
    idempotencyKey: 'idem_phase5_cross_02',
  });
  assert.equal(crossTrip.ok, false);
  if (!crossTrip.ok) assert.equal(crossTrip.code, 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION');

  const dupAtomic = await store.reserveSeatAtomic({
    callerId: RIDER_2, tripId: TRIP_UUID_2, passengerId: RIDER_2, seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_2, TRIP_UUID_2, { riderAtomicId: 'ratom_900', riderAtomicSeq: 1 }),
    idempotencyKey: 'idem_phase5_cross_03',
  });
  assert.equal(dupAtomic.ok, false);
  if (!dupAtomic.ok) assert.equal(dupAtomic.code, 'DUPLICATE_RIDER_ATOMIC_REF');

  const activeReq: RiderRequestSpatiotemporalSnapshot = {
    requestId: 'req-p5-1', riderAtomicId: 'RDR-PHASE5-9001', riderAtomicSeq: 1,
    origin: { lat: 31.9539, lng: 35.9106 }, destination: { lat: 31.995, lng: 35.865 },
    executionStartAt: '2026-12-07T09:00:00.000Z', estimatedDurationSeconds: 900,
  };
  const pendingOffers: PendingCaptainOfferLink[] = [
    {
      ...activeReq, offerLinkId: 'lnk-cap1', adId: 'ad-1', captainId: CAPTAIN_1,
      offerCreatedAt: '2026-12-07T08:54:00.000Z',
    },
    {
      ...activeReq, offerLinkId: 'lnk-cap2', adId: 'ad-2', captainId: CAPTAIN_2,
      offerCreatedAt: '2026-12-07T08:54:30.000Z',
    },
  ];
  const batch = resolveAndBuildNeutralClosureAuditBatch({
    activeRequest: activeReq, pendingOffers, selectedCaptainId: CAPTAIN_1, selectedAdId: 'ad-1',
    nowMs: Date.parse('2026-12-07T08:55:00.000Z'), recordedAt: '2026-12-07T08:55:00.000Z',
  });
  assert.equal(batch.closedCount, 1);
  assert.equal(batch.keptCount, 1);
  assert.equal(batch.auditEvents.length, 1);
  assert.equal(batch.auditEvents[0].captainId, CAPTAIN_2);
  assert.equal(batch.auditEvents[0].penalizesUsers, false);
  assert.equal(batch.auditEvents[0].platformCommissionPercent, 0);
  assert.equal(batch.doctrine.platformCommissionPercent, 0);
});

test('Phase5 F4-06a & RC-F4-03: Idempotent replay spares UID quota while IP guards DoS; match/candidates fails closed', async () => {
  const consumedKeys: string[] = [];
  const makeDeps = (overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps => ({
    env: ENABLED_ENV,
    getClientIp: () => '198.51.100.10',
    consumeRateLimit: (key) => {
      consumedKeys.push(key);
      if (key.includes('-uid:')) return { allowed: false, retryAfterSeconds: 45 };
      return { allowed: true, retryAfterSeconds: 0 };
    },
    verifyUser: async () => ({ status: 'ok', user: { id: RIDER_1, role: 'RIDER' } }),
    ...overrides,
  });

  const body = JSON.stringify({
    tripId: TRIP_UUID_1, seatsRequested: 1, consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_1),
  });
  const req = () => new Request('https://example.test/api/coride-sync/reservations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_phase5_retry_001' },
    body,
  });

  const rateLimited = await handleCreateReservationRequest(req(), makeDeps());
  assert.equal(rateLimited.status, 429);

  consumedKeys.length = 0;
  const replaySpared = await handleCreateReservationRequest(req(), makeDeps({
    isKnownIdempotentReplay: ({ idempotencyKey }) => idempotencyKey === 'idem_phase5_retry_001',
  }));
  assert.equal(replaySpared.status, 501);
  assert.equal(consumedKeys.some((k) => k.includes('-ip:')), true);
  assert.equal(consumedKeys.some((k) => k.includes('-uid:')), false);

  const matchReq = () => new Request('https://example.test/api/coride-sync/match/candidates', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tripId: TRIP_UUID_1 }),
  });
  const capDeps: CorideSandboxRouteDeps = {
    env: ENABLED_ENV, getClientIp: () => '198.51.100.11',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_1, role: 'DRIVER' } }),
  };

  const unbound = await handleMatchCandidatesRequest(matchReq(), { ...capDeps, liveDbBound: true });
  assert.equal(unbound.status, 503);
  assert.equal(unbound.body.reason, 'USER_BLOCKS_UNBOUND');

  const notFound = await handleMatchCandidatesRequest(matchReq(), {
    ...capDeps, liveDbBound: true, isBlockedPair: () => false, resolveTripCaptainId: () => null,
  });
  assert.equal(notFound.status, 404);

  const wrongCap = await handleMatchCandidatesRequest(matchReq(), {
    ...capDeps, liveDbBound: true, isBlockedPair: () => false, resolveTripCaptainId: () => CAPTAIN_2,
  });
  assert.equal(wrongCap.status, 403);
  assert.equal(wrongCap.body.reason, 'UNAUTHORIZED_CAPTAIN');
});

test('Phase5 F4-06b/c & RC-F4-06: Strict Idempotency-Key regex, serialized async manual join race, and bounded TTL ledger', async () => {
  const store = new SemiVirtualCorideStore();
  store.createMasterTrip({ ...makeTripInput(CAPTAIN_1, TRIP_UUID_1), passengerSeatCapacity: 1 });

  const shortKey = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: TRIP_UUID_1, passengerId: RIDER_1, seatsRequested: 1,
    consentSnapshot: makeConsent(RIDER_1, TRIP_UUID_1), idempotencyKey: 'short',
  });
  assert.equal(shortKey.ok, false);
  if (!shortKey.ok) assert.equal(shortKey.code, 'INVALID_IDEMPOTENCY_KEY');

  const [r1, r2] = await Promise.all([
    store.commitManualJoinSeatAtomicAsync({
      tripId: TRIP_UUID_1, captainId: CAPTAIN_1, passengerId: RIDER_1,
      passengerRequestId: 'mreq-1', activatedAt: '2026-12-07T08:10:00.000Z', idempotencyKey: 'idem_manual_race_01',
    }),
    store.commitManualJoinSeatAtomicAsync({
      tripId: TRIP_UUID_1, captainId: CAPTAIN_1, passengerId: RIDER_2,
      passengerRequestId: 'mreq-2', activatedAt: '2026-12-07T08:10:00.000Z', idempotencyKey: 'idem_manual_race_02',
    }),
  ]);
  const winners = [r1, r2].filter((r) => r.ok);
  const losers = [r1, r2].filter((r) => !r.ok);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  if (!losers[0].ok) assert.equal(losers[0].code, 'INSUFFICIENT_SEATS');

  const ledger = new ManualShortTripJoinIdempotencyLedger({ maxEntries: 2, ttlMs: 1000 });
  const stub = {
    captainId: CAPTAIN_1, tripId: TRIP_UUID_1, passengerRequestId: 'r', passengerH3: '892d5434c03ffff',
    result: {} as never,
  };
  ledger.set('idem_ledger_001', stub, 100);
  ledger.set('idem_ledger_002', stub, 200);
  ledger.set('idem_ledger_003', stub, 300);
  assert.equal(ledger.size, 2);
  assert.equal(ledger.get('idem_ledger_001', 350), undefined);
  assert.notEqual(ledger.get('idem_ledger_002', 350), undefined);
  assert.equal(ledger.get('idem_ledger_002', 1500), undefined);
});

test('Phase5 RC-F4-01/02 & b13/verify SQL audit: Mounted/generation UI guards, b13 partial unique indexes, and ROLLBACK harness', () => {
  const uiFiles = [
    'src/features/coride-sync/components/BoardingSequenceController.tsx',
    'src/features/coride-sync/components/ManualShortTripJoinButton.tsx',
    'src/features/coride-sync/components/ScheduledSyncWindowCard.tsx',
  ];
  for (const rel of uiFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /mountedRef/, `Missing mountedRef guard in ${rel}`);
    assert.match(src, /generationRef/, `Missing generationRef guard in ${rel}`);
    assert.doesNotMatch(src, /from\s+['"]node:/, `Node import leaked into ${rel}`);
  }

  const b13 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261207110000_coride_sync_hardening_b13.sql'), 'utf8');
  assert.match(b13, /coride_res_rider_atomic_pair/);
  assert.match(b13, /coride_pool_rider_atomic_pair/);
  assert.match(b13, /idx_coride_res_active_atomic_ref/);
  assert.match(b13, /idx_coride_res_single_active_passenger/);
  assert.match(b13, /PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION/);
  assert.match(b13, /least\(v_captain_id,\s*p_passenger_id\)/);

  const verify = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b12_b13.sql'), 'utf8');
  assert.match(verify, /^\s*begin;/im);
  assert.match(verify, /^\s*rollback;\s*$/im);
  assert.match(verify, /lock_timeout=3s/);
  assert.match(verify, /statement_timeout=5s/);
});

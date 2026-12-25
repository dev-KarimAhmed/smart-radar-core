import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ScheduledSyncWindowCard,
  classifyCorideOperationMode,
  computeCorideH3Cell,
  prepareUiDeterministicOptionsDisplay,
  selectServerCandidatesWithoutPII,
  shouldStopAcceptingNewRequests,
  validateStrictScheduledPoolPayload,
  type ServerRawCandidateRecord,
} from '../contract';
import {
  SemiVirtualCorideStore,
  handleMatchCandidatesRequest,
  type CorideSandboxRouteDeps,
} from '../server-contract';

const ROOT = process.cwd();
const NOW_MS = Date.parse('2026-12-03T10:00:00.000Z');
const AMMAN_ORIGIN = { lat: 31.9539, lng: 35.9106 };
const AMMAN_DEST = { lat: 31.995, lng: 35.86 };
const ORIGIN_H3 = computeCorideH3Cell(AMMAN_ORIGIN.lat, AMMAN_ORIGIN.lng);
const DEST_H3 = computeCorideH3Cell(AMMAN_DEST.lat, AMMAN_DEST.lng);

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: { NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true', CORIDE_SYNC_ENABLED: 'true' },
    nowMs: NOW_MS,
    getClientIp: () => '198.51.100.88',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: 'cap-op26-1', role: 'CAPTAIN' } }),
    ...overrides,
  };
}

function makeCandidate(id: string, overrides: Partial<ServerRawCandidateRecord> = {}): ServerRawCandidateRecord {
  return {
    candidateId: id,
    passengerId: `pass-${id}`,
    pickupH3: ORIGIN_H3,
    dropoffH3: DEST_H3,
    pickupLat: AMMAN_ORIGIN.lat,
    pickupLng: AMMAN_ORIGIN.lng,
    dropoffLat: AMMAN_DEST.lat,
    dropoffLng: AMMAN_DEST.lng,
    headingDegrees: 310,
    requestedSeats: 1,
    departureWindowStart: '2026-12-03T10:05:00.000Z',
    departureWindowEnd: '2026-12-03T10:45:00.000Z',
    ...overrides,
  };
}

async function runOp0026HardeningTests(): Promise<void> {
  let passed = 0;

  // 1. Comprehensive PII sanitizer (snake_case, kebab-case, camelCase), non-object filter, depth > 8 fail-closed, 9-option ceiling
  let deep: Record<string, unknown> = { safeLeaf: 1 };
  for (let i = 0; i < 10; i += 1) {
    deep = { nested: deep };
  }
  const dirtyList: unknown[] = [
    null,
    'raw-string',
    42,
    ['unexpected-array'],
    ...Array.from({ length: 12 }, (_, idx) => ({
      optionId: `opt-${idx}`,
      seatsRequested: 1,
      phone_number: '+962790000001',
      full_name: 'Secret Rider',
      passenger_id: 'uid-secret',
      requester_id: 'req-secret',
      user_id: 'user-secret',
      whatsapp_number: '+962790000002',
      national_id: '9999999999',
      'first-name': 'Ali',
      riderPhone: '+962790000003',
      meta: { display_name: 'Hidden', email_address: 'a@b.c', safeTag: `tag-${idx}` },
      deepPayload: idx === 0 ? deep : { ok: true },
    })),
  ];

  const uiPrepared = prepareUiDeterministicOptionsDisplay(dirtyList as ReadonlyArray<Record<string, unknown>>);
  assert.equal(uiPrepared.llmUsed, false);
  assert.equal(uiPrepared.createsConfirmedBooking, false);
  assert.equal(uiPrepared.imposesFinancialObligation, false);
  assert.equal(uiPrepared.platformImposedDiscountPercent, 0);
  assert.equal(uiPrepared.maxUiDisplayOptions, 9);
  assert.equal(uiPrepared.cappedCount, 9);
  assert.equal(uiPrepared.options.length, 9);
  const serializedUi = JSON.stringify(uiPrepared.options);
  for (const forbidden of [
    'phone_number', 'full_name', 'passenger_id', 'requester_id', 'user_id',
    'whatsapp_number', 'national_id', 'first-name', 'riderPhone', 'display_name',
    'email_address', '+96279', 'Secret Rider', 'safeLeaf',
  ]) {
    assert.equal(serializedUi.includes(forbidden), false, `Leaked forbidden key/value: ${forbidden}`);
  }
  assert.equal(uiPrepared.piiStripped, true);
  assert.equal(prepareUiDeterministicOptionsDisplay(null as unknown as ReadonlyArray<Record<string, unknown>>).options.length, 0);
  passed += 1;

  // 2. Server candidate batch (3-5): NaN maxCount fallback, corrupt candidate guards, pricing-key & maxCount guards on match route
  const matchStore = new SemiVirtualCorideStore();
  const masterTrip = matchStore.createMasterTrip({
    captainId: 'cap-op26-1',
    originLat: AMMAN_ORIGIN.lat,
    originLng: AMMAN_ORIGIN.lng,
    destinationLat: AMMAN_DEST.lat,
    destinationLng: AMMAN_DEST.lng,
    polyline: 'op26_poly',
    routeSource: 'osrm',
    routeVersion: '1',
    distanceMeters: 8500,
    durationSeconds: 900,
    headingDegrees: 310,
    passengerSeatCapacity: 4,
    pricingSnapshot: {
      captainId: 'cap-op26-1',
      agreementVersion: 'v26',
      perKmRate: 0.35,
      perMinuteRate: 0.05,
      minimumFare: 1.5,
      shortTripMaxMeters: 1500,
      optionalShareDiscountPercent: 0,
      frozenAt: '2026-12-03T10:00:00.000Z',
    },
  });
  const captainState = matchStore.getCaptainState('cap-op26-1');
  const candidates: ServerRawCandidateRecord[] = [
    makeCandidate(''), // invalid empty id
    makeCandidate('bad-heading-nan', { headingDegrees: Number.NaN }),
    makeCandidate('bad-heading-360', { headingDegrees: 360 }),
    makeCandidate('bad-heading-neg', { headingDegrees: -5 }),
    makeCandidate('zero-leg', { dropoffLat: AMMAN_ORIGIN.lat, dropoffLng: AMMAN_ORIGIN.lng, dropoffH3: ORIGIN_H3 }),
    makeCandidate('valid-1'),
    makeCandidate('valid-2'),
    makeCandidate('valid-3'),
    makeCandidate('valid-4'),
    makeCandidate('valid-5'),
    makeCandidate('valid-6'),
  ];
  const selected = selectServerCandidatesWithoutPII({
    trip: masterTrip,
    captainState,
    rawCandidates: candidates,
    isBlockedPair: () => false,
    maxCount: Number.NaN,
    nowMs: NOW_MS,
  });
  assert.equal(selected.length, 5);
  assert.deepEqual(selected.map((c) => c.candidateId), ['valid-1', 'valid-2', 'valid-3', 'valid-4', 'valid-5']);

  const pricingBlocked = await handleMatchCandidatesRequest(
    new Request('http://localhost:3000/api/coride-sync/match/candidates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tripId: '11111111-1111-4111-8111-111111111111', discountPercent: 10 }),
    }),
    makeDeps(),
  );
  assert.equal(pricingBlocked.status, 400);
  assert.equal(pricingBlocked.body.reason, 'FORBIDDEN_CLIENT_PRICING_FIELD');

  const badMaxCount = await handleMatchCandidatesRequest(
    new Request('http://localhost:3000/api/coride-sync/match/candidates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tripId: '11111111-1111-4111-8111-111111111111', maxCount: 0 }),
    }),
    makeDeps(),
  );
  assert.equal(badMaxCount.status, 400);
  assert.equal(badMaxCount.body.reason, 'INVALID_MAX_COUNT');
  passed += 1;

  // 3. Scheduled pool strictness (strict H3 rejection on empty/null/non-string/mismatch + server-authoritative H3 when omitted, >=100m, duplicate active reject, NaN seats intake stop, strict 6-72h without 30m)
  const blankOriginH3 = validateStrictScheduledPoolPayload({
    body: {
      desiredDepartureAt: '2026-12-04T10:00:00.000Z',
      originLat: AMMAN_ORIGIN.lat,
      originLng: AMMAN_ORIGIN.lng,
      destinationLat: AMMAN_DEST.lat,
      destinationLng: AMMAN_DEST.lng,
      originH3: '   ',
      destinationH3: DEST_H3,
      requestedSeats: 1,
    },
    idempotencyKey: 'idem-op26-noh3-1',
    nowMs: NOW_MS,
  });
  assert.equal(blankOriginH3.valid, false);
  assert.equal(blankOriginH3.errorCode, 'ORIGIN_H3_MISMATCH');

  const nullDestH3 = validateStrictScheduledPoolPayload({
    body: {
      desiredDepartureAt: '2026-12-04T10:00:00.000Z',
      originLat: AMMAN_ORIGIN.lat,
      originLng: AMMAN_ORIGIN.lng,
      destinationLat: AMMAN_DEST.lat,
      destinationLng: AMMAN_DEST.lng,
      originH3: ORIGIN_H3,
      destinationH3: null,
      requestedSeats: 1,
    },
    idempotencyKey: 'idem-op26-noh3-2',
    nowMs: NOW_MS,
  });
  assert.equal(nullDestH3.valid, false);
  assert.equal(nullDestH3.errorCode, 'DESTINATION_H3_MISMATCH');

  const omittedH3ServerComputed = validateStrictScheduledPoolPayload({
    body: { desiredDepartureAt: '2026-12-04T10:00:00.000Z', originLat: AMMAN_ORIGIN.lat, originLng: AMMAN_ORIGIN.lng, destinationLat: AMMAN_DEST.lat, destinationLng: AMMAN_DEST.lng, requestedSeats: 1 },
    idempotencyKey: 'idem-op26-noh3-3', nowMs: NOW_MS,
  });
  assert.equal(omittedH3ServerComputed.valid, true);
  assert.equal(omittedH3ServerComputed.normalized?.originH3, ORIGIN_H3);
  assert.equal(omittedH3ServerComputed.normalized?.destinationH3, DEST_H3);

  const store = new SemiVirtualCorideStore();
  assert.throws(() => store.enqueueScheduledPool({
    requesterId: 'rider-op26-1', desiredDepartureAt: '2026-12-04T10:00:00.000Z',
    originLat: AMMAN_ORIGIN.lat, originLng: AMMAN_ORIGIN.lng, destinationLat: AMMAN_ORIGIN.lat + 0.00001, destinationLng: AMMAN_ORIGIN.lng + 0.00001, requestedSeats: 1, nowMs: NOW_MS,
  }), /ORIGIN_DESTINATION_TOO_CLOSE/);

  store.enqueueScheduledPool({
    requesterId: 'rider-op26-1', desiredDepartureAt: '2026-12-04T10:00:00.000Z',
    originLat: AMMAN_ORIGIN.lat, originLng: AMMAN_ORIGIN.lng, destinationLat: AMMAN_DEST.lat, destinationLng: AMMAN_DEST.lng, requestedSeats: 1, nowMs: NOW_MS,
  });
  assert.throws(() => store.enqueueScheduledPool({
    requesterId: 'rider-op26-1', desiredDepartureAt: '2026-12-04T10:00:00.000Z',
    originLat: AMMAN_ORIGIN.lat, originLng: AMMAN_ORIGIN.lng, destinationLat: AMMAN_DEST.lat, destinationLng: AMMAN_DEST.lng, requestedSeats: 2, nowMs: NOW_MS,
  }), /DUPLICATE_ACTIVE_SCHEDULED_REQUEST/);

  const nanStop = shouldStopAcceptingNewRequests({
    availableSeats: Number.NaN, tripClosedOrEnded: false, hasSafeValidSegment: true, captainPausedIntake: false, routeFeasibilitySatisfied: true,
  });
  assert.equal(nanStop.stopAcceptingNewRequests, true);
  assert.ok(nanStop.reasons.includes('NO_AVAILABLE_SEATS'));
  assert.equal(nanStop.existingReservationsUnaffected, true);
  assert.equal(nanStop.hardcoded75PercentCutoffApplied, false);

  // Strict 6-72h scheduled pool only (30 minutes must NEVER classify as SCHEDULED_SYNC_POOL)
  const mode30m = classifyCorideOperationMode({ requestedPath: 'SHARED_OR_SYNC', desiredDepartureAt: '2026-12-03T10:30:00.000Z', nowMs: NOW_MS });
  assert.equal(mode30m.allowed, false);
  assert.equal(mode30m.reason, 'OUTSIDE_SCHEDULED_SYNC_WINDOW_6_TO_72H');
  const mode6h = classifyCorideOperationMode({ requestedPath: 'SHARED_OR_SYNC', desiredDepartureAt: '2026-12-03T16:00:00.000Z', nowMs: NOW_MS });
  assert.equal(mode6h.allowed, true);
  if (mode6h.allowed) assert.equal(mode6h.mode, 'SCHEDULED_SYNC_POOL');
  passed += 1;

  // 4. ScheduledSyncWindowCard out-of-entry-window clarity & safe unlock + Migration #7 & SQL verifier Section 8 audit
  const htmlOutside = renderToStaticMarkup(React.createElement(ScheduledSyncWindowCard, {
    clientFlag: 'true', serverFlag: 'true', minutesUntilDeparture: 180, isAlreadyInPool: false, riderConfirmed: false, captainLocked: false,
  }));
  assert.ok(htmlOutside.includes('خارج نافذة إدخال الحجز المسبق (6–72 ساعة)'));
  assert.equal((htmlOutside.match(/disabled=""/g) ?? []).length, 2);

  const cardSrc = fs.readFileSync(
    path.join(ROOT, 'src/features/coride-sync/components/ScheduledSyncWindowCard.tsx'),
    'utf8',
  );
  assert.ok(cardSrc.includes('isAlreadyInPool = true'));
  assert.ok(cardSrc.includes("typeof (maybePromise as Promise<void>).then === 'function'"));
  assert.ok(cardSrc.includes('inFlightActionRef.current = null;'));

  const b7Sql = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/20261203110000_coride_sync_hardening_b7.sql'),
    'utf8',
  );
  for (const token of [
    'coride_pool_seats_sanity_cap',
    'idx_coride_pool_active_requester_departure',
    'ORIGIN_DESTINATION_TOO_CLOSE',
    'DUPLICATE_ACTIVE_SCHEDULED_REQUEST',
    'coride_confirm_scheduled_rider_atomic',
    'coride_lock_scheduled_captain_atomic',
    'coride_expire_scheduled_pool_atomic',
  ]) {
    assert.ok(b7Sql.includes(token), `Migration b7.sql missing: ${token}`);
  }

  const verifySql = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_migration.sql'), 'utf8');
  assert.ok(verifySql.includes('-- 8. Verify Batch 7 (OP-CORIDE-0026)'));
  assert.ok(verifySql.includes('coride_confirm_scheduled_rider_atomic'));
  assert.ok(verifySql.includes('coride_lock_scheduled_captain_atomic'));
  assert.ok(verifySql.includes('coride_expire_scheduled_pool_atomic'));
  passed += 1;

  console.log(`✅ Co-Ride Sync OP-CORIDE-0026 Pool & Options Hardening tests passed (${passed}/${passed}).`);
}

runOp0026HardeningTests().catch((err) => {
  console.error('❌ Co-Ride Sync OP-CORIDE-0026 tests failed:', err);
  process.exit(1);
});

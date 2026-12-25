import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ScheduledSyncWindowCard,
  buildConsentSnapshotWithExchangeBridge,
  buildPrivateTripMutualExclusionTransition,
  buildTripSharedDiscountMatrixBinding,
  buildZeroSharedDiscountMatrix,
  createRiderAdRequest,
  createRiderAtomicReference,
  evaluateVehicleStateTransition,
  isAllowedCorideRole,
  isHealthMonitorCorideRole,
  publishCaptainAvailabilityAd,
  recordAutonomousMutualConsent,
  type CaptainPricingSnapshot,
} from '../contract';
import {
  SemiVirtualCorideStore,
  handleCreateReservationRequest,
  handleHealthRequest,
  type CorideSandboxRouteDeps,
} from '../server-contract';

const ROOT = process.cwd();
const CAPTAIN_A = '11111111-1111-4111-8111-111111111111';
const CAPTAIN_B = '22222222-2222-4222-8222-222222222222';
const RIDER_1 = '33333333-3333-4333-8333-333333333333';
const TRIP_ID = '44444444-4444-4444-8444-444444444444';
const ENABLED_ENV = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };

function makeDeps(role: string, userId = CAPTAIN_A): CorideSandboxRouteDeps {
  return {
    env: ENABLED_ENV,
    getClientIp: () => '127.0.0.1',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: userId, role } }),
  };
}

function makePricing(captainId: string): CaptainPricingSnapshot {
  return {
    captainId,
    perKmRate: 0.35,
    perMinuteRate: 0.05,
    minimumFare: 1.5,
    shortTripMaxMeters: 1500,
    optionalShareDiscountPercent: null,
    frozenAt: '2026-12-06T12:00:00.000Z',
    agreementVersion: 'v1',
  };
}

test('F3-Phase4 (1/6): RC-CORIDE-01 allows ADMIN/OWNER on /health while blocking them on booking routes', async () => {
  assert.equal(isHealthMonitorCorideRole('ADMIN'), true);
  assert.equal(isHealthMonitorCorideRole('OWNER'), true);
  assert.equal(isAllowedCorideRole('ADMIN'), false);

  const adminHealth = await handleHealthRequest(new Request('http://localhost/api/coride-sync/health'), makeDeps('ADMIN'));
  assert.equal(adminHealth.status, 200);
  const ownerHealth = await handleHealthRequest(new Request('http://localhost/api/coride-sync/health'), makeDeps('OWNER'));
  assert.equal(ownerHealth.status, 200);

  const adminReserve = await handleCreateReservationRequest(
    new Request('http://localhost/api/coride-sync/reservations', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'admin-forbidden-key-01' },
      body: JSON.stringify({ tripId: TRIP_ID, seatsRequested: 1 }),
    }),
    makeDeps('ADMIN'),
  );
  assert.equal(adminReserve.status, 403);
  assert.equal(adminReserve.body.reason, 'ROLE_FORBIDDEN');
});

test('F3-Phase4 (2/6): RC-CORIDE-02 blocks RESERVED captain as passenger & F3-04 clears activeTripId on release', async () => {
  const store = new SemiVirtualCorideStore();
  const tripA = store.createMasterTrip({
    id: TRIP_ID, captainId: CAPTAIN_A, originLat: 31.9539, originLng: 35.9106,
    destinationLat: 32.0156, destinationLng: 35.8729, polyline: 'poly', routeSource: 'OSRM',
    routeVersion: 'v1', distanceMeters: 8000, durationSeconds: 900, headingDegrees: 45,
    passengerSeatCapacity: 3, pricingSnapshot: makePricing(CAPTAIN_A),
  });
  store.setCaptainState({ captainId: CAPTAIN_B, vehicleState: 'RESERVED', activeTripId: null });

  const blockedReserve = await store.reserveSeatAtomic({
    callerId: CAPTAIN_B, tripId: tripA.id, passengerId: CAPTAIN_B, seatsRequested: 1,
    idempotencyKey: 'f3-reserved-cap-block-01',
    consentSnapshot: {
      explicitlyConsented: true, agreementVersion: 'v1', consentRecordedAt: '2026-12-06T12:00:00.000Z',
      baseFareBeforeDiscount: 1.5, passengerId: CAPTAIN_B, tripId: tripA.id,
    },
  });
  assert.equal(blockedReserve.ok, false);
  if (!blockedReserve.ok) assert.equal(blockedReserve.code, 'PASSENGER_IS_ACTIVE_CAPTAIN');

  const manualBlocked = store.commitManualJoinSeatAtomic({
    tripId: tripA.id, captainId: CAPTAIN_A, passengerId: CAPTAIN_B,
    passengerRequestId: 'req-cap-b', activatedAt: '2026-12-06T12:05:00.000Z', idempotencyKey: 'f3-manual-cap-b-01',
  });
  assert.equal(manualBlocked.ok, false);
  if (!manualBlocked.ok) assert.equal(manualBlocked.code, 'PASSENGER_IS_ACTIVE_CAPTAIN');

  const riderRes = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: tripA.id, passengerId: RIDER_1, seatsRequested: 1,
    idempotencyKey: 'f3-rider-res-01',
    consentSnapshot: {
      explicitlyConsented: true, agreementVersion: 'v1', consentRecordedAt: '2026-12-06T12:00:00.000Z',
      baseFareBeforeDiscount: 1.5, passengerId: RIDER_1, tripId: tripA.id,
    },
  });
  assert.equal(riderRes.ok, true);
  assert.equal(store.getCaptainState(CAPTAIN_A)?.activeTripId, tripA.id);

  if (riderRes.ok) {
    const rel = await store.releaseSeatAtomic({
      callerId: RIDER_1, reservationId: riderRes.reservationId, targetStage: 'CANCELLED', idempotencyKey: 'f3-rel-01',
    });
    assert.equal(rel.ok, true);
    assert.equal(store.getCaptainState(CAPTAIN_A)?.vehicleState, 'AVAILABLE');
    assert.equal(store.getCaptainState(CAPTAIN_A)?.activeTripId, null);
  }
});

test('F3-Phase4 (3/6): RC-CORIDE-04 blocks voluntary override while boarded passengers remain but keeps OP-CORIDE-0027 when 0', () => {
  const blockedOnboard = evaluateVehicleStateTransition({
    currentState: 'ON_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 1,
    remainingBoardedPassengers: 1, voluntaryCaptainOverride: true,
  });
  assert.equal(blockedOnboard.allowed, false);
  assert.equal(blockedOnboard.reason, 'BOARDED_PASSENGERS_MUST_DROPOFF_FIRST');

  const allowedZeroBoarded = evaluateVehicleStateTransition({
    currentState: 'OFFLINE_PRIVATE_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 1,
    remainingBoardedPassengers: 0, voluntaryCaptainOverride: true,
  });
  assert.equal(allowedZeroBoarded.allowed, true);
  assert.equal(allowedZeroBoarded.reason, 'CAPTAIN_VOLUNTARY_AD_STATUS_UPDATE');
});

test('F3-Phase4 (4/6): RC-CORIDE-03 & RC-CORIDE-06 exchange bridge unifies consent/atomic/matrix & private-trip exclusion', () => {
  const atomicRef = createRiderAtomicReference('RDR-ATOM-F3-01', 2);
  const ad = publishCaptainAvailabilityAd({
    captainId: CAPTAIN_A,
    origin: { lat: 31.9539, lng: 35.9106 },
    destination: { lat: 32.0156, lng: 35.8729 },
    declaredAvailableSeats: 3,
    pricingVenue: makePricing(CAPTAIN_A),
    publishedAt: '2026-12-06T12:00:00.000Z',
  });
  const req = createRiderAdRequest({
    riderId: RIDER_1,
    origin: { lat: 31.954, lng: 35.9107 },
    destination: { lat: 32.0155, lng: 35.873 },
    requestedSeats: 1,
    estimatedDistanceMeters: 8000,
    estimatedDurationSeconds: 900,
    riderAtomicId: atomicRef.riderAtomicId,
    riderAtomicSeq: atomicRef.atomicSeq,
    createdAt: '2026-12-06T12:01:00.000Z',
  });
  const mutual = recordAutonomousMutualConsent({
    ad,
    request: req,
    riderSelectedOffer: true,
    captainAcceptedRequest: true,
    recordedAt: '2026-12-06T12:02:00.000Z',
  });

  const bridged = buildConsentSnapshotWithExchangeBridge({
    tripId: TRIP_ID, passengerId: RIDER_1, agreementVersion: 'v1', baseFareBeforeDiscount: 1.5,
    consentRecord: mutual, atomicRef,
  });
  assert.equal(bridged.ok, true);
  if (bridged.ok) {
    assert.equal(bridged.riderAtomicId, atomicRef.riderAtomicId);
    assert.equal(bridged.riderAtomicSeq, 2);
    assert.equal(bridged.adExchangeConsentId, mutual.consentExchangeId);
    assert.equal(bridged.doctrine.platformCommissionPercent, 0);
  }

  const zeroMatrix = buildZeroSharedDiscountMatrix(3);
  const matrixBind = buildTripSharedDiscountMatrixBinding({
    passengerSeatCapacity: zeroMatrix.passengerSeatCapacity,
    cells: zeroMatrix.cells,
  });
  assert.equal(matrixBind.ok, true);

  const enterPrivate = buildPrivateTripMutualExclusionTransition({
    captainId: CAPTAIN_A, event: 'PRIVATE_TRIP_STARTED', currentCorideState: 'AVAILABLE',
    activeCorideReservationsCount: 0, remainingBoardedCoridePassengers: 0,
  });
  assert.equal(enterPrivate.allowed, true);
  if (enterPrivate.allowed) {
    assert.equal(enterPrivate.targetRpc, 'public.coride_set_captain_state_atomic');
    assert.equal(enterPrivate.rpcPayload.p_target_state, 'OFFLINE_PRIVATE_TRIP');
  }
});

test('F3-Phase4 (5/6): RC-CORIDE-05 separates server handlers from contract.ts & scopes ScheduledSyncWindowCard by viewerRole', () => {
  const contractSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/contract.ts'), 'utf8');
  assert.doesNotMatch(contractSrc, /coride-api-handlers/);
  assert.doesNotMatch(contractSrc, /handleHealthRequest|handleCreateReservationRequest/);

  const riderHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      clientFlag: 'true', serverFlag: 'true', minutesUntilDeparture: 75,
      riderConfirmed: false, captainLocked: false, viewerRole: 'RIDER',
    }),
  );
  assert.match(riderHtml, /تأكيد الراكب \(90–60 دقيقة\)/);
  assert.doesNotMatch(riderHtml, /قفل الكابتن وتثبيت الحجز/);

  const captainHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      clientFlag: 'true', serverFlag: 'true', minutesUntilDeparture: 40,
      riderConfirmed: true, captainLocked: false, viewerRole: 'CAPTAIN',
    }),
  );
  assert.match(captainHtml, /قفل الكابتن وتثبيت الحجز/);
  assert.doesNotMatch(captainHtml, /تأكيد الراكب \(90–60 دقيقة\)/);
});

test('F3-Phase4 (6/6): Static verification of b10.sql, b11.sql, and verify_coride_sync_b10_b11.sql', () => {
  const b10 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261206140000_coride_sync_hardening_b10.sql'), 'utf8');
  const b11 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261206150000_coride_sync_hardening_b11.sql'), 'utf8');
  const v1011 = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b10_b11.sql'), 'utf8');

  assert.match(b10, /coride_purge_expired_72h_records/);
  assert.match(b10, /audit_events_preserved/);
  assert.match(b10, /coride_reservations_captain_select/);
  assert.match(b10, /coride_trips_confirmed_passenger_select/);
  assert.match(b10, /active_trip_id = null/);
  assert.match(b10, /INVALID_LEG_TIMESTAMPS/);
  assert.match(b10, /coride_set_captain_state_atomic/);
  assert.match(b10, /coride_cancel_scheduled_pool_atomic/);

  assert.match(b11, /'RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP'/);
  assert.match(b11, /coride_create_trip_atomic/);
  assert.match(b11, /coride_transition_trip_status_atomic/);
  assert.match(b11, /rider_atomic_id/);
  assert.match(b11, /shared_discount_matrix/);

  assert.match(v1011, /^\s*begin;/im);
  assert.match(v1011, /^\s*rollback;\s*$/im);
});

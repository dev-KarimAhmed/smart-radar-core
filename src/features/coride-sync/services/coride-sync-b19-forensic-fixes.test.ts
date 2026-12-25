import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeCorideH3Cell } from './h3-spatial';
import { handleManualShortTripJoinRequest, type CorideSandboxRouteDeps } from './coride-api-handlers';
import {
  handleBoardingActionRequest,
  handleCreateTripRequest,
  handleTransitionTripStatusRequest,
} from './coride-lifecycle-handlers';
import { handleOsrmVerifyRequest } from './coride-osrm-verify-handler';
import { handleCaptainStateRequest, handleScheduledPoolActionRequest } from './coride-state-and-schedule-handlers';
import type { CorideTripRecord } from '../types';

const ROOT = process.cwd();
const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CAPTAIN_ID = '22222222-2222-4222-8222-222222222222';
const RIDER_ID = '33333333-3333-4333-8333-333333333333';
const TRIP_ID = '44444444-4444-4444-8444-444444444444';
const RES_ID = '55555555-5555-4555-8555-555555555555';
const POOL_ID = '66666666-6666-4666-8666-666666666666';

const ORIGIN_H3 = computeCorideH3Cell(31.9539, 35.9106);
const DEST_H3 = computeCorideH3Cell(32.012, 35.875);

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: { NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true', CORIDE_SYNC_ENABLED: 'true' },
    nowMs: Date.parse('2026-12-09T12:00:00.000Z'),
    getClientIp: () => '198.51.100.99',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_ID, role: 'CAPTAIN' } }),
    ...overrides,
  };
}

function makeReq(url: string, method: 'POST' | 'PATCH', body: unknown, idem = 'idem-p0-fix-0001'): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json', 'idempotency-key': idem },
    body: JSON.stringify(body),
  });
}

test('P0-1: SQL migrations b19/b20 & verify scripts eliminate route_polyline, restore seats on dropoff, re-merge b15_spatial+b17, close 72h purge gaps, and enforce captain ownership', () => {
  const b19 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261209100000_coride_sync_hardening_b19_sql_integrity.sql'), 'utf8');
  const b20 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261209110000_coride_sync_hardening_b20_spatial_purge_owner.sql'), 'utf8');
  const verifyB16 = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b16_manual_join.sql'), 'utf8');
  const verifyB19B20 = fs.readFileSync(path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b19_b20_forensic.sql'), 'utf8');

  // Bug #1: polyline replaces route_polyline
  assert.doesNotMatch(b19, /v_trip\.route_polyline/);
  assert.match(b19, /v_trip\.polyline/);
  assert.doesNotMatch(verifyB16, /\broute_polyline\b/);
  assert.match(verifyB16, /corridor_h3_cells,\s*polyline,\s*route_source/);

  // Bug #3: dropoff restores available_passenger_seats capped at passenger_seat_capacity
  assert.match(b19, /available_passenger_seats\s*=\s*least\(passenger_seat_capacity,\s*available_passenger_seats\s*\+\s*v_res\.seats_reserved\)/);
  assert.match(b19, /'seats_restored',\s*v_res\.seats_reserved/);

  // Bug #2: create_trip re-merges b15_spatial guards & route_signature with b17 minor units
  assert.match(b20, /INVALID_H3_CELL/);
  assert.match(b20, /EMPTY_CORRIDOR_H3_CELLS/);
  assert.match(b20, /CORRIDOR_H3_LIMIT_EXCEEDED/);
  assert.match(b20, /CORRIDOR_ENDPOINT_MISMATCH/);
  assert.match(b20, /route_signature/);
  assert.match(b20, /perKmRateMinor/);
  assert.match(b20, /VERBAL_OFF_SYSTEM/);

  // Bug #4: 72h purge includes CONFIRMED scheduled_pool & abandoned OPEN/DRAFT trips while preserving audit
  assert.match(b20, /t\.status in \('COMPLETED', 'CANCELLED', 'OPEN', 'DRAFT'\)/);
  assert.match(b20, /sp\.pool_status in \('EXPIRED', 'CANCELLED', 'CONFIRMED'\)/);
  assert.match(b20, /'audit_events_preserved',\s*true/);

  // Bug #5: 17-arg coride_upsert_leg_statement_atomic enforces p_captain_id ownership
  assert.match(b20, /p_captain_id uuid/);
  assert.match(b20, /if v_trip\.captain_id <> p_captain_id then return jsonb_build_object\('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'\)/);
  assert.match(verifyB19B20, /^\s*begin;/im);
  assert.match(verifyB19B20, /^\s*rollback;\s*$/im);
});

test('P0-2: headingDegrees === 360 is strictly rejected (< 360) on both POST /trips and POST /manual-join', async () => {
  const create360 = await handleCreateTripRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'POST', {
      originLat: 31.9539, originLng: 35.9106, destinationLat: 32.012, destinationLng: 35.875,
      originH3: ORIGIN_H3, destinationH3: DEST_H3, corridorH3Cells: [ORIGIN_H3, DEST_H3],
      polyline: 'poly_360', routeSource: 'OSRM', routeVersion: 'v1',
      distanceMeters: 7400, durationSeconds: 620, headingDegrees: 360,
      passengerSeatCapacity: 3,
      pricingSnapshot: {
        captainId: CAPTAIN_ID, perKmRate: 0.25, perMinuteRate: 0.05, minimumFare: 1.5,
        currencyCode: 'JOD', minorUnitsPerMajor: 1000, agreementVersion: 'v1', frozenAt: '2026-12-09T11:55:00.000Z',
      },
    }),
    makeDeps(),
  );
  assert.equal(create360.status, 400);
  assert.equal(create360.body.reason, 'INVALID_HEADING_DEGREES');

  const fakeTrip: CorideTripRecord = {
    id: TRIP_ID, captainId: CAPTAIN_ID, status: 'ACTIVE',
    route: {
      originLat: 31.9539, originLng: 35.9106, destinationLat: 32.012, destinationLng: 35.875,
      originH3: ORIGIN_H3, destinationH3: DEST_H3, corridorH3Cells: [ORIGIN_H3, DEST_H3],
      polyline: '31.9539,35.9106;32.012,35.875', source: 'OSRM', version: 'v1',
      distanceMeters: 7400, durationSeconds: 620, headingDegrees: 0,
    },
    passengerSeatCapacity: 3, availablePassengerSeats: 2,
    pricingSnapshot: {
      captainId: CAPTAIN_ID, perKmRate: 0.25, perMinuteRate: 0.05, minimumFare: 1.5,
      shortTripMaxMeters: 150, optionalShareDiscountPercent: 0,
      currencyCode: 'JOD', minorUnitsPerMajor: 1000, agreementVersion: 'v1', frozenAt: '2026-12-09T11:55:00.000Z',
    },
    isPrivateOffplatform: false, createdAt: '2026-12-09T11:55:00.000Z', updatedAt: '2026-12-09T11:55:00.000Z',
  };
  const manualJoin360 = await handleManualShortTripJoinRequest(
    makeReq('http://localhost/api/coride-sync/manual-join', 'POST', {
      tripId: TRIP_ID, passengerRequestId: 'req-360', passengerId: RIDER_ID,
      isMasterTripActive: true, hasMasterRouteReference: true,
      passengerLat: 31.9539, passengerLng: 35.9106, passengerH3: ORIGIN_H3,
      passengerHeadingDegrees: 360, distanceToMasterCorridorMeters: 20,
      directionAlignedWithoutReverse: true, passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true, activatedAt: '2026-12-09T12:00:00.000Z',
    }),
    makeDeps({ resolveTripForManualJoin: async () => fakeTrip }),
  );
  assert.equal(manualJoin360.status, 400);
  assert.equal(manualJoin360.body.reason, 'MISSING_OR_INVALID_PASSENGER_HEADING');
});

test('P0-3: PATCH /trips & POST /boarding enforce captain ownership (503/404/403) when bound', async () => {
  const unboundPatch = await handleTransitionTripStatusRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'ACTIVE' }),
    makeDeps({ requirePairwiseBlockCheck: true }),
  );
  assert.equal(unboundPatch.status, 503);
  assert.equal(unboundPatch.body.reason, 'CAPTAIN_OWNERSHIP_UNBOUND');

  const notFoundPatch = await handleTransitionTripStatusRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'ACTIVE' }),
    makeDeps({ resolveTripCaptainId: async () => null }),
  );
  assert.equal(notFoundPatch.status, 404);
  assert.equal(notFoundPatch.body.reason, 'TRIP_NOT_FOUND');

  const foreignBoard = await handleBoardingActionRequest(
    makeReq('http://localhost/api/coride-sync/boarding', 'POST', {
      action: 'BOARD_PASSENGER', tripId: TRIP_ID, reservationId: RES_ID,
      pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 32.012, dropoffLng: 35.875,
      legDistanceMeters: 5200, legDurationSeconds: 480, boardedAt: '2026-12-09T12:05:00.000Z',
    }),
    makeDeps({ resolveTripCaptainId: async () => OTHER_CAPTAIN_ID }),
  );
  assert.equal(foreignBoard.status, 403);
  assert.equal(foreignBoard.body.reason, 'UNAUTHORIZED_CAPTAIN');
});

test('P0-4: isKnownIdempotentReplay spares UID quota & isBlockedCaller/USER_BLOCKS_UNBOUND/ROLE_FORBIDDEN/RATE_LIMITED are unified across handlers', async () => {
  let uidConsumed = 0;
  const replayDeps = makeDeps({
    consumeRateLimit: (key) => {
      if (key.includes('-uid:')) uidConsumed += 1;
      return { allowed: true, retryAfterSeconds: 0 };
    },
    isKnownIdempotentReplay: () => true,
  });

  const replayPatch = await handleTransitionTripStatusRequest(
    makeReq('http://localhost/api/coride-sync/trips', 'PATCH', { tripId: TRIP_ID, targetStatus: 'ACTIVE' }),
    replayDeps,
  );
  assert.equal(replayPatch.status, 501);
  const replayState = await handleCaptainStateRequest(
    makeReq('http://localhost/api/coride-sync/captain-state', 'POST', {
      action: 'TRANSITION_STATE', currentState: 'AVAILABLE', targetState: 'RESERVED',
    }),
    replayDeps,
  );
  assert.equal(replayState.status, 501);
  assert.equal(uidConsumed, 0);

  // Blocked caller on captain-state & OSRM
  const blockedState = await handleCaptainStateRequest(
    makeReq('http://localhost/api/coride-sync/captain-state', 'POST', {
      action: 'TRANSITION_STATE', currentState: 'AVAILABLE', targetState: 'RESERVED',
    }),
    makeDeps({ isBlockedCaller: () => true }),
  );
  assert.equal(blockedState.status, 403);
  assert.equal(blockedState.body.reason, 'USER_BLOCKED');

  const osrmBody = {
    tripId: TRIP_ID, candidateId: 'cand-1',
    pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 32.012, dropoffLng: 35.875,
    pickupH3: ORIGIN_H3, dropoffH3: DEST_H3, requestedSeats: 1,
  };
  const osrmBlocked = await handleOsrmVerifyRequest(
    makeReq('http://localhost/api/coride-sync/osrm/verify', 'POST', osrmBody),
    makeDeps({ isBlockedCaller: () => true }),
  );
  assert.equal(osrmBlocked.status, 403);
  assert.equal(osrmBlocked.body.reason, 'USER_BLOCKED');

  // OSRM 503 USER_BLOCKS_UNBOUND & unified RATE_LIMITED
  const osrmUnbound = await handleOsrmVerifyRequest(
    makeReq('http://localhost/api/coride-sync/osrm/verify', 'POST', osrmBody),
    makeDeps({ requirePairwiseBlockCheck: true }),
  );
  assert.equal(osrmUnbound.status, 503);
  assert.equal(osrmUnbound.body.reason, 'USER_BLOCKS_UNBOUND');

  const osrmRateLimited = await handleOsrmVerifyRequest(
    makeReq('http://localhost/api/coride-sync/osrm/verify', 'POST', osrmBody),
    makeDeps({ consumeRateLimit: () => ({ allowed: false, retryAfterSeconds: 12 }) }),
  );
  assert.equal(osrmRateLimited.status, 429);
  assert.equal(osrmRateLimited.body.reason, 'RATE_LIMITED');

  // Unified ROLE_FORBIDDEN on scheduled-pool LOCK_CAPTAIN & ADVANCE_REMINDERS
  const riderLock = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'LOCK_CAPTAIN', poolId: POOL_ID, tripId: TRIP_ID, reservationId: RES_ID,
      minutesUntilDeparture: 40, riderConfirmed: true,
    }),
    makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: RIDER_ID, role: 'RIDER' } }) }),
  );
  assert.equal(riderLock.status, 403);
  assert.equal(riderLock.body.reason, 'ROLE_FORBIDDEN');

  const riderReminders = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', { action: 'ADVANCE_REMINDERS', batchLimit: 10 }),
    makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: RIDER_ID, role: 'RIDER' } }) }),
  );
  assert.equal(riderReminders.status, 403);
  assert.equal(riderReminders.body.reason, 'ROLE_FORBIDDEN');
});

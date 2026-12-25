import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  CORIDE_MAX_SEATS_SANITY_CAP,
  computeCorideH3Cell,
  containsForbiddenClientPricingKey,
  createRiderAdRequest,
  publishCaptainAvailabilityAd,
  validateStrictManualJoinPayload,
  validateStrictReservationPayload,
} from '../contract';
import {
  SemiVirtualCorideStore,
  handleCreateReservationRequest,
  handleHealthRequest,
  handleManualShortTripJoinRequest,
} from '../server-contract';

const CAPTAIN_UUID = '11111111-1111-4111-8111-111111111111';
const RIDER_UUID = '22222222-2222-4222-8222-222222222222';
const RIDER2_UUID = '33333333-3333-4333-8333-333333333333';
const TRIP_UUID = '44444444-4444-4444-8444-444444444444';

const ENABLED_ENV = {
  CORIDE_SYNC_ENABLED: 'true',
  NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true',
};

const basePricing = (captainId: string) => ({
  captainId,
  perKmRate: 0.3,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 0,
  agreementVersion: 'v-phase2',
  frozenAt: '2026-12-06T12:00:00.000Z',
});

const baseDeps = (role: 'captain' | 'rider', userId: string) => ({
  env: ENABLED_ENV,
  getClientIp: () => '198.51.100.10',
  consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
  verifyUser: async () => ({ status: 'ok' as const, user: { id: userId, role } }),
});

test('Phase2 (F2-01/C-01): health reports true binding status & liveDbBound fails closed with 503 when unbound', async () => {
  const healthUnbound = await handleHealthRequest(
    new Request('https://binkom.local/api/coride-sync/health'),
    baseDeps('rider', RIDER_UUID),
  );
  assert.equal(healthUnbound.status, 200);
  assert.equal(healthUnbound.body.userBlocksEnforcedOnLiveBinding, false);
  assert.equal(healthUnbound.body.authoritativeGeometryBound, false);

  const healthBound = await handleHealthRequest(
    new Request('https://binkom.local/api/coride-sync/health'),
    {
      ...baseDeps('rider', RIDER_UUID),
      isBlockedPair: () => false,
      resolveTripForManualJoin: () => null,
    },
  );
  assert.equal(healthBound.body.userBlocksEnforcedOnLiveBinding, true);
  assert.equal(healthBound.body.authoritativeGeometryBound, true);

  const reserveReq = () => new Request('https://binkom.local/api/coride-sync/reservations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-phase2-res-01' },
    body: JSON.stringify({
      tripId: TRIP_UUID,
      seatsRequested: 1,
      consentSnapshot: {
        explicitlyConsented: true,
        agreementVersion: 'v-phase2',
        consentRecordedAt: '2026-12-06T12:00:00.000Z',
        baseFareBeforeDiscount: 3.5,
        passengerId: RIDER_UUID,
        tripId: TRIP_UUID,
      },
    }),
  });

  const sandboxRes = await handleCreateReservationRequest(reserveReq(), baseDeps('rider', RIDER_UUID));
  assert.equal(sandboxRes.status, 501);

  const liveUnboundRes = await handleCreateReservationRequest(reserveReq(), {
    ...baseDeps('rider', RIDER_UUID),
    liveDbBound: true,
  });
  assert.equal(liveUnboundRes.status, 503);
  assert.equal(liveUnboundRes.body.reason, 'USER_BLOCKS_UNBOUND');

  const h3 = computeCorideH3Cell(31.9539, 35.9106);
  const manualReq = () => new Request('https://binkom.local/api/coride-sync/manual-join', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-phase2-mj-01' },
    body: JSON.stringify({
      tripId: TRIP_UUID,
      passengerId: RIDER_UUID,
      passengerRequestId: 'req-mj-1',
      isMasterTripActive: true,
      hasMasterRouteReference: true,
      passengerLat: 31.9539,
      passengerLng: 35.9106,
      passengerH3: h3,
      distanceToMasterCorridorMeters: 60,
      directionAlignedWithoutReverse: true,
      passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true,
      activatedAt: '2026-12-06T12:05:00.000Z',
    }),
  });

  const liveMjNoBlocks = await handleManualShortTripJoinRequest(manualReq(), {
    ...baseDeps('captain', CAPTAIN_UUID),
    liveDbBound: true,
  });
  assert.equal(liveMjNoBlocks.status, 503);
  assert.equal(liveMjNoBlocks.body.reason, 'USER_BLOCKS_UNBOUND');

  const liveMjNoGeo = await handleManualShortTripJoinRequest(manualReq(), {
    ...baseDeps('captain', CAPTAIN_UUID),
    liveDbBound: true,
    isBlockedPair: () => false,
  });
  assert.equal(liveMjNoGeo.status, 503);
  assert.equal(liveMjNoGeo.body.reason, 'MANUAL_JOIN_GEOMETRY_UNBOUND');
});

test('Phase2 (F2-02): containsForbiddenClientPricingKey blocks snake_case, kebab-case, and mixed-case variants', () => {
  assert.equal(containsForbiddenClientPricingKey({ discount_percent: 25 }), true);
  assert.equal(containsForbiddenClientPricingKey({ nested: { 'per-km-rate': 0.1 } }), true);
  assert.equal(containsForbiddenClientPricingKey({ DiscountPercent: 10 }), true);
  assert.equal(containsForbiddenClientPricingKey({ meta: { platform_fee: 1 } }), true);
  assert.equal(containsForbiddenClientPricingKey({ flags: { user_restriction_flag: true } }), true);
  assert.equal(containsForbiddenClientPricingKey({ flags: { 'shadowban-flag': true } }), true);

  const check = validateStrictReservationPayload({
    seatsRequested: 1,
    idempotencyKey: 'idem-phase2-snake-01',
    expectedPassengerId: RIDER_UUID,
    expectedTripId: TRIP_UUID,
    consentSnapshot: {
      explicitlyConsented: true,
      agreementVersion: 'v1',
      consentRecordedAt: '2026-12-06T12:00:00.000Z',
      baseFareBeforeDiscount: 3.5,
      passengerId: RIDER_UUID,
      tripId: TRIP_UUID,
      nested: { commission_percent: 5 },
    },
  });
  assert.equal(check.valid, false);
  assert.equal(check.errorCode, 'FORBIDDEN_CLIENT_PRICING_FIELD');
});

test('Phase2 (F2-04/F2-05/C-04/F2-07): strict passengerId UUID, cross-table idempotency conflict, and deep freeze', async () => {
  const h3 = computeCorideH3Cell(31.9539, 35.9106);
  const badUuid = validateStrictManualJoinPayload({
    idempotencyKey: 'idem-phase2-uuid-01',
    body: {
      tripId: TRIP_UUID,
      passengerId: 'not-a-valid-uuid',
      passengerRequestId: 'req-1',
      isMasterTripActive: true,
      hasMasterRouteReference: true,
      passengerLat: 31.9539,
      passengerLng: 35.9106,
      passengerH3: h3,
      distanceToMasterCorridorMeters: 50,
      directionAlignedWithoutReverse: true,
      passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true,
      activatedAt: '2026-12-06T12:00:00.000Z',
    },
  });
  assert.equal(badUuid.valid, false);
  assert.equal(badUuid.errorCode, 'INVALID_PASSENGER_ID');

  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    id: TRIP_UUID,
    captainId: CAPTAIN_UUID,
    status: 'ACTIVE',
    originLat: 31.9539,
    originLng: 35.9106,
    destinationLat: 31.995,
    destinationLng: 35.86,
    polyline: 'poly-p2',
    routeSource: 'osrm',
    routeVersion: '1',
    distanceMeters: 8000,
    durationSeconds: 900,
    headingDegrees: 310,
    passengerSeatCapacity: 3,
    pricingSnapshot: basePricing(CAPTAIN_UUID),
  });
  assert.equal(Object.isFrozen(trip.route), true);
  assert.ok(trip.route.corridorPoints && trip.route.corridorPoints.length > 0);
  assert.equal(Object.isFrozen(trip.route.corridorPoints), true);
  assert.equal(Object.isFrozen(trip.route.corridorPoints[0]), true);

  const fetched = store.getTrip(TRIP_UUID)!;
  assert.equal(Object.isFrozen(fetched.route), true);
  assert.equal(Object.isFrozen(fetched.route.corridorH3Cells), true);

  const audit = store.recordAuditEvent({
    actorId: CAPTAIN_UUID,
    actionType: 'PHASE2_TEST',
    entityType: 'coride_trip',
    entityId: TRIP_UUID,
    outcome: 'OK',
    payload: { nested: { marker: 'immutable' } },
  });
  assert.equal(Object.isFrozen(audit.payload), true);
  assert.equal(Object.isFrozen(audit.payload.nested as object), true);

  const res = await store.reserveSeatAtomic({
    tripId: TRIP_UUID,
    passengerId: RIDER_UUID,
    callerId: RIDER_UUID,
    seatsRequested: 1,
    idempotencyKey: 'shared-cross-table-key-01',
    consentSnapshot: {
      explicitlyConsented: true,
      agreementVersion: 'v-phase2',
      consentRecordedAt: '2026-12-06T12:00:00.000Z',
      baseFareBeforeDiscount: 3.5,
      passengerId: RIDER_UUID,
      tripId: TRIP_UUID,
    },
  });
  assert.equal(res.ok, true);

  const conflict = store.commitManualJoinSeatAtomic({
    tripId: TRIP_UUID,
    captainId: CAPTAIN_UUID,
    passengerId: RIDER2_UUID,
    passengerRequestId: 'req-conflict',
    activatedAt: '2026-12-06T12:05:00.000Z',
    idempotencyKey: 'shared-cross-table-key-01',
  });
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.equal(conflict.code, 'IDEMPOTENCY_KEY_CONFLICT');
});

test('Phase2 (F2-08): coride-ad-exchange enforces CORIDE_MAX_SEATS_SANITY_CAP (1..8)', () => {
  assert.throws(() =>
    publishCaptainAvailabilityAd({
      captainId: CAPTAIN_UUID,
      origin: { lat: 31.9539, lng: 35.9106 },
      destination: { lat: 31.995, lng: 35.86 },
      declaredAvailableSeats: CORIDE_MAX_SEATS_SANITY_CAP + 1,
      pricingVenue: basePricing(CAPTAIN_UUID),
    }),
  );
  assert.throws(() =>
    createRiderAdRequest({
      riderId: RIDER_UUID,
      origin: { lat: 31.9539, lng: 35.9106 },
      destination: { lat: 31.995, lng: 35.86 },
      requestedSeats: CORIDE_MAX_SEATS_SANITY_CAP + 1,
    }),
  );
});

test('Phase2 (F2-11 & b9.sql): UI hardening & Batch 9 migration structure verified under <= 350 line cap', () => {
  const root = process.cwd();
  const b9 = fs.readFileSync(path.join(root, 'supabase/migrations/20261206130000_coride_sync_hardening_b9.sql'), 'utf8');
  assert.match(b9, /coride_jsonb_has_forbidden_pricing_key/);
  assert.match(b9, /MISSING_PASSENGER_ID/);
  assert.match(b9, /IDEMPOTENCY_KEY_CONFLICT/);
  assert.match(b9, /grant execute on function public\.coride_jsonb_has_forbidden_pricing_key/);

  const boarding = fs.readFileSync(path.join(root, 'src/features/coride-sync/components/BoardingSequenceController.tsx'), 'utf8');
  assert.match(boarding, /Promise\.resolve\(onStartPassengerTrip\?\./);
  assert.match(boarding, /\.finally\(\(\) => \{ if \(inFlightActionRef\.current === actionKey\) inFlightActionRef\.current = null; \}\)/);

  const manualBtn = fs.readFileSync(path.join(root, 'src/features/coride-sync/components/ManualShortTripJoinButton.tsx'), 'utf8');
  assert.match(manualBtn, /Promise\.resolve\(onActivateManualJoin\?\./);

  const accordion = fs.readFileSync(path.join(root, 'src/features/coride-sync/components/SharedRideDiscountAccordion.tsx'), 'utf8');
  assert.match(accordion, /useEffect\(\(\) => \{\s*setCustomCells/);

  const modal = fs.readFileSync(path.join(root, 'src/features/coride-sync/components/TripModeSelectorModal.tsx'), 'utf8');
  assert.match(modal, /const configuredCap =/);
});

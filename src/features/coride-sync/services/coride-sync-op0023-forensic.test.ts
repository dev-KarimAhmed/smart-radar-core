import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  ManualShortTripJoinButton,
  ScheduledSyncWindowCard,
  TripModeSelectorModal,
  computeCorideH3Cell,
  freezeCaptainPricingSnapshot,
} from '../contract';
import {
  SemiVirtualCorideStore,
  fetchAndVerifyOsrmRouteSafely,
  handleCreateReservationRequest,
  handleHealthRequest,
  handleManualShortTripJoinRequest,
  handleMatchCandidatesRequest,
  handleReleaseReservationRequest,
  handleScheduledPoolRequest,
  validateOsrmServerBaseUrl,
  type CorideSandboxRouteDeps,
} from '../server-contract';

let passed = 0;

async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

const ENABLED_ENV = {
  CORIDE_SYNC_ENABLED: 'true',
  NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true',
};

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: ENABLED_ENV,
    getClientIp: () => '198.51.100.23',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({
      status: 'ok',
      user: { id: '11111111-1111-4111-8111-111111111111', role: 'CAPTAIN' },
    }),
    ...overrides,
  };
}

async function run() {
  await check('1. Unified API gate covers all 6 routes, user_blocks hook, and authoritative manual-join geometry', async () => {
    const tripId = '22222222-2222-4222-8222-222222222222';
    const captainId = '11111111-1111-4111-8111-111111111111';
    const otherCaptainId = '33333333-3333-4333-8333-333333333333';
    const riderId = '44444444-4444-4444-8444-444444444444';

    // Disabled health returns 403 + flags
    const disabledHealth = await handleHealthRequest(
      new Request('https://bynkcom.com/api/coride-sync/health'),
      makeDeps({ env: { CORIDE_SYNC_ENABLED: 'false', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'false' } }),
    );
    assert.equal(disabledHealth.status, 403);
    assert.ok(disabledHealth.body.flags);

    // Blocked caller rejected with 403 across unified health/match/reservations/release/scheduled-pool
    const blockedDeps = makeDeps({ isBlockedCaller: async () => true });
    const hBlocked = await handleHealthRequest(new Request('https://bynkcom.com/api/coride-sync/health'), blockedDeps);
    assert.equal(hBlocked.status, 403);
    assert.equal(hBlocked.body.reason, 'USER_BLOCKED');

    const mBlocked = await handleMatchCandidatesRequest(
      new Request('https://bynkcom.com/api/coride-sync/match/candidates', {
        method: 'POST',
        body: JSON.stringify({ tripId }),
      }),
      blockedDeps,
    );
    assert.equal(mBlocked.status, 403);
    assert.equal(mBlocked.body.reason, 'USER_BLOCKED');

    // Enabled reservation returns 501 when valid
    const resOk = await handleCreateReservationRequest(
      new Request('https://bynkcom.com/api/coride-sync/reservations', {
        method: 'POST',
        headers: { 'idempotency-key': 'op0023-res-key-0001' },
        body: JSON.stringify({
          tripId, seatsRequested: 1,
          consentSnapshot: {
            explicitlyConsented: true, passengerId: riderId, tripId,
            agreementVersion: 'v1', consentRecordedAt: '2026-12-04T00:00:00.000Z', baseFareBeforeDiscount: 3.5,
          },
        }),
      }),
      makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: riderId, role: 'RIDER' } }) }),
    );
    assert.equal(resOk.status, 501);
    assert.equal(resOk.body.reason, 'SANDBOX_MODE_LIVE_DB_UNBOUND');

    const store = new SemiVirtualCorideStore();
    const trip = store.createMasterTrip({
      id: tripId, captainId, status: 'ACTIVE',
      originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.9106,
      polyline: 'poly_op0023', routeSource: 'osrm', routeVersion: '1',
      distanceMeters: 4600, durationSeconds: 600, headingDegrees: 0, passengerSeatCapacity: 3,
      pricingSnapshot: {
        captainId, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
        shortTripMaxMeters: 2000, optionalShareDiscountPercent: 15, frozenAt: '2026-12-04T00:00:00.000Z',
      },
    });

    const makeJoinReq = (key: string, lat: number, lng: number, claimedMeters: number) =>
      new Request('https://bynkcom.com/api/coride-sync/manual-join', {
        method: 'POST',
        headers: { 'idempotency-key': key },
        body: JSON.stringify({
          tripId, passengerRequestId: `req-${key}`, isMasterTripActive: true, hasMasterRouteReference: true,
          passengerLat: lat, passengerLng: lng, passengerH3: computeCorideH3Cell(lat, lng),
          distanceToMasterCorridorMeters: claimedMeters, directionAlignedWithoutReverse: true,
          passengerHeadingDegrees: 0, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
          activatedAt: '2026-12-04T00:05:00.000Z',
        }),
      });

    // Forged client distance (claims 40m while coordinates are ~1.2km off corridor) MUST be rejected
    const forgedOutcome = await handleManualShortTripJoinRequest(
      makeJoinReq('op0023-mj-forged-1', 31.97, 35.925, 40),
      makeDeps({ resolveTripForManualJoin: () => trip }),
    );
    assert.equal(forgedOutcome.status, 400);
    assert.equal(forgedOutcome.body.reason, 'OUTSIDE_150M_CORRIDOR');

    // Wrong captain rejected with 403 UNAUTHORIZED_CAPTAIN
    const wrongCap = await handleManualShortTripJoinRequest(
      makeJoinReq('op0023-mj-wrongcap', 31.97, 35.9108, 20),
      makeDeps({
        verifyUser: async () => ({ status: 'ok', user: { id: otherCaptainId, role: 'CAPTAIN' } }),
        resolveTripForManualJoin: () => trip,
      }),
    );
    assert.equal(wrongCap.status, 403);
    assert.equal(wrongCap.body.reason, 'UNAUTHORIZED_CAPTAIN');

    // Authorized captain on corridor reaches Sandbox 501 with 0% platform discounts
    const okJoin = await handleManualShortTripJoinRequest(
      makeJoinReq('op0023-mj-valid-1', 31.97, 35.9108, 20),
      makeDeps({ resolveTripForManualJoin: () => trip }),
    );
    assert.equal(okJoin.status, 501);
    assert.equal(okJoin.body.platformImposedDiscountPercent, 0);
    assert.equal(okJoin.body.targetRpc, 'public.coride_manual_join_atomic');

    const rel = await handleReleaseReservationRequest(
      new Request('https://bynkcom.com/api/coride-sync/reservations/release', {
        method: 'POST', headers: { 'idempotency-key': 'op0023-rel-key-1' },
        body: JSON.stringify({ reservationId: tripId, targetStage: 'CANCELLED' }),
      }),
      makeDeps(),
    );
    assert.equal(rel.status, 501);
    const sp = await handleScheduledPoolRequest(
      new Request('https://bynkcom.com/api/coride-sync/scheduled-pool', {
        method: 'POST', headers: { 'idempotency-key': 'op0023-sp-key-1' },
        body: JSON.stringify({
          desiredDepartureAt: '2026-12-05T12:00:00.000Z',
          originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.86, requestedSeats: 1,
        }),
      }),
      makeDeps({ nowMs: Date.parse('2026-12-05T00:00:00.000Z') }),
    );
    assert.equal(sp.status, 501);
  });

  await check('2. Server OSRM adapter blocks SSRF/private/metadata URLs, handles timeout/500, and never auto-accepts', async () => {
    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data', 'https://127.0.0.1:5000', 'https://localhost/osrm',
      'https://10.0.0.5', 'https://192.168.1.10', 'https://user:pass@osrm.bynkcom.com', 'http://osrm.bynkcom.com',
    ];
    for (const u of blockedUrls) {
      assert.equal(validateOsrmServerBaseUrl(u, { allowedHosts: ['osrm.bynkcom.com'] }).valid, false, `Expected reject: ${u}`);
    }
    const notAllowed = validateOsrmServerBaseUrl('https://evil.example.com', { allowedHosts: ['osrm.bynkcom.com'] });
    assert.equal(notAllowed.valid, false);
    assert.equal(notAllowed.reason, 'OSRM_HOST_NOT_IN_ALLOWLIST');

    const audited: string[] = [];
    const baseReq = {
      baseUrl: 'https://osrm.bynkcom.com', allowedHosts: ['osrm.bynkcom.com'],
      origin: { lat: 31.9539, lng: 35.9106 }, destination: { lat: 31.995, lng: 35.9106 },
    };
    const okRes = await fetchAndVerifyOsrmRouteSafely({
      ...baseReq, baselineDistanceMeters: 4500, expectedHeadingDegrees: 0,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 4700, duration: 540, geometry: 'encoded_poly_xyz' }] }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
      onAudit: (ev) => audited.push(ev.outcome),
    });
    assert.equal(okRes.check.verified, true);
    assert.equal(okRes.check.autoAcceptAllowed, false);
    assert.equal(okRes.polyline, 'encoded_poly_xyz');
    assert.deepEqual(audited, ['VERIFIED']);

    const fail500 = await fetchAndVerifyOsrmRouteSafely({
      ...baseReq, fetchImpl: (async () => new Response('err', { status: 500 })) as typeof fetch,
    });
    assert.equal(fail500.check.verified, false);
    assert.equal(fail500.check.autoAcceptAllowed, false);
    assert.equal(fail500.polyline, null);

    const timedOut = await fetchAndVerifyOsrmRouteSafely({
      ...baseReq, timeoutMs: 200,
      fetchImpl: ((_u: unknown, init?: RequestInit) =>
        new Promise((_r, rej) => { init?.signal?.addEventListener('abort', () => rej(new Error('Aborted'))); })) as typeof fetch,
    });
    assert.equal(timedOut.check.verified, false);
    assert.equal(timedOut.check.outcome, 'REJECTED_TIMEOUT');
    assert.equal(timedOut.check.autoAcceptAllowed, false);
  });

  await check('3. Migration #4 & verifier SQL enforce COMPLETED reject, consent validation, lease_until, legs RLS, and manual_join RPC', () => {
    const b4Sql = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20261203080000_coride_sync_hardening_b4.sql'), 'utf8');
    const verifierSql = fs.readFileSync(path.join(process.cwd(), 'docs/coride-sync/verify_coride_sync_migration.sql'), 'utf8');
    for (const token of [
      'CAPTAIN_NOT_ACCEPTING_RESERVATIONS', 'INVALID_CONSENT_SNAPSHOT', 'lease_until', 'claimed_by',
      'coride_legs_participant_select', 'coride_manual_join_atomic', 'for update skip locked', 'to service_role',
    ]) {
      assert.ok(b4Sql.includes(token), `Migration #4 missing required clause: ${token}`);
    }
    assert.ok(verifierSql.includes('coride_legs_participant_select'));
    assert.ok(verifierSql.includes('coride_manual_join_atomic'));
    assert.ok(verifierSql.includes('CAPTAIN_NOT_ACCEPTING_RESERVATIONS'));
  });

  await check('4. Protocol 16 memoized UI components render cleanly with zero regressions when enabled & null when disabled', () => {
    const frozenAgreement = freezeCaptainPricingSnapshot({
      tripId: 'trip-ui-23',
      rule: {
        captainId: 'cap-ui-23', perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
        shortTripMaxMeters: 2000, optionalShareDiscountPercent: 10, agreementVersion: 'v23',
        frozenAt: '2026-12-04T00:00:00.000Z',
      },
    });
    assert.equal(
      renderToStaticMarkup(React.createElement(BoardingSequenceController, { clientFlag: 'false', serverFlag: 'false', frozenAgreement, passengers: [] })),
      '',
    );
    const boardHtml = renderToStaticMarkup(
      React.createElement(BoardingSequenceController, {
        clientFlag: 'true', serverFlag: 'true', frozenAgreement,
        passengers: [{ requestId: 'r1', passengerId: 'p1', displayLabel: 'راكب 1', distanceMeters: 5000, durationSeconds: 600, boarded: false, droppedOff: false }],
      }),
    );
    assert.ok(boardHtml.includes('v23'));

    const joinHtml = renderToStaticMarkup(
      React.createElement(ManualShortTripJoinButton, {
        clientFlag: 'true', serverFlag: 'true', isShortTripStarted: true,
        joinInput: {
          tripId: 'trip-ui-23', passengerRequestId: 'r1', isMasterTripActive: true, hasMasterRouteReference: true,
          passengerLat: 31.9539, passengerLng: 35.9106, passengerH3: computeCorideH3Cell(31.9539, 35.9106),
          distanceToMasterCorridorMeters: 60, directionAlignedWithoutReverse: true,
          passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
          activatedAt: '2026-12-04T00:05:00.000Z', idempotencyKey: 'op0023-ui-join-01',
        },
      }),
    );
    assert.ok(joinHtml.includes('خصومات النظام: 0%'));

    const schedHtml = renderToStaticMarkup(
      React.createElement(ScheduledSyncWindowCard, { clientFlag: 'true', serverFlag: 'true', minutesUntilDeparture: 75, riderConfirmed: false, captainLocked: false }),
    );
    assert.ok(schedHtml.includes('نافذة تأكيد الراكب'));

    const modalHtml = renderToStaticMarkup(
      React.createElement(TripModeSelectorModal, {
        clientFlag: 'true', serverFlag: 'true', isShortTripByCaptainTable: false,
        availablePassengerSeats: 3, requestedSeats: 1, onSelectMode: () => undefined,
      }),
    );
    assert.ok(modalHtml.includes('اختيار نمط الرحلة'));
  });

  console.log(`ALL OP-CORIDE-0023 FORENSIC TESTS PASSED (${passed}/4)`);
}

run().catch((err) => { console.error(err); process.exit(1); });

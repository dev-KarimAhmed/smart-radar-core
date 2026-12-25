import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  CorideSovereignStatementCard,
  buildReconciledSovereignStatement,
  buildZeroSharedDiscountMatrix,
  calculateSharedDistanceSegmentFare,
  calculateUnifiedLegFareBreakdown,
  formatMinorCurrencyArabic,
  formatStatementTextSummaryArabic,
  resolveCurrencyFormatConfig,
  validateAndFreezeCaptainPricingSnapshot,
  validateAndFreezeSharedDiscountMatrix,
} from '../contract';
import { SemiVirtualCorideStore, handleStatementRequest } from '../server-contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_1 = '22222222-2222-4222-8222-222222222222';
const RIDER_2 = '33333333-3333-4333-8333-333333333333';
const ADMIN_ID = '44444444-4444-4444-8444-444444444444';
const TRIP_ID = '55555555-5555-4555-8555-555555555555';

function makeTripInput(overrides: Partial<Parameters<SemiVirtualCorideStore['createMasterTrip']>[0]> = {}) {
  return {
    id: TRIP_ID, captainId: CAPTAIN_ID, originLat: 31.9539, originLng: 35.9106, destinationLat: 32.01, destinationLng: 35.95,
    polyline: 'coride_poly_f5', routeSource: 'osrm-self-hosted', routeVersion: 'v1', distanceMeters: 8000, durationSeconds: 720,
    headingDegrees: 35, passengerSeatCapacity: 4,
    pricingSnapshot: {
      captainId: CAPTAIN_ID, perKmRate: 0.4, perMinuteRate: 0.06, minimumFare: 2.0, shortTripMaxMeters: 1500,
      optionalShareDiscountPercent: 20, frozenAt: '2026-12-08T08:00:00.000Z', agreementVersion: 'f5-v1',
      currencyCode: 'JOD', minorUnitsPerMajor: 1000 as const,
    },
    ...overrides,
  };
}

test('Phase6 F5-02: Unified segment fare engine reconciles Engine A (perKm+perMin) and Engine B (S×S matrix) in exact minor units', () => {
  const zeroMatrix = buildZeroSharedDiscountMatrix(4);
  const editable = zeroMatrix.cells.map((r) => [...r]);
  editable[0][1] = 25;
  const matrix = validateAndFreezeSharedDiscountMatrix(editable, 4);

  const unified = calculateUnifiedLegFareBreakdown({
    soloDistanceMeters: 3000, sharedDistanceMeters: 4000, soloDurationSeconds: 300, sharedDurationSeconds: 420,
    pricingRule: { perKmRate: 0.4, perMinuteRate: 0.06, minimumFare: 2.0, optionalShareDiscountPercent: 10, currencyCode: 'JOD', minorUnitsPerMajor: 1000 },
    sharedDiscountMatrix: matrix, riderOrderIndex: 1, concurrentRidersCount: 2,
  });
  const engineB = calculateSharedDistanceSegmentFare({
    soloDistanceMeters: 3000, sharedDistanceMeters: 4000, soloDurationSeconds: 300, sharedDurationSeconds: 420,
    perKmRate: 0.4, perMinuteRate: 0.06, minimumFare: 2.0, matrix, riderOrderIndex: 1, concurrentRidersCount: 2, minorUnitsPerMajor: 1000,
  });

  assert.equal(unified.soloSegmentMinor, 1500);
  assert.equal(unified.sharedBaseMinor, 2020);
  assert.equal(unified.baseFareMinor, 3520);
  assert.equal(unified.appliedDiscountPercent, 25);
  assert.equal(unified.discountSource, 'MATRIX_SXS');
  assert.equal(unified.finalFareMinor, 3015);
  assert.equal(unified.discountSavingsMinor, 505);
  assert.equal(unified.finalFareMajor, engineB.totalPassengerFare);
  assert.equal(unified.platformCommissionMinor, 0);
  assert.equal(unified.platformPenaltyMinor, 0);
  assert.equal(unified.platformImposedDiscountPercent, 0);

  const scalar = calculateUnifiedLegFareBreakdown({
    soloDistanceMeters: 1000, sharedDistanceMeters: 4000,
    pricingRule: { perKmRate: 0.5, perMinuteRate: 0, minimumFare: 1.0, optionalShareDiscountPercent: 20 },
  });
  assert.equal(scalar.discountSource, 'SCALAR_OPTIONAL');
  assert.equal(scalar.finalFareMinor, 2100);
});

test('Phase6 F5-03: Multi-currency validation & Arabic formatting enforce ISO-4217 and 100/1000 scales', () => {
  const sarSnap = validateAndFreezeCaptainPricingSnapshot(
    { ...makeTripInput().pricingSnapshot, currencyCode: ' sar ', minorUnitsPerMajor: 100 },
    CAPTAIN_ID,
  );
  assert.equal(sarSnap.currencyCode, 'SAR');
  assert.equal(sarSnap.minorUnitsPerMajor, 100);
  assert.equal(formatMinorCurrencyArabic(2500, 'JOD', 1000), '2.500 د.أ');
  assert.equal(formatMinorCurrencyArabic(1250, 'SAR', 100), '12.50 ر.س');
  assert.equal(resolveCurrencyFormatConfig(undefined, undefined).symbolAr, 'د.أ');

  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...makeTripInput().pricingSnapshot, currencyCode: 'JOD1' }, CAPTAIN_ID), /INVALID_CURRENCY_CODE/);
  assert.throws(() => validateAndFreezeCaptainPricingSnapshot({ ...makeTripInput().pricingSnapshot, minorUnitsPerMajor: 50 as 100 }, CAPTAIN_ID), /INVALID_MINOR_UNITS_PER_MAJOR/);
});

test('Phase6 F5-01/F5-07/F5-08: SemiVirtualCorideStore enforces minimumFare floor, settles legs, and reconciles scoped statements', async () => {
  const store = new SemiVirtualCorideStore();
  store.createMasterTrip(makeTripInput());

  const belowMin = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: TRIP_ID, passengerId: RIDER_1, seatsRequested: 1, idempotencyKey: 'idem-f5-below-min-001',
    consentSnapshot: { explicitlyConsented: true, passengerId: RIDER_1, tripId: TRIP_ID, agreementVersion: 'f5-v1', consentRecordedAt: '2026-12-08T08:05:00.000Z', baseFareBeforeDiscount: 1.25 },
  });
  assert.deepEqual(belowMin, { ok: false, code: 'INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM' });

  const res1 = await store.reserveSeatAtomic({
    callerId: RIDER_1, tripId: TRIP_ID, passengerId: RIDER_1, seatsRequested: 1, idempotencyKey: 'idem-f5-valid-r1',
    consentSnapshot: { explicitlyConsented: true, passengerId: RIDER_1, tripId: TRIP_ID, agreementVersion: 'f5-v1', consentRecordedAt: '2026-12-08T08:06:00.000Z', baseFareBeforeDiscount: 3.5, riderAtomicId: 'ATM-R1', riderAtomicSeq: 1 },
  });
  assert.equal(res1.ok, true);
  if (!res1.ok) return;

  const res2 = await store.reserveSeatAtomic({
    callerId: RIDER_2, tripId: TRIP_ID, passengerId: RIDER_2, seatsRequested: 1, idempotencyKey: 'idem-f5-valid-r2',
    consentSnapshot: { explicitlyConsented: true, passengerId: RIDER_2, tripId: TRIP_ID, agreementVersion: 'f5-v1', consentRecordedAt: '2026-12-08T08:07:00.000Z', baseFareBeforeDiscount: 2.5 },
  });
  assert.equal(res2.ok, true);
  if (!res2.ok) return;

  const nowMs = Date.parse('2026-12-08T10:00:00.000Z');
  const s1 = store.recordSettledLegStatement({
    tripId: TRIP_ID, reservationId: res1.reservationId, passengerId: RIDER_1,
    soloDistanceMeters: 2000, sharedDistanceMeters: 4000, soloDurationSeconds: 180, sharedDurationSeconds: 360, settledAt: '2026-12-08T09:15:00.000Z',
  });
  const s2 = store.recordSettledLegStatement({
    tripId: TRIP_ID, reservationId: res2.reservationId, passengerId: RIDER_2,
    soloDistanceMeters: 1000, sharedDistanceMeters: 3000, settledAt: '2026-12-08T09:30:00.000Z',
  });
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  if (!s1.ok || !s2.ok) return;

  const captainStmt = store.getParticipantStatement({ actorId: CAPTAIN_ID, actorRole: 'CAPTAIN', nowMs });
  assert.equal(captainStmt.viewerRole, 'CAPTAIN');
  assert.equal(captainStmt.totalLegsCount, 2);
  assert.equal(captainStmt.reconciled, true);
  assert.equal(captainStmt.totalSettledMinor, s1.breakdown.finalFareMinor + s2.breakdown.finalFareMinor);
  assert.equal(captainStmt.entries[1].runningTotalMinor, captainStmt.totalSettledMinor);
  assert.equal(captainStmt.entries[0].riderAtomicRefLabel, 'ATM-R1#1');
  assert.equal(captainStmt.platformCommissionTotalMinor, 0);
  assert.equal(captainStmt.subjectTo72hPurge, true);
  assert.equal(captainStmt.piiStripped, true);
  assert.match(captainStmt.reconciliationDigest, /^STMT-[0-9A-F]{16}$/);

  const rider1Stmt = store.getParticipantStatement({ actorId: RIDER_1, actorRole: 'RIDER', nowMs });
  assert.equal(rider1Stmt.viewerRole, 'RIDER');
  assert.equal(rider1Stmt.totalLegsCount, 1);
  assert.equal(rider1Stmt.totalSettledMinor, s1.breakdown.finalFareMinor);

  const adminStmt = store.getParticipantStatement({ actorId: ADMIN_ID, actorRole: 'ADMIN', nowMs });
  assert.equal(adminStmt.viewerRole, 'AUDIT_SUMMARY');
  assert.equal(adminStmt.totalLegsCount, 2);

  const expiredStmt = store.getParticipantStatement({ actorId: CAPTAIN_ID, actorRole: 'CAPTAIN', nowMs: nowMs + 73 * 3_600_000 });
  assert.equal(expiredStmt.totalLegsCount, 0);

  const textSummary = formatStatementTextSummaryArabic(captainStmt);
  assert.match(textSummary, /عمولة الشبكة: 0%/);
  assert.match(textSummary, new RegExp(captainStmt.reconciliationDigest));
  assert.ok(store.getAuditEvents().some((e) => e.actionType === 'UPSERT_LEG_STATEMENT_ATOMIC'));
});

test('Phase6 F5-04/RC-F5-03: GET /api/coride-sync/statement enforces Dual Fail-Closed, role scope, query bounds, and 501 sandbox', async () => {
  const baseDeps = {
    env: { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' },
    getClientIp: () => '127.0.0.1',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok' as const, user: { id: RIDER_1, role: 'RIDER' } }),
  };

  const disabled = await handleStatementRequest(new Request('http://localhost/api/coride-sync/statement'), { ...baseDeps, env: { CORIDE_SYNC_ENABLED: 'false', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'false' } });
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.reason, 'CORIDE_SYNC_DISABLED');

  const unauth = await handleStatementRequest(new Request('http://localhost/api/coride-sync/statement'), { ...baseDeps, verifyUser: async () => ({ status: 'unauthenticated' as const }) });
  assert.equal(unauth.status, 401);

  const badTrip = await handleStatementRequest(new Request('http://localhost/api/coride-sync/statement?tripId=not-a-uuid'), baseDeps);
  assert.equal(badTrip.status, 400);
  assert.equal(badTrip.body.reason, 'INVALID_TRIP_ID');

  const badLimit = await handleStatementRequest(new Request('http://localhost/api/coride-sync/statement?limit=99'), baseDeps);
  assert.equal(badLimit.status, 400);
  assert.equal(badLimit.body.reason, 'INVALID_STATEMENT_LIMIT');

  for (const role of ['RIDER', 'DRIVER', 'ADMIN', 'OWNER'] as const) {
    const res = await handleStatementRequest(
      new Request(`http://localhost/api/coride-sync/statement?tripId=${TRIP_ID}&limit=25`),
      { ...baseDeps, verifyUser: async () => ({ status: 'ok' as const, user: { id: CAPTAIN_ID, role } }) },
    );
    assert.equal(res.status, 501);
    assert.equal(res.body.targetRpc, 'public.coride_get_participant_statement_atomic');
    assert.equal(res.body.subjectTo72hPurge, true);
    assert.equal(res.body.piiStripped, true);
    assert.equal(res.body.platformCommissionPercent, 0);
  }
});

test('Phase6 RC-F5-01/RC-F5-04: CorideSovereignStatementCard is Dual Fail-Closed & BoardingSequenceController formats dynamic currency', () => {
  const legs = [{
    legId: 'leg-1', tripId: TRIP_ID, reservationId: 'res-1', riderAtomicRefLabel: 'ATM-1#1', agreementVersion: 'f5-v1',
    settledAt: '2026-12-08T09:10:00.000Z', soloDistanceMeters: 2000, sharedDistanceMeters: 3000,
    baseFareMinor: 2500, appliedDiscountPercent: 20, finalFareMinor: 2100, currencyCode: 'SAR', minorUnitsPerMajor: 100 as const,
  }];
  const expected = buildReconciledSovereignStatement({
    viewerRole: 'CAPTAIN', legs, currencyCode: 'SAR', minorUnitsPerMajor: 100, generatedAt: '2026-12-08T10:00:00.000Z',
  });

  const closedHtml = renderToStaticMarkup(
    React.createElement(CorideSovereignStatementCard, { clientFlag: false, serverFlag: true, viewerRole: 'CAPTAIN', legs, currencyCode: 'SAR', minorUnitsPerMajor: 100, generatedAt: '2026-12-08T10:00:00.000Z' }),
  );
  assert.equal(closedHtml, '');

  const openHtml = renderToStaticMarkup(
    React.createElement(CorideSovereignStatementCard, { clientFlag: true, serverFlag: true, viewerRole: 'CAPTAIN', legs, currencyCode: 'SAR', minorUnitsPerMajor: 100, generatedAt: '2026-12-08T10:00:00.000Z' }),
  );
  assert.match(openHtml, /كشف الحساب المرجعي لمقاطع المزامنة \(الكابتن\)/);
  assert.match(openHtml, /مطابق تاريخياً 100%/);
  assert.match(openHtml, /21\.00 ر\.س/);
  assert.match(openHtml, /0%/);
  assert.match(openHtml, new RegExp(expected.reconciliationDigest));

  const boardingHtml = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      clientFlag: true, serverFlag: true,
      frozenAgreement: {
        agreementId: 'ag-sar', tripId: TRIP_ID, frozenAt: '2026-12-08T08:00:00.000Z', immutable: true,
        platformImposedDiscountPercent: 0, platformImposedPenaltyAmount: 0,
        rule: { captainId: CAPTAIN_ID, perKmRate: 1.5, perMinuteRate: 0.1, minimumFare: 10, shortTripMaxMeters: null, optionalShareDiscountPercent: 10, frozenAt: '2026-12-08T08:00:00.000Z', agreementVersion: 'sar-v1', currencyCode: 'SAR', minorUnitsPerMajor: 100 },
      },
      passengers: [{ requestId: 'req-sar-1', passengerId: RIDER_1, displayLabel: 'راكب 1', distanceMeters: 5000, durationSeconds: 300, boarded: true, droppedOff: false }],
    }),
  );
  assert.match(boardingHtml, /ر\.س/);
  assert.doesNotMatch(boardingHtml, /د\.أ/);
});

test('Phase6 SQL Static Audit: b14.sql and verify_coride_sync_b14.sql enforce security, ROLLBACK, and 0% neutrality', () => {
  const root = process.cwd();
  const b14 = fs.readFileSync(path.join(root, 'supabase/migrations/20261208100000_coride_sync_hardening_b14.sql'), 'utf8');
  const verifier = fs.readFileSync(path.join(root, 'docs/coride-sync/verify_coride_sync_b14.sql'), 'utf8');

  assert.match(b14, /coride_legs_statement_metrics_valid/);
  assert.match(b14, /coride_compute_leg_fare_minor/);
  assert.match(b14, /coride_upsert_leg_statement_atomic/);
  assert.match(b14, /coride_get_participant_statement_atomic/);
  assert.match(b14, /INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM/);
  assert.match(b14, /lock_timeout = '3s'/);
  assert.match(b14, /statement_timeout = '5s'/);
  assert.match(b14, /search_path = pg_catalog, public/);
  assert.match(b14, /grant execute on function public\.coride_get_participant_statement_atomic.*to service_role/);
  assert.doesNotMatch(b14, /@google\/genai|openai|anthropic|market_pulse/i);

  assert.match(verifier, /^\s*begin;/im);
  assert.match(verifier, /^\s*rollback;\s*$/im);
  assert.match(verifier, /coride_get_participant_statement_atomic/);
  assert.match(verifier, /INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM/);
});

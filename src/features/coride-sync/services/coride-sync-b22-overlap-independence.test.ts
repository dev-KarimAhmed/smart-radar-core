import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  CORIDE_OVERLAP_LABELS_AR,
  CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE,
  assertCorideDoctrineCompliantMetadata,
  buildReconciledSovereignStatement,
  computeMergedCorridorOverlapSettlement,
  containsForbiddenClientPricingKey,
  createIndependentRiderRouteRecord,
  formatOverlapSettlementSummaryArabic,
  toStatementLegFromOverlapSettlement,
  validateAndFreezeSharedDiscountMatrix,
  validateStrictReservationPayload,
  validateStrictScheduledPoolPayload,
} from '../contract';

const ROOT = process.cwd();
const B22_SQL_PATH = path.join(ROOT, 'supabase/migrations/20261212110000_coride_sync_hardening_b22_overlap_independence.sql');
const VERIFY_B22_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b22_overlap_independence.sql');

const CAPTAIN_PRICING = {
  perKmRate: 0.5,
  perMinuteRate: 0,
  minimumFare: 0.5,
  optionalShareDiscountPercent: null,
  currencyCode: 'JOD',
  minorUnitsPerMajor: 1000 as const,
};

test('B22-1: Canonical P1->P5, P1->P3, P2->P4 corridor merges overlap discounts while preserving independent rider routes', () => {
  const matrix = validateAndFreezeSharedDiscountMatrix(
    [
      [0, 10, 25],
      [null, 10, 25],
      [null, null, 25],
    ],
    3,
  );

  const merged = computeMergedCorridorOverlapSettlement({
    tripId: 'trip-b22-001',
    captainId: 'cap-b22-001',
    pricingRule: CAPTAIN_PRICING,
    sharedDiscountMatrix: matrix,
    riderRoutes: [
      {
        requestId: 'req-r1',
        riderId: 'rider-1',
        riderOrderIndex: 1,
        routeLinkUrl: 'https://maps.example.test/route/r1-p1-to-p5',
        origin: { lat: 31.95, lng: 35.91 },
        destination: { lat: 31.99, lng: 35.91 },
        startCorridorMeters: 0,
        endCorridorMeters: 4000,
        durationSeconds: 480,
      },
      {
        requestId: 'req-r2',
        riderId: 'rider-2',
        riderOrderIndex: 2,
        routeLinkUrl: 'https://maps.example.test/route/r2-p1-to-p3',
        origin: { lat: 31.95, lng: 35.91 },
        destination: { lat: 31.97, lng: 35.91 },
        startCorridorMeters: 0,
        endCorridorMeters: 2000,
        durationSeconds: 240,
      },
      {
        requestId: 'req-r3',
        riderId: 'rider-3',
        riderOrderIndex: 3,
        routeLinkUrl: 'https://maps.example.test/route/r3-p2-to-p4',
        origin: { lat: 31.96, lng: 35.91 },
        destination: { lat: 31.98, lng: 35.91 },
        startCorridorMeters: 1000,
        endCorridorMeters: 3000,
        durationSeconds: 240,
      },
    ],
  });

  assert.deepEqual(merged.corridorBreakpointsMeters, [0, 1000, 2000, 3000, 4000]);
  assert.equal(merged.platformCommissionTotalMinor, 0);
  assert.equal(merged.riderPriceNegotiationAllowed, false);

  const [r1, r2, r3] = merged.riderSettlements;
  // R1 [P1->P5]: [0..1000] k=2 (10% -> 450), [1000..2000] k=3 (25% -> 375), [2000..3000] k=2 (10% -> 450), [3000..4000] k=1 solo (0% -> 500)
  assert.equal(r1.routeLinkUrl, 'https://maps.example.test/route/r1-p1-to-p5');
  assert.equal(r1.routeIndependencePreserved, true);
  assert.equal(r1.soloDistanceMeters, 1000);
  assert.equal(r1.sharedDistanceMeters, 3000);
  assert.equal(r1.independentBaseFareMinor, 2000);
  assert.equal(r1.finalFareMinor, 1775);
  assert.equal(r1.atomicSlices.length, 4);
  assert.equal(r1.atomicSlices[3].appliedDiscountPercent, 0);
  assert.equal(r1.atomicSlices[3].concurrentRidersCount, 1);

  // R2 [P1->P3]: [0..1000] k=2 (10% -> 450), [1000..2000] k=3 (25% -> 375) => Base 1000, Final 825
  assert.equal(r2.routeLinkUrl, 'https://maps.example.test/route/r2-p1-to-p3');
  assert.equal(r2.soloDistanceMeters, 0);
  assert.equal(r2.sharedDistanceMeters, 2000);
  assert.equal(r2.independentBaseFareMinor, 1000);
  assert.equal(r2.finalFareMinor, 825);

  // R3 [P2->P4]: [1000..2000] k=3 (25% -> 375), [2000..3000] k=2 (effective order min(3,2)=2 -> 10% -> 450) => Base 1000, Final 825
  assert.equal(r3.routeLinkUrl, 'https://maps.example.test/route/r3-p2-to-p4');
  assert.equal(r3.soloDistanceMeters, 0);
  assert.equal(r3.sharedDistanceMeters, 2000);
  assert.equal(r3.independentBaseFareMinor, 1000);
  assert.equal(r3.finalFareMinor, 825);

  assert.equal(merged.totalCaptainGrossMinor, 4000);
  assert.equal(merged.totalCaptainNetMinor, 3425);
  assert.equal(merged.totalSyncDiscountMinor, 575);

  const summaryAr = formatOverlapSettlementSummaryArabic(merged);
  assert.match(summaryAr, new RegExp(CORIDE_OVERLAP_LABELS_AR.headerTitle));
  assert.match(summaryAr, /مقطع منفرد \(بدون خصم 0%\)/);
  assert.match(summaryAr, /عمولة الشبكة: 0%/);
});

test('B22-2: Strict guards reject rider price proposals, bids, counter-offers, and custom discount requests', () => {
  const forbiddenPayloads: Record<string, unknown>[] = [
    { proposedPrice: 2.5 },
    { nested: { rider_proposed_fare: 1.75 } },
    { offeredPrice: 3 },
    { negotiatedPrice: 2 },
    { counter_offer: 1.5 },
    { bidPrice: 4 },
    { riderDiscountPercent: 20 },
    { requested_discount_percent: 15 },
    { customDiscount: 10 },
  ];

  for (const payload of forbiddenPayloads) {
    assert.equal(containsForbiddenClientPricingKey(payload), true, `Expected rejection for ${JSON.stringify(payload)}`);
  }

  assert.throws(
    () =>
      createIndependentRiderRouteRecord({
        requestId: 'req-bid-reject',
        riderId: 'rider-bid',
        riderOrderIndex: 1,
        routeLinkUrl: 'https://maps.example.test/route/bid',
        origin: { lat: 31.95, lng: 35.91 },
        destination: { lat: 31.97, lng: 35.91 },
        startCorridorMeters: 0,
        endCorridorMeters: 2000,
        durationSeconds: 180,
        rawClientPayload: { proposedPrice: 1.25 },
      }),
    /RIDER_PRICE_OR_NEGOTIATION_FORBIDDEN/,
  );

  const resCheck = validateStrictReservationPayload({
    idempotencyKey: 'idem-b22-reject-0001',
    seatsRequested: 1,
    consentSnapshot: { explicitlyConsented: true },
    rawBody: { proposedPrice: 1.5 },
  });
  assert.equal(resCheck.valid, false);
  assert.equal(resCheck.errorCode, 'FORBIDDEN_CLIENT_PRICING_FIELD');

  const poolCheck = validateStrictScheduledPoolPayload({
    idempotencyKey: 'idem-b22-pool-0001',
    body: {
      originLat: 31.95,
      originLng: 35.91,
      destinationLat: 31.99,
      destinationLng: 35.91,
      originH3: '892d4b0a203ffff',
      destinationH3: '892d4b0a207ffff',
      requestedSeats: 1,
      desiredDepartureAt: new Date(Date.now() + 12 * 3600_000).toISOString(),
      negotiated_price: 2.0,
    },
  });
  assert.equal(poolCheck.valid, false);
  assert.equal(poolCheck.errorCode, 'FORBIDDEN_CLIENT_PRICING_FIELD');
});

test('B22-3: Frozen sovereign doctrine enforces rider-never-proposes-price and independent route links while preserving 7 base clauses', () => {
  assert.equal(Object.isFrozen(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE), true);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.clausesArabic.length, 7);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.riderNeverProposesOrNegotiatesPrice, true);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.independentRiderRouteLinksPreserved, true);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.overlapDiscountDefinedByCaptainOnly, true);
  assert.match(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.overlapIndependenceClauseArabic, /رابط مساره المستقل/);

  const violation = assertCorideDoctrineCompliantMetadata({
    riderNeverProposesOrNegotiatesPrice: false,
    independentRiderRouteLinksPreserved: false,
    overlapDiscountDefinedByCaptainOnly: false,
  });
  assert.equal(violation.compliant, false);
  assert.ok(violation.violations.includes('RIDER_PRICE_PROPOSAL_OR_NEGOTIATION_FORBIDDEN'));
  assert.ok(violation.violations.includes('INDEPENDENT_RIDER_ROUTE_LINKS_REQUIRED'));
  assert.ok(violation.violations.includes('CAPTAIN_ONLY_OVERLAP_DISCOUNT_REQUIRED'));
});

test('B22-4: Independent overlap settlements bridge cleanly into reconciled sovereign statement with 0% platform commission', () => {
  const merged = computeMergedCorridorOverlapSettlement({
    tripId: 'trip-b22-stmt',
    captainId: 'cap-b22-stmt',
    pricingRule: { ...CAPTAIN_PRICING, optionalShareDiscountPercent: 20 },
    riderRoutes: [
      {
        requestId: 'req-a',
        riderId: 'rider-a',
        riderOrderIndex: 1,
        routeLinkUrl: 'https://maps.example.test/route/a',
        origin: { lat: 31.95, lng: 35.91 },
        destination: { lat: 31.98, lng: 35.91 },
        startCorridorMeters: 0,
        endCorridorMeters: 3000,
        durationSeconds: 300,
      },
      {
        requestId: 'req-b',
        riderId: 'rider-b',
        riderOrderIndex: 2,
        routeLinkUrl: 'https://maps.example.test/route/b',
        origin: { lat: 31.95, lng: 35.91 },
        destination: { lat: 31.97, lng: 35.91 },
        startCorridorMeters: 0,
        endCorridorMeters: 2000,
        durationSeconds: 200,
      },
    ],
  });

  const legs = merged.riderSettlements.map((s, idx) =>
    toStatementLegFromOverlapSettlement({
      legId: `leg-b22-${idx + 1}`,
      tripId: merged.tripId,
      reservationId: `res-b22-${idx + 1}`,
      agreementVersion: 'AGR-B22-V1',
      settledAt: '2026-12-12T12:00:00.000Z',
      settlement: s,
      riderAtomicRefLabel: `R-${idx + 1}`,
    }),
  );

  const stmt = buildReconciledSovereignStatement({
    viewerRole: 'CAPTAIN',
    currencyCode: 'JOD',
    minorUnitsPerMajor: 1000,
    legs,
    generatedAt: '2026-12-12T12:05:00.000Z',
  });

  assert.equal(stmt.reconciled, true);
  assert.equal(stmt.platformCommissionTotalMinor, 0);
  assert.equal(stmt.totalSettledMinor, merged.totalCaptainNetMinor);
  assert.equal(stmt.totalBaseFareMinor, merged.totalCaptainGrossMinor);
});

test('B22-5: Static SQL audit verifies migration #22 and staging ROLLBACK harness #11', () => {
  const b22Sql = fs.readFileSync(B22_SQL_PATH, 'utf8');
  const verifySql = fs.readFileSync(VERIFY_B22_SQL_PATH, 'utf8');

  assert.match(b22Sql, /add column if not exists rider_route_link text/i);
  assert.match(b22Sql, /add column if not exists overlap_segments_json jsonb/i);
  assert.match(b22Sql, /create or replace function public\.coride_jsonb_has_forbidden_pricing_key\(\s*p_val jsonb,\s*p_depth integer default 0/i);
  assert.match(b22Sql, /'proposedprice'/i);
  assert.match(b22Sql, /'negotiatedprice'/i);
  assert.match(b22Sql, /create or replace function public\.coride_compute_overlap_segments_fare_minor/i);

  assert.match(verifySql, /^\s*begin;/im);
  assert.match(verifySql, /^\s*rollback;\s*$/im);
  assert.match(verifySql, /having count\(\*\) > 1/i);
  assert.match(verifySql, /coride_compute_overlap_segments_fare_minor/i);
  assert.match(verifySql, /proposedPrice/);
});

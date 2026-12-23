import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RANK_V2_PART4_NORMALIZATION_SCOPE,
  buildFixedFourMonthPartWindows,
  calculateRankV2MonthlyPartBreakdown,
  evaluateCaptainMonthlyPartsRankV2,
} from './rank-v2-monthly-parts';
import {
  TEMPORAL_REPORT_HISTORICAL_ARCHIVE_MAX_MONTHS,
  buildTemporalReportSummaryV211,
} from './rank-v2-temporal-reports';
import {
  RANK_V227_ENGINE_VERSION,
  RANK_V2_FEATURE_POINTS_EXTENSION_POLICY,
  RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS,
  closeCaptainMonthAndCommitLedgerV227,
  createEmptyQualificationLedgerV227,
  type RankV2FutureFeaturePointsExtensionHook,
} from './rank-v2-monthly-closing-ledger';
import { RANK_V215_APPROVED_CONFIG } from './rank-v2-unified-config';

function makeMonthlyResult(year: number, month: number, rank: 'BRONZE' | 'SILVER' | 'GOLD', prevCum: number) {
  return evaluateCaptainMonthlyPartsRankV2(
    {
      captainId: 'C-227',
      year,
      month,
      currentDayOfMonth: 28,
      currentRank: rank,
      previousCumulativeGrowthPoints: prevCum,
      parts: [
        { partNumber: 1, uniqueFavorites: 2, qualifiedExecutionTripsCount: 20, adCredibility: { compliantRatingsCount: 4, totalRatingsCount: 4 } },
        { partNumber: 2, uniqueFavorites: 3, qualifiedExecutionTripsCount: 25, adCredibility: { compliantRatingsCount: 5, totalRatingsCount: 5 } },
        { partNumber: 3, uniqueFavorites: 1, qualifiedExecutionTripsCount: 15, adCredibility: { compliantRatingsCount: 3, totalRatingsCount: 3 } },
        { partNumber: 4, uniqueFavorites: 2, qualifiedExecutionTripsCount: 30, adCredibility: { compliantRatingsCount: 4, totalRatingsCount: 4 } },
      ],
    },
    RANK_V215_APPROVED_CONFIG.monthlyConfig,
    { featureEnabled: true },
  );
}

test('V2.27 Item 12: isolated default FLAG OFF + 100% cumulative retention on promote & demote + month_key idempotency', () => {
  const ledger0 = createEmptyQualificationLedgerV227('C-227', 300);
  const jan = makeMonthlyResult(2026, 1, 'SILVER', 300);

  const disabled = closeCaptainMonthAndCommitLedgerV227({
    ledger: ledger0,
    monthlyPartsResult: jan,
    resolvedRankAfterMonth: 'GOLD',
    governanceOutcome: 'PROMOTE',
    closedAtIso: '2026-02-01T00:00:00.000Z',
  });
  assert.equal(disabled.status, 'ENGINE_DISABLED');
  assert.equal(disabled.engineVersion, RANK_V227_ENGINE_VERSION);
  assert.equal(disabled.updatedLedger.cumulativeGrowthPoints, 300);

  const promoted = closeCaptainMonthAndCommitLedgerV227(
    {
      ledger: ledger0,
      monthlyPartsResult: jan,
      resolvedRankAfterMonth: 'GOLD',
      governanceOutcome: 'PROMOTE',
      closedAtIso: '2026-02-01T00:00:00.000Z',
    },
    { featureEnabled: true },
  );
  assert.equal(promoted.status, 'CLOSED_AND_COMMITTED');
  assert.equal(promoted.qualificationBalanceReset, false);
  assert.ok(promoted.updatedLedger.cumulativeGrowthPoints > 300);
  assert.equal(promoted.closedSummary?.scannedRawTripsHistory, false);
  assert.equal(promoted.closedSummary?.mergedFourPartsCount, 4);

  // Duplicate closing of the same monthKey MUST be blocked idempotently.
  const duplicateClose = closeCaptainMonthAndCommitLedgerV227(
    {
      ledger: promoted.updatedLedger,
      monthlyPartsResult: jan,
      resolvedRankAfterMonth: 'GOLD',
      governanceOutcome: 'PROMOTE',
      closedAtIso: '2026-02-02T00:00:00.000Z',
    },
    { featureEnabled: true },
  );
  assert.equal(duplicateClose.status, 'ALREADY_CLOSED_IDEMPOTENT');
  assert.equal(duplicateClose.updatedLedger.cumulativeGrowthPoints, promoted.updatedLedger.cumulativeGrowthPoints);

  // One-step demotion preserves 100% of cumulative balance (never resets).
  const feb = makeMonthlyResult(2026, 2, 'GOLD', promoted.updatedLedger.cumulativeGrowthPoints);
  const demoted = closeCaptainMonthAndCommitLedgerV227(
    {
      ledger: promoted.updatedLedger,
      monthlyPartsResult: feb,
      resolvedRankAfterMonth: 'SILVER',
      governanceOutcome: 'ONE_STEP_DEMOTE',
      closedAtIso: '2026-03-01T00:00:00.000Z',
    },
    { featureEnabled: true },
  );
  assert.equal(demoted.status, 'CLOSED_AND_COMMITTED');
  assert.equal(demoted.qualificationBalanceReset, false);
  assert.equal(
    demoted.updatedLedger.cumulativeGrowthPoints,
    Number((promoted.updatedLedger.cumulativeGrowthPoints + feb.monthlyAccumulatedPoints).toFixed(2)),
  );
});

test('V2.27 Item 12: deferred Feature Points extension seam is future-ready, isolated, and zero financial entitlement', () => {
  assert.equal(RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.status, 'DEFERRED_FUTURE_READY');
  assert.equal(RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.strictlySeparatedFromQualificationPoints, true);
  assert.equal(RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.createsAutomaticFinancialEntitlement, false);
  assert.equal(RANK_V2_FEATURE_POINTS_EXTENSION_POLICY.zeroBusinessNumbersLocked, true);

  const ledger = createEmptyQualificationLedgerV227('C-227', 100);
  const mar = makeMonthlyResult(2026, 3, 'BRONZE', 100);
  const futureHook: RankV2FutureFeaturePointsExtensionHook = {
    hookId: 'FUTURE_NON_CASH_PERKS_V3',
    evaluatePostMonthClose: () => ({
      extensionVersion: 'V2.27-EXT-SEAM',
      status: 'APPLIED_EXTERNAL_NON_CASH',
      strictlySeparatedFromQualificationPoints: true,
      createsAutomaticFinancialEntitlement: false,
      metadataTag: 'PERKS_SEAM_OK',
    }),
  };

  const defaultDeferred = closeCaptainMonthAndCommitLedgerV227(
    {
      ledger,
      monthlyPartsResult: mar,
      resolvedRankAfterMonth: 'BRONZE',
      governanceOutcome: 'MAINTAIN',
      closedAtIso: '2026-04-01T00:00:00.000Z',
      featurePointsHook: futureHook,
    },
    { featureEnabled: true },
  );
  assert.equal(defaultDeferred.featurePointsExtension.status, 'DEFERRED_NOOP');
  assert.equal(defaultDeferred.featurePointsExtension.createsAutomaticFinancialEntitlement, false);

  const enabledHook = closeCaptainMonthAndCommitLedgerV227(
    {
      ledger,
      monthlyPartsResult: mar,
      resolvedRankAfterMonth: 'BRONZE',
      governanceOutcome: 'MAINTAIN',
      closedAtIso: '2026-04-01T00:00:00.000Z',
      featurePointsHook: futureHook,
      featurePointsExtensionEnabled: true,
    },
    { featureEnabled: true },
  );
  assert.equal(enabledHook.featurePointsExtension.status, 'APPLIED_EXTERNAL_NON_CASH');
  assert.equal(enabledHook.featurePointsExtension.strictlySeparatedFromQualificationPoints, true);
  assert.equal(enabledHook.updatedLedger.cumulativeGrowthPoints, defaultDeferred.updatedLedger.cumulativeGrowthPoints);
});

test('V2.27 Item 14: Part 4 normalizes trips only (28/29/30/31d), keeps favorites unnormalized, and caps archive at 6 months', () => {
  assert.equal(RANK_V2_PART4_NORMALIZATION_SCOPE, 'TRIPS_ONLY_FAVORITES_UNNORMALIZED');
  assert.equal(RANK_V2_HISTORICAL_ARCHIVE_MAX_MONTHS, 6);
  assert.equal(TEMPORAL_REPORT_HISTORICAL_ARCHIVE_MAX_MONTHS, 6);

  const p4Jan = buildFixedFourMonthPartWindows(2026, 1)[3]; // 10 days (22..31)
  assert.equal(p4Jan.daysInPart, 10);
  const bd = calculateRankV2MonthlyPartBreakdown('2026-01', p4Jan, {
    partNumber: 4,
    uniqueFavorites: 3,
    qualifiedExecutionTripsCount: 20,
    adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 },
  });
  assert.equal(bd.normalizedQualifiedTrips, 14); // 20 * 7 / 10 = 14
  assert.equal(bd.weeklyBreakdown.favoritesRawPoints, 24); // 3 * 8 = 24 (favorites NOT fractionalized)

  let rolling = createEmptyQualificationLedgerV227('C-227', 0);
  for (let m = 1; m <= 8; m += 1) {
    const res = closeCaptainMonthAndCommitLedgerV227(
      {
        ledger: rolling,
        monthlyPartsResult: makeMonthlyResult(2026, m, 'BRONZE', rolling.cumulativeGrowthPoints),
        resolvedRankAfterMonth: 'BRONZE',
        governanceOutcome: 'MAINTAIN',
        closedAtIso: `2026-${String(m + 1).padStart(2, '0')}-01T00:00:00.000Z`,
      },
      { featureEnabled: true },
    );
    rolling = res.updatedLedger;
  }
  assert.equal(rolling.closedMonthKeys.length, 8);
  assert.equal(rolling.recentClosedMonths.length, 6);
  assert.equal(rolling.recentClosedMonths[0].monthKey, '2026-08');
  assert.equal(rolling.recentClosedMonths[5].monthKey, '2026-03');

  const temporal = buildTemporalReportSummaryV211(
    {
      captainId: 'C-227',
      year: 2026,
      month: 9,
      currentRank: 'SILVER',
      previousCumulativeGrowthPoints: rolling.cumulativeGrowthPoints,
      activeMonthDayOfMonth: 15,
      partSnapshots: [],
      historicalMonths: Array.from({ length: 9 }, (_, i) => ({
        monthKey: `2026-${String(i + 1).padStart(2, '0')}`,
        executedTripsCount: 10,
        favoritesNetDelta: 2,
        captainPositiveCount: 3,
        captainNegativeCount: 0,
        vehicleNegativeCount: 0,
      })),
    },
    { featureEnabled: true },
  );
  assert.equal(temporal.historicalMonths.length, 6);
});

test('V2.27 Item 13 Documentary Boundary Guard: zero Ad Nucleus while all 5 protected pillars remain intact', () => {
  const root = process.cwd();
  const walletSrc = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/rank-v2-ad-wallet-wave-allocator.ts'), 'utf8');
  const quotaSrc = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/rank-v2-ad-quota-discovery.ts'), 'utf8');
  const lgConstSrc = fs.readFileSync(path.join(root, 'src/features/link-growth/constants.ts'), 'utf8');
  const ratingSrc = fs.readFileSync(path.join(root, 'src/components/dashboard/shared/rating/rating-types.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/index.ts'), 'utf8');

  // (A) Zero Ad Nucleus symbols in live/V2 runtime modules.
  for (const src of [walletSrc, quotaSrc, lgConstSrc, ratingSrc]) {
    assert.doesNotMatch(src, /lg_ad_nuclei|canJoinNucleus|nucleusEligibility|central_nucleus_broadcast/i);
  }
  // (B) All 5 protected pillars remain 100% intact.
  assert.match(walletSrc, /AD_WALLET_APPROVED_STALE_RECYCLE_HOURS = 48/); // 1. Independent Wallets
  assert.match(quotaSrc, /separateFromOperationalRankWallet:\s*true/); // 2. Ad Quotas
  assert.match(lgConstSrc, /STRUCTURAL_CIRCLES:\s*'lg_structural_circles'/); // 3. Colleague Ad Spread
  assert.match(lgConstSrc, /AD_AUDIENCES:\s*'lg_ad_audiences'/); // 4. Independent Ad Audience
  assert.match(lgConstSrc, /REFERRAL_EDGES:\s*'lg_referral_edges'/); // 5. Preserved Structural Relationships
  // (C) index.ts stays V1 isolated.
  assert.equal(indexSrc.trim().split('\n').length, 3);
  assert.doesNotMatch(indexSrc, /rank-v2-/);
});

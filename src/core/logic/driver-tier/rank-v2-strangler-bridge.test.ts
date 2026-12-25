import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { DriverTierEvaluationInput } from './driver-tier-types';
import type { RankV215UnifiedEvaluationInput } from './rank-v2-unified-coordinator';
import {
  RANK_STRANGLER_DEFAULT_MODE,
  evaluateCaptainRankWithStranglerBridge,
  resolveRankStranglerMode,
} from './rank-v2-strangler-bridge';

function makeV1Input(overrides?: Partial<DriverTierEvaluationInput>): DriverTierEvaluationInput {
  return {
    captainId: 'cap-strangler-01',
    currentRank: 'BRONZE',
    ratingsCount: 12,
    evaluatedTripsCount: 45,
    upward: {
      uniqueRiderFavoritesCount: 12,
      fieldActivityAndBroadcastScore: 0.8,
      positivePassengerRatingScore: 0.9,
    },
    downward: {
      documentedNegativeRatingScore: 0,
      inactivityScore: 0,
      favoriteRemovalScore: 0,
    },
    ...overrides,
  };
}

function makeV215Input(overrides?: Partial<RankV215UnifiedEvaluationInput>): RankV215UnifiedEvaluationInput {
  return {
    captainId: 'cap-strangler-01',
    year: 2026,
    month: 12,
    currentDayOfMonth: 28,
    currentRank: 'BRONZE',
    previousCumulativeGrowthPoints: 260,
    activeTenureDays: 90,
    parts: [
      { partNumber: 1, uniqueFavorites: 4, qualifiedExecutionTripsCount: 32, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
      { partNumber: 2, uniqueFavorites: 4, qualifiedExecutionTripsCount: 34, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
      { partNumber: 3, uniqueFavorites: 3, qualifiedExecutionTripsCount: 25, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
      { partNumber: 4, uniqueFavorites: 3, qualifiedExecutionTripsCount: 25, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
    ],
    verifiedUniqueFavoritesTotal: 12,
    realFieldTripsTotal: 116,
    monthlyAdCredibility: { compliantRatingsCount: 18, totalRatingsCount: 20 },
    repeatedPriceBurningWeeksInMonth: 0,
    previousThreeMonthsTrips: [90, 100, 110],
    favoritesStats: {
      activeFavoritesBase: 12,
      totalRemovedInMonth: 0,
      removedByDeletedOrInactive90d: 0,
      newAddedInMonth: 4,
    },
    continuity: {
      consecutiveQualifyingMonthsPrior: 1,
      previousMonthBestTwoScore: 60,
      previousMonthAccumulatedPoints: 260,
      cleanLastSixtyDays: true,
    },
    vehicleEvaluation: { vehicleId: 'veh-strangler-1', vehicleConditionScore: 0.1 },
    ...overrides,
  };
}

test('1. Default mode is locked to LEGACY_V1_ONLY and never runs V2.15', () => {
  assert.equal(RANK_STRANGLER_DEFAULT_MODE, 'LEGACY_V1_ONLY');
  assert.equal(resolveRankStranglerMode(undefined), 'LEGACY_V1_ONLY');
  assert.equal(resolveRankStranglerMode(''), 'LEGACY_V1_ONLY');
  assert.equal(resolveRankStranglerMode('INVALID_MODE'), 'LEGACY_V1_ONLY');
  assert.equal(resolveRankStranglerMode('shadow_compare'), 'SHADOW_COMPARE');
  assert.equal(resolveRankStranglerMode('v215_active'), 'V215_ACTIVE');

  const res = evaluateCaptainRankWithStranglerBridge({
    legacyV1Input: makeV1Input(),
    unifiedV215Input: makeV215Input(),
  });
  assert.equal(res.requestedMode, 'LEGACY_V1_ONLY');
  assert.equal(res.servedEngine, 'V1');
  assert.equal(res.v215Result, null);
  assert.equal(res.shadowDiff, null);
  assert.equal(res.fallbackTriggered, false);
});

test('2. SHADOW_COMPARE serves V1 live untouched while recording silent V2.15 diff with 0% vehicle isolation', () => {
  const res = evaluateCaptainRankWithStranglerBridge(
    {
      legacyV1Input: makeV1Input({ currentRank: 'SILVER', upward: { uniqueRiderFavoritesCount: 8, fieldActivityAndBroadcastScore: 0.4, positivePassengerRatingScore: 0.8 } }),
      unifiedV215Input: makeV215Input({ currentRank: 'BRONZE' }),
    },
    { mode: 'SHADOW_COMPARE' },
  );
  assert.equal(res.requestedMode, 'SHADOW_COMPARE');
  assert.equal(res.servedEngine, 'V1');
  assert.equal(res.servedRank, res.v1Result.evaluatedRank);
  assert.equal(res.fallbackTriggered, false);
  assert.ok(res.v215Result);
  assert.ok(res.shadowDiff);
  assert.equal(res.shadowDiff.vehicleIsolationVerified, true);
  assert.equal(res.shadowDiff.v215Rank, 'SILVER');
  assert.ok(res.shadowDiff.cumulativeLedgerPreserved > 300);
});

test('3. V215_ACTIVE serves V2.15-UNIFIED with 0% vehicle impact and full Option B cumulative ledger', () => {
  const res = evaluateCaptainRankWithStranglerBridge(
    {
      legacyV1Input: makeV1Input(),
      unifiedV215Input: makeV215Input(),
    },
    { mode: 'V215_ACTIVE' },
  );
  assert.equal(res.requestedMode, 'V215_ACTIVE');
  assert.equal(res.servedEngine, 'V2.15-UNIFIED');
  assert.equal(res.servedRank, 'SILVER');
  assert.equal(res.servedDecision, 'PROMOTE');
  assert.equal(res.fallbackTriggered, false);
  assert.equal(res.shadowDiff?.vehicleIsolationVerified, true);
});

test('4. V215_ACTIVE triggers automatic fail-safe fallback to V1 when V2.15 inputs are absent', () => {
  const res = evaluateCaptainRankWithStranglerBridge(
    { legacyV1Input: makeV1Input(), unifiedV215Input: null },
    { mode: 'V215_ACTIVE' },
  );
  assert.equal(res.requestedMode, 'V215_ACTIVE');
  assert.equal(res.servedEngine, 'V1');
  assert.equal(res.servedRank, res.v1Result.evaluatedRank);
  assert.equal(res.fallbackTriggered, true);
  assert.equal(res.fallbackReason, 'MISSING_V215_INPUT');
});

test('5. SHADOW_COMPARE handles missing V2.15 input gracefully without throwing or setting fallbackTriggered', () => {
  const res = evaluateCaptainRankWithStranglerBridge(
    { legacyV1Input: makeV1Input(), unifiedV215Input: undefined },
    { mode: 'SHADOW_COMPARE' },
  );
  assert.equal(res.servedEngine, 'V1');
  assert.equal(res.fallbackTriggered, false);
  assert.equal(res.fallbackReason, 'MISSING_V215_INPUT');
  assert.equal(res.shadowDiff, null);
});

test('6. Protocol 14 line limits (<=220), barrel isolation (index.ts untouched), zero Firebase, and ar/en keys parity', () => {
  const root = process.cwd();
  const bridgeSrc = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/rank-v2-strangler-bridge.ts'), 'utf8');
  const testSrc = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/rank-v2-strangler-bridge.test.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/index.ts'), 'utf8');

  assert.ok(bridgeSrc.split('\n').length <= 220, 'Bridge file must stay <= 220 lines');
  assert.ok(testSrc.split('\n').length <= 220, 'Bridge test file must stay <= 220 lines');
  assert.doesNotMatch(indexSrc, /rank-v2-strangler-bridge|rank-v2-unified/);
  assert.doesNotMatch(bridgeSrc, /firebase|supabase/i);

  const ar = JSON.parse(fs.readFileSync(path.join(root, 'src/messages/ar.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(root, 'src/messages/en.json'), 'utf8'));
  for (const key of [
    'stranglerModeLegacyV1',
    'stranglerModeShadowCompare',
    'stranglerModeV215Active',
    'stranglerFallbackToV1',
    'stranglerShadowDiffNotice',
  ]) {
    assert.ok(typeof ar.rankGovernanceV215[key] === 'string' && ar.rankGovernanceV215[key].length > 5);
    assert.ok(typeof en.rankGovernanceV215[key] === 'string' && en.rankGovernanceV215[key].length > 5);
  }
});

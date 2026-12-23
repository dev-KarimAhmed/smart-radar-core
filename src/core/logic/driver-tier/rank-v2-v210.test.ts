import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RANK_V210_DOWNWARD_WEIGHTS,
  RANK_V210_ENGINE_VERSION,
  createPendingDownward603010Config,
  evaluateCaptainDownwardWeightsV210,
  type RankV210DownwardConfig,
  type RankV210DownwardInput,
} from './rank-v2-downward-603010';

const APPROVED_CONFIG: RankV210DownwardConfig = {
  verifiedNegativeRatioThreshold: 0.35,
  inactivityDropTriggerRatio: 0.5,
  freezeScoreThreshold: 30,
  reviewScoreThreshold: 60,
  demotionScoreThreshold: 90,
  minVerifiedRatingsCount: 5,
  requireReviewConfirmationForDemotion: true,
};

function buildBaseInput(overrides?: Partial<RankV210DownwardInput>): RankV210DownwardInput {
  return {
    captainId: 'cap-v210-1',
    monthKey: '2026-12',
    currentRank: 'GOLD',
    cumulativeGrowthPoints: 420,
    activeTenureDays: 120,
    verifiedRatingsCount: 10,
    verifiedNegativeRatingsCount: 0,
    currentMonthlyTrips: 30,
    previousThreeMonthsTrips: [30, 32, 28],
    favoritesStats: {
      activeFavoritesBase: 80,
      totalRemovedInMonth: 2,
      removedByDeletedOrInactive90d: 0,
      removedUnverifiedZeroTripReferrals: 0,
      newAddedInMonth: 5,
    },
    vehicleEvaluation: { vehicleId: 'veh-100', vehicleConditionScore: 0.1 },
    ...overrides,
  };
}

test('1. V2.10 locks exact 60/30/10 weights summing to 100% and defaults to FLAG OFF', () => {
  const sum = Number(
    (
      RANK_V210_DOWNWARD_WEIGHTS.verifiedNegativeRating +
      RANK_V210_DOWNWARD_WEIGHTS.inactivity +
      RANK_V210_DOWNWARD_WEIGHTS.favoritesRemoval
    ).toFixed(2),
  );
  assert.equal(RANK_V210_ENGINE_VERSION, 'V2.10-DOWNWARD-603010');
  assert.equal(RANK_V210_DOWNWARD_WEIGHTS.verifiedNegativeRating, 0.6);
  assert.equal(RANK_V210_DOWNWARD_WEIGHTS.inactivity, 0.3);
  assert.equal(RANK_V210_DOWNWARD_WEIGHTS.favoritesRemoval, 0.1);
  assert.equal(sum, 1);

  const disabled = evaluateCaptainDownwardWeightsV210(buildBaseInput(), APPROVED_CONFIG);
  assert.equal(disabled.featureEnabled, false);
  assert.equal(disabled.action, 'ENGINE_DISABLED');
  assert.equal(disabled.nextRank, 'GOLD');
  assert.equal(disabled.vehicleExcludedFromCaptainRank, true);

  const pending = evaluateCaptainDownwardWeightsV210(buildBaseInput(), createPendingDownward603010Config(), { featureEnabled: true });
  assert.equal(pending.action, 'CONFIG_PENDING_APPROVAL');
});

test('2. Vehicle evaluation has ZERO impact on captain downward score or rank', () => {
  const base = buildBaseInput({ verifiedNegativeRatingsCount: 4, currentMonthlyTrips: 10 });
  const terribleVehicle = evaluateCaptainDownwardWeightsV210(
    { ...base, vehicleEvaluation: { vehicleId: 'veh-bad', vehicleConditionScore: 0 } },
    APPROVED_CONFIG,
    { featureEnabled: true },
  );
  const perfectVehicle = evaluateCaptainDownwardWeightsV210(
    { ...base, vehicleEvaluation: { vehicleId: 'veh-good', vehicleConditionScore: 1 } },
    APPROVED_CONFIG,
    { featureEnabled: true },
  );

  assert.equal(terribleVehicle.weightedDownwardScore, 90);
  assert.equal(perfectVehicle.weightedDownwardScore, 90);
  assert.equal(terribleVehicle.action, perfectVehicle.action);
  assert.equal(terribleVehicle.nextRank, perfectVehicle.nextRank);
  assert.equal(terribleVehicle.vehicleExcludedFromCaptainRank, true);
});

test('3. Exact 60/30/10 scoring, review gate before demotion, one-step demote, and growth preservation', () => {
  // 30% inactivity alone -> PROMOTION_FREEZE
  const freezeRes = evaluateCaptainDownwardWeightsV210(
    buildBaseInput({ currentMonthlyTrips: 10 }),
    APPROVED_CONFIG,
    { featureEnabled: true },
  );
  assert.equal(freezeRes.weightedDownwardScore, 30);
  assert.equal(freezeRes.action, 'PROMOTION_FREEZE');
  assert.equal(freezeRes.nextRank, 'GOLD');

  // 60% verified negative + 30% inactivity + 10% favorites = 100% -> requires review first
  const allThreeInput = buildBaseInput({
    verifiedNegativeRatingsCount: 5,
    currentMonthlyTrips: 10,
    favoritesStats: {
      activeFavoritesBase: 80,
      totalRemovedInMonth: 15,
      removedByDeletedOrInactive90d: 2,
      removedUnverifiedZeroTripReferrals: 1,
      newAddedInMonth: 2,
    },
  });
  const gatedRes = evaluateCaptainDownwardWeightsV210(allThreeInput, APPROVED_CONFIG, { featureEnabled: true });
  assert.equal(gatedRes.weightedDownwardScore, 100);
  assert.equal(gatedRes.action, 'ELIGIBILITY_REVIEW');
  assert.equal(gatedRes.nextRank, 'GOLD');

  const confirmedRes = evaluateCaptainDownwardWeightsV210(
    { ...allThreeInput, reviewConfirmedDemotion: true },
    APPROVED_CONFIG,
    { featureEnabled: true },
  );
  assert.equal(confirmedRes.action, 'ONE_STEP_DEMOTE');
  assert.equal(confirmedRes.nextRank, 'SILVER');
  assert.equal(confirmedRes.cumulativeGrowthPointsPreserved, 420);
});

test('4. Shields protect min-5 ratings, first-month tenure, and >90d/zero-trip favorites exclusions', () => {
  const shielded = evaluateCaptainDownwardWeightsV210(
    buildBaseInput({
      activeTenureDays: 20,
      verifiedRatingsCount: 4,
      verifiedNegativeRatingsCount: 4,
      currentMonthlyTrips: 0,
      favoritesStats: {
        activeFavoritesBase: 80,
        totalRemovedInMonth: 12,
        removedByDeletedOrInactive90d: 6,
        removedUnverifiedZeroTripReferrals: 4,
        newAddedInMonth: 0,
      },
    }),
    APPROVED_CONFIG,
    { featureEnabled: true },
  );

  assert.equal(shielded.verifiedNegativeAxis.status, 'INSUFFICIENT_RATINGS_SHIELD');
  assert.equal(shielded.inactivityAxis.status, 'FIRST_MONTH_GRACE');
  assert.equal(shielded.favoritesRemovalAxis.effectiveRemoved, 2);
  assert.equal(shielded.favoritesRemovalAxis.triggered, false);
  assert.equal(shielded.weightedDownwardScore, 0);
  assert.equal(shielded.action, 'NONE');
});

test('5. Constitutional invariants: <= 250 lines, index.ts untouched (3 lines), zero Firebase', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  const engineSrc = fs.readFileSync(path.join(dir, 'rank-v2-downward-603010.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8');

  assert.ok(engineSrc.split('\n').length <= 250, 'V2.10 engine must stay <= 250 lines');
  assert.equal(indexSrc.trim().split('\n').length, 3, 'driver-tier/index.ts must remain untouched (3 lines)');
  assert.equal(/firebase/i.test(engineSrc), false, 'Zero Firebase imports allowed');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP,
  RANK_V2_UPWARD_WEIGHTS,
  type RankV2GovernanceConfig,
} from './rank-v2-types';
import {
  applyAchievementDelta,
  calculateRankV2UpwardBreakdown,
  createEmptyAchievementLedger,
} from './rank-v2-upward-compensation';
import { createPendingRankV2Config, evaluateCaptainRankV2 } from './rank-v2-engine';

/** Test-only synthetic fixture config (not production operational constants). */
function createTestFixtureConfig(): RankV2GovernanceConfig {
  return {
    tierRequirements: {
      SILVER: { requiredUniqueFavorites: 10, requiredCompletedTrips: 20, minCompositeScore: 80 },
      GOLD: { requiredUniqueFavorites: 25, requiredCompletedTrips: 50, minCompositeScore: 85 },
      PLATINUM: { requiredUniqueFavorites: 60, requiredCompletedTrips: 120, minCompositeScore: 90 },
      DIAMOND: { requiredUniqueFavorites: 120, requiredCompletedTrips: 250, minCompositeScore: 95 },
    },
    surplusCarryoverPolicy: {
      allowCarryoverToHigherTier: true,
      carryoverRetentionRatio: 1,
    },
    downwardPolicy: {
      freezeTriggerViolations: 1,
      reviewTriggerViolations: 2,
      demotionTriggerViolations: 3,
      priceBurningFreezeThreshold: 2,
      priceBurningReviewThreshold: 3,
      priceBurningDemotionThreshold: 4,
      requireReviewConfirmationForDemotion: true,
    },
  };
}

const makeEval = (
  adCredibilityScore = 1,
  overrides: Partial<{ verifiedViolationsCount: number; subjectiveNegativeImpressionsCount: number; priceBurningViolationsCount: number; reviewConfirmedDemotion: boolean }> = {},
) => ({ adCredibilityScore, verifiedViolationsCount: 0, subjectiveNegativeImpressionsCount: 0, priceBurningViolationsCount: 0, ...overrides });

test('1. Rank Engine V2 is disabled by default and never alters rank or ledger when OFF', () => {
  assert.equal(RANK_ENGINE_V2_DEFAULT_ENABLED, false);
  const ledger = applyAchievementDelta(createEmptyAchievementLedger(), { entryId: 'e1', uniqueFavoritesAdded: 20, completedTripsAdded: 40 });
  const result = evaluateCaptainRankV2(
    { captainId: 'cap-1', currentRank: 'BRONZE', ledger, captainEvaluation: makeEval(1) },
    createTestFixtureConfig(),
  );
  assert.equal(result.featureEnabled, false);
  assert.equal(result.decision, 'ENGINE_DISABLED');
  assert.equal(result.nextRank, 'BRONZE');
  assert.equal(result.updatedLedger.uniqueFavoritesTotal, 20);
  assert.equal(result.updatedLedger.completedTripsTotal, 40);
});

test('2. Pending config guard blocks price-burning, upward, and carryover evaluation when null', () => {
  const baseEval = { adCredibilityScore: 1, verifiedViolationsCount: 0, subjectiveNegativeImpressionsCount: 0, priceBurningViolationsCount: 5 };
  const pendingDownward = evaluateCaptainRankV2(
    { captainId: 'cap-2', currentRank: 'BRONZE', ledger: createEmptyAchievementLedger(), captainEvaluation: baseEval },
    createPendingRankV2Config(),
    { featureEnabled: true },
  );
  assert.equal(pendingDownward.decision, 'CONFIG_PENDING_APPROVAL');
  assert.equal(pendingDownward.downwardAction, 'NONE');
  assert.equal(pendingDownward.downwardEvaluation?.reasonCode, 'DOWNWARD_POLICY_PENDING_APPROVAL');

  const cfgUpwardNull = { ...createPendingRankV2Config(), downwardPolicy: createTestFixtureConfig().downwardPolicy };
  const pendingUpward = evaluateCaptainRankV2(
    { captainId: 'cap-2', currentRank: 'BRONZE', ledger: createEmptyAchievementLedger(), captainEvaluation: { ...baseEval, priceBurningViolationsCount: 0 } },
    cfgUpwardNull,
    { featureEnabled: true },
  );
  assert.equal(pendingUpward.decision, 'CONFIG_PENDING_APPROVAL');

  const cfgCarryoverNull = { ...createTestFixtureConfig(), surplusCarryoverPolicy: { allowCarryoverToHigherTier: null, carryoverRetentionRatio: null } };
  const pendingCarryover = evaluateCaptainRankV2(
    { captainId: 'cap-2', currentRank: 'BRONZE', ledger: createEmptyAchievementLedger(), captainEvaluation: { ...baseEval, priceBurningViolationsCount: 0 } },
    cfgCarryoverNull,
    { featureEnabled: true },
  );
  assert.equal(pendingCarryover.decision, 'CONFIG_PENDING_APPROVAL');
});

test('3. Enforces 40/40/20 weights, 80% mutual compensation cap, and source surplus deduction without double counting', () => {
  assert.deepEqual(RANK_V2_UPWARD_WEIGHTS, { favorites: 40, fieldActivity: 40, adCredibility: 20 });
  assert.equal(RANK_V2_COMBINED_FAVORITES_ACTIVITY_CAP, 80);

  const cfg = createTestFixtureConfig();
  const ledger = applyAchievementDelta(createEmptyAchievementLedger(), { entryId: 'batch-1', uniqueFavoritesAdded: 18, completedTripsAdded: 10 });
  const result = evaluateCaptainRankV2(
    { captainId: 'cap-3', currentRank: 'BRONZE', ledger, captainEvaluation: makeEval(0.5) },
    cfg,
    { featureEnabled: true },
  );

  assert.equal(result.decision, 'PROMOTE');
  assert.equal(result.nextRank, 'SILVER');
  assert.ok(result.upwardBreakdown);
  assert.equal(result.upwardBreakdown.favoritesDirectScore, 40);
  assert.equal(result.upwardBreakdown.fieldActivityDirectScore, 20);
  assert.equal(result.upwardBreakdown.compensationFavoritesToActivityScore, 20);
  assert.equal(result.upwardBreakdown.combinedFavoritesAndActivityScore, 80);
  assert.equal(result.upwardBreakdown.adCredibilityScore, 10);
  assert.equal(result.upwardBreakdown.totalUpwardScore, 90);
  assert.equal(result.upwardBreakdown.deductedFavoritesUnits, 5);
  assert.equal(result.upwardBreakdown.remainingFavoritesSurplusUnits, 3);
  assert.equal(result.updatedLedger.uniqueFavoritesTotal, 18);
  assert.equal(result.updatedLedger.completedTripsTotal, 10);
  assert.equal(result.updatedLedger.deductedFavoritesForCompensation, 5);
  assert.equal(result.upwardBreakdown.retainedFavoritesSurplusUnits, 3);
  assert.equal('carryoverFavoritesSurplus' in result.updatedLedger, false);

  const secondCheck = calculateRankV2UpwardBreakdown({
    targetRank: 'SILVER',
    ledger: result.updatedLedger,
    captainEvaluation: makeEval(0.5),
    requirement: cfg.tierRequirements.SILVER,
  });
  assert.ok(secondCheck);
  assert.equal(secondCheck.availableFavorites, 13);
});

test('4. Ledger rejects duplicate entryIds and preserves cumulative achievements on demotion', () => {
  let ledger = createEmptyAchievementLedger();
  ledger = applyAchievementDelta(ledger, { entryId: 'dup-1', uniqueFavoritesAdded: 15, completedTripsAdded: 30 });
  ledger = applyAchievementDelta(ledger, { entryId: 'dup-1', uniqueFavoritesAdded: 15, completedTripsAdded: 30 });
  assert.equal(ledger.uniqueFavoritesTotal, 15);
  assert.equal(ledger.completedTripsTotal, 30);

  const demoted = evaluateCaptainRankV2(
    { captainId: 'cap-4', currentRank: 'GOLD', ledger, captainEvaluation: makeEval(0.8, { priceBurningViolationsCount: 4, reviewConfirmedDemotion: true }) },
    createTestFixtureConfig(),
    { featureEnabled: true },
  );
  assert.equal(demoted.decision, 'DEMOTE');
  assert.equal(demoted.nextRank, 'SILVER');
  assert.equal(demoted.updatedLedger.uniqueFavoritesTotal, 15);
  assert.equal(demoted.updatedLedger.completedTripsTotal, 30);
});

test('5. Separates captain evaluation from vehicle evaluation completely', () => {
  const cfg = createTestFixtureConfig();
  const ledger = applyAchievementDelta(createEmptyAchievementLedger(), { entryId: 'veh-1', uniqueFavoritesAdded: 10, completedTripsAdded: 20 });
  const lowVehicle = evaluateCaptainRankV2(
    { captainId: 'cap-5', currentRank: 'BRONZE', ledger, captainEvaluation: makeEval(0.9), vehicleEvaluation: { vehicleId: 'veh-shared-99', vehicleConditionScore: 0.05 } },
    cfg,
    { featureEnabled: true },
  );
  const highVehicle = evaluateCaptainRankV2(
    { captainId: 'cap-5', currentRank: 'BRONZE', ledger, captainEvaluation: makeEval(0.9), vehicleEvaluation: { vehicleId: 'veh-shared-99', vehicleConditionScore: 1.0 } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(lowVehicle.upwardBreakdown?.totalUpwardScore, highVehicle.upwardBreakdown?.totalUpwardScore);
  assert.equal(lowVehicle.upwardBreakdown?.vehicleExcludedFromCaptainRank, true);
  assert.equal(lowVehicle.vehicleEvaluationIsolated?.vehicleId, 'veh-shared-99');
});

test('6. Strictly separates PROMOTION_FREEZE, ELIGIBILITY_REVIEW, DEMOTE and blocks subjective auto-demotion', () => {
  const cfg = createTestFixtureConfig();
  const ledger = applyAchievementDelta(createEmptyAchievementLedger(), { entryId: 'down-1', uniqueFavoritesAdded: 50, completedTripsAdded: 100 });
  const subjectiveOnly = evaluateCaptainRankV2(
    { captainId: 'cap-6', currentRank: 'GOLD', ledger, captainEvaluation: makeEval(0.9, { subjectiveNegativeImpressionsCount: 1 }) },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(subjectiveOnly.downwardAction, 'NONE');
  assert.equal(subjectiveOnly.downwardEvaluation?.subjectiveNegativeBlockedAutoDemotion, true);

  // Separate tracks: 1 verified + 1 price-burning stays PROMOTION_FREEZE (never blended into 2=REVIEW)
  const separateTracks = evaluateCaptainRankV2(
    { captainId: 'cap-6', currentRank: 'GOLD', ledger, captainEvaluation: { adCredibilityScore: 0.9, verifiedViolationsCount: 1, subjectiveNegativeImpressionsCount: 0, priceBurningViolationsCount: 1 } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(separateTracks.decision, 'PROMOTION_FREEZE');
  assert.equal(separateTracks.downwardEvaluation?.triggeredByVerifiedViolations, true);
  assert.equal(separateTracks.downwardEvaluation?.triggeredByPriceBurning, false);

  const pbFrozen = evaluateCaptainRankV2(
    { captainId: 'cap-6', currentRank: 'GOLD', ledger, captainEvaluation: { adCredibilityScore: 0.9, verifiedViolationsCount: 0, subjectiveNegativeImpressionsCount: 0, priceBurningViolationsCount: 2 } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(pbFrozen.decision, 'PROMOTION_FREEZE');
  assert.equal(pbFrozen.downwardEvaluation?.triggeredByPriceBurning, true);

  const review = evaluateCaptainRankV2(
    { captainId: 'cap-6', currentRank: 'GOLD', ledger, captainEvaluation: { adCredibilityScore: 0.9, verifiedViolationsCount: 0, subjectiveNegativeImpressionsCount: 0, priceBurningViolationsCount: 4, reviewConfirmedDemotion: false } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(review.decision, 'ELIGIBILITY_REVIEW');
  assert.equal(review.nextRank, 'GOLD');
});

test('7. Reverse compensation and carryover retention ratio govern sequential SILVER->GOLD without resetting totals', () => {
  const cfg = createTestFixtureConfig();
  const cleanEval = { adCredibilityScore: 1, verifiedViolationsCount: 0, subjectiveNegativeImpressionsCount: 0, priceBurningViolationsCount: 0 };
  const revLedger = applyAchievementDelta(createEmptyAchievementLedger(), { entryId: 'rev-1', uniqueFavoritesAdded: 5, completedTripsAdded: 36 });
  const revProm = evaluateCaptainRankV2(
    { captainId: 'cap-7', currentRank: 'BRONZE', ledger: revLedger, captainEvaluation: cleanEval },
    { ...cfg, surplusCarryoverPolicy: { allowCarryoverToHigherTier: true, carryoverRetentionRatio: 0.5 } },
    { featureEnabled: true },
  );
  assert.equal(revProm.decision, 'PROMOTE');
  assert.equal(revProm.upwardBreakdown?.compensationActivityToFavoritesScore, 20);
  assert.equal(revProm.upwardBreakdown?.deductedTripsUnits, 10);
  assert.equal(revProm.upwardBreakdown?.remainingTripsSurplusUnits, 6);
  assert.equal(revProm.upwardBreakdown?.retainedTripsSurplusUnits, 3);
  assert.equal(revProm.updatedLedger.completedTripsTotal, 36);
  assert.equal(revProm.updatedLedger.nonCarryoverTripsSurplus, 3);

  const goldCheck = calculateRankV2UpwardBreakdown({
    targetRank: 'GOLD',
    ledger: revProm.updatedLedger,
    captainEvaluation: cleanEval,
    requirement: cfg.tierRequirements.GOLD,
  });
  assert.equal(goldCheck?.availableCompletedTrips, 23);

  const noCarry = evaluateCaptainRankV2(
    { captainId: 'cap-7b', currentRank: 'BRONZE', ledger: revLedger, captainEvaluation: cleanEval },
    { ...cfg, surplusCarryoverPolicy: { allowCarryoverToHigherTier: false, carryoverRetentionRatio: null } },
    { featureEnabled: true },
  );
  assert.equal(noCarry.updatedLedger.completedTripsTotal, 36);
  assert.equal(noCarry.updatedLedger.nonCarryoverTripsSurplus, 6);
});

test('8. Protocol 14 & 16 line counts (<= 250 logic / <= 300 test), zero legacy imports, and barrel isolation', () => {
  const logicFiles = [
    'src/core/logic/driver-tier/rank-v2-types.ts',
    'src/core/logic/driver-tier/rank-v2-upward-compensation.ts',
    'src/core/logic/driver-tier/rank-v2-downward-governance.ts',
    'src/core/logic/driver-tier/rank-v2-engine.ts',
  ];
  for (const rel of logicFiles) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.ok(content.split('\n').length <= 250, `${rel} exceeded 250 lines`);
    assert.equal(content.includes('driver-tier-governance-engine'), false, `${rel} must not import legacy engine`);
    assert.equal(content.includes('driver-tier-types'), false, `${rel} must not import legacy types`);
    assert.equal(/firebase|firestore/i.test(content), false, `${rel} must never reference Firebase/Firestore`);
  }
  const testLines = fs.readFileSync(path.resolve(process.cwd(), 'src/core/logic/driver-tier/rank-v2-engine.test.ts'), 'utf8').split('\n').length;
  assert.ok(testLines <= 300, `rank-v2-engine.test.ts exceeded 300 lines (${testLines})`);
  const barrel = fs.readFileSync(path.resolve(process.cwd(), 'src/core/logic/driver-tier/index.ts'), 'utf8');
  assert.equal(barrel.includes('rank-v2'), false);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createPendingMonthlyRankV2Config } from './rank-v2-weekly-monthly';
import {
  buildFixedFourMonthPartWindows,
  evaluateCaptainMonthlyPartsRankV2,
  normalizePartTripsToSevenDayScale,
} from './rank-v2-monthly-parts';
import {
  RANK_V2_DOWNWARD_MATRIX_WEIGHTS,
  calculateThreeMonthPersonalMedian,
  createPendingDownwardMatrixConfig,
  evaluateCaptainDownwardMatrixV22,
  stepDownOneRank,
} from './rank-v2-downward-matrix';

test('1. Fixed 4-part month windows normalize Part 4 across 28, 29, 30, and 31 day months', () => {
  const feb28 = buildFixedFourMonthPartWindows(2026, 2);
  const feb29 = buildFixedFourMonthPartWindows(2028, 2);
  const apr30 = buildFixedFourMonthPartWindows(2026, 4);
  const dec31 = buildFixedFourMonthPartWindows(2026, 12);

  assert.equal(feb28[3].daysInPart, 7);
  assert.equal(feb29[3].daysInPart, 8);
  assert.equal(apr30[3].daysInPart, 9);
  assert.equal(dec31[3].daysInPart, 10);
  assert.equal(normalizePartTripsToSevenDayScale(40, dec31[3]), 28);
  assert.equal(normalizePartTripsToSevenDayScale(45, dec31[3]), 31.5);
  assert.equal(normalizePartTripsToSevenDayScale(40, feb28[3]), 40);
});

test('2. Start-of-month (Days 1-7) returns neutral accumulating state and blocks downward signals', () => {
  const res = evaluateCaptainMonthlyPartsRankV2(
    {
      captainId: 'cap-neutral',
      year: 2026,
      month: 12,
      currentDayOfMonth: 2,
      currentRank: 'GOLD',
      previousCumulativeGrowthPoints: 400,
      parts: [{ partNumber: 1, uniqueFavorites: 1, qualifiedExecutionTripsCount: 10, adCredibility: { compliantRatingsCount: 2, totalRatingsCount: 2 } }],
    },
    createPendingMonthlyRankV2Config(),
    { featureEnabled: true },
  );

  assert.equal(res.cyclePhase, 'MONTH_START_NEUTRAL');
  assert.equal(res.decision, 'MONTH_START_NEUTRAL');
  assert.equal(res.downwardSignalsBlocked, true);
  assert.equal(res.projectedPart1WeeklyTrips, 35);
  assert.equal(res.nextRank, 'GOLD');
});

test('3. Best 2 of 4 grants 2-week human protection while blocking 1-week-only gaming', () => {
  const config = createPendingMonthlyRankV2Config();
  config.tierThresholds.GOLD = { minMonthlyAverageScore: 80, minCumulativeGrowthPoints: 200 };

  const sickCaptain = evaluateCaptainMonthlyPartsRankV2(
    {
      captainId: 'cap-sick-2w',
      year: 2026,
      month: 12,
      currentRank: 'SILVER',
      previousCumulativeGrowthPoints: 150,
      parts: [
        { partNumber: 1, uniqueFavorites: 5, qualifiedExecutionTripsCount: 40, adCredibility: { compliantRatingsCount: 10, totalRatingsCount: 10 } },
        { partNumber: 2, uniqueFavorites: 5, qualifiedExecutionTripsCount: 40, adCredibility: { compliantRatingsCount: 10, totalRatingsCount: 10 } },
      ],
    },
    config,
    { featureEnabled: true },
  );

  const oneWeekGamer = evaluateCaptainMonthlyPartsRankV2(
    {
      captainId: 'cap-gamer-1w',
      year: 2026,
      month: 12,
      currentRank: 'SILVER',
      previousCumulativeGrowthPoints: 150,
      parts: [{ partNumber: 1, uniqueFavorites: 5, qualifiedExecutionTripsCount: 40, adCredibility: { compliantRatingsCount: 10, totalRatingsCount: 10 } }],
    },
    config,
    { featureEnabled: true },
  );

  assert.ok(sickCaptain.monthlyBestTwoAverageScore >= 95);
  assert.equal(sickCaptain.decision, 'PROMOTE');
  assert.equal(sickCaptain.nextRank, 'GOLD');
  assert.ok(oneWeekGamer.monthlyBestTwoAverageScore <= 50);
  assert.equal(oneWeekGamer.decision, 'MAINTAIN');
  assert.equal(oneWeekGamer.nextRank, 'SILVER');
});

test('4. Ad Credibility Top Gate requires >= 5 ratings to block single-rider malice and triggers ELIGIBILITY_REVIEW', () => {
  const baseInput = {
    captainId: 'cap-gate',
    monthKey: '2026-12',
    currentRank: 'GOLD' as const,
    cumulativeGrowthPoints: 500,
    activeTenureDays: 120,
    repeatedPriceBurningWeeksInMonth: 0,
    currentMonthlyBestTwoActivity: 80,
    previousThreeMonthsActivity: [82, 80, 78],
    currentWeeklyQualifiedTrips: 40,
    favoritesStats: { activeFavoritesBase: 60, totalRemovedInMonth: 0, removedByDeletedOrInactive90d: 0, newAddedInMonth: 2 },
  };
  const cfg = { adCredibilityRedThreshold: 0.6, activityDropTriggerRatio: 0.4, minVerifiedRatingsForTopGate: 5, weightedDemotionScoreThreshold: 60 };

  const maliciousOne = evaluateCaptainDownwardMatrixV22(
    { ...baseInput, adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 1 } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(maliciousOne.topGate.status, 'INSUFFICIENT_RATINGS_SHIELD');
  assert.equal(maliciousOne.action, 'NONE');

  const repeatedBad = evaluateCaptainDownwardMatrixV22(
    { ...baseInput, adCredibility: { compliantRatingsCount: 1, totalRatingsCount: 8 } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(repeatedBad.topGate.status, 'ELIGIBILITY_REVIEW');
  assert.equal(repeatedBad.action, 'ELIGIBILITY_REVIEW');
  assert.equal(repeatedBad.nextRank, 'GOLD');
});

test('5. Price-burning 3-step ladder freezes at 1 week and demotes strictly 1 step at 2 weeks preserving growth', () => {
  assert.equal(stepDownOneRank('DIAMOND'), 'PLATINUM');
  assert.equal(stepDownOneRank('GOLD'), 'SILVER');
  assert.equal(stepDownOneRank('BRONZE'), 'BRONZE');

  const base = {
    captainId: 'cap-burn',
    monthKey: '2026-12',
    currentRank: 'DIAMOND' as const,
    cumulativeGrowthPoints: 950,
    activeTenureDays: 180,
    adCredibility: { compliantRatingsCount: 10, totalRatingsCount: 10 },
    currentMonthlyBestTwoActivity: 85,
    previousThreeMonthsActivity: [85, 85, 85],
    currentWeeklyQualifiedTrips: 42,
    favoritesStats: { activeFavoritesBase: 100, totalRemovedInMonth: 2, removedByDeletedOrInactive90d: 0, newAddedInMonth: 4 },
  };

  const week1 = evaluateCaptainDownwardMatrixV22({ ...base, repeatedPriceBurningWeeksInMonth: 1 }, createPendingDownwardMatrixConfig(), { featureEnabled: true });
  const week2 = evaluateCaptainDownwardMatrixV22({ ...base, repeatedPriceBurningWeeksInMonth: 2 }, createPendingDownwardMatrixConfig(), { featureEnabled: true });

  assert.equal(week1.action, 'PROMOTION_FREEZE');
  assert.equal(week1.nextRank, 'DIAMOND');
  assert.equal(week2.action, 'ONE_STEP_DEMOTE');
  assert.equal(week2.nextRank, 'PLATINUM');
  assert.equal(week2.cumulativeGrowthPointsPreserved, 950);
});

test('6. Activity drop protects 1st month, enforces numeric-only output (no excuses), and excludes >90d inactive riders', () => {
  assert.equal(calculateThreeMonthPersonalMedian([90, 50, 70]), 70);
  const cfg = { adCredibilityRedThreshold: 0.6, activityDropTriggerRatio: 0.4, minVerifiedRatingsForTopGate: 5, weightedDemotionScoreThreshold: 60 };
  const base = {
    captainId: 'cap-numeric',
    monthKey: '2026-12',
    currentRank: 'GOLD' as const,
    cumulativeGrowthPoints: 300,
    activeTenureDays: 120,
    adCredibility: { compliantRatingsCount: 8, totalRatingsCount: 8 },
    repeatedPriceBurningWeeksInMonth: 0,
    currentMonthlyBestTwoActivity: 30,
    previousThreeMonthsActivity: [80, 90, 70],
    currentWeeklyQualifiedTrips: 15,
    favoritesStats: { activeFavoritesBase: 120, totalRemovedInMonth: 15, removedByDeletedOrInactive90d: 5, newAddedInMonth: 0 },
  };

  const firstMonth = evaluateCaptainDownwardMatrixV22({ ...base, activeTenureDays: 20 }, cfg, { featureEnabled: true });
  assert.equal(firstMonth.activityDropAxis.status, 'FIRST_MONTH_GRACE');
  assert.equal(firstMonth.excusesExcludedFromEvaluation, true);
  assert.equal(firstMonth.numericOnlyOutput, true);

  const numericTargetMet = evaluateCaptainDownwardMatrixV22(
    { ...base, currentWeeklyQualifiedTrips: 40 },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(numericTargetMet.activityDropAxis.status, 'NUMERIC_THRESHOLD_MET');
  assert.equal(numericTargetMet.reasonCode, 'CLEAN_DOWNWARD_RECORD');
  assert.equal(numericTargetMet.favoritesNetLossAxis.dynamicThreshold, 12);
  assert.equal(numericTargetMet.favoritesNetLossAxis.netLoss, 10);
  assert.equal(numericTargetMet.favoritesNetLossAxis.triggered, false);

  const triggeredBoth = evaluateCaptainDownwardMatrixV22(
    { ...base, favoritesStats: { activeFavoritesBase: 120, totalRemovedInMonth: 20, removedByDeletedOrInactive90d: 4, newAddedInMonth: 2 } },
    cfg,
    { featureEnabled: true },
  );
  assert.equal(triggeredBoth.activityDropAxis.triggered, true);
  assert.equal(triggeredBoth.favoritesNetLossAxis.netLoss, 14);
  assert.equal(triggeredBoth.favoritesNetLossAxis.triggered, true);
  assert.equal(triggeredBoth.weightedRiskScore, 60);
  assert.equal(triggeredBoth.action, 'ONE_STEP_DEMOTE');
  assert.equal(triggeredBoth.nextRank, 'SILVER');
});

test('7. Protocol 14 line limits (<=250), default disabled flag, 40/40/20 weights, barrel isolation, and zero Firebase', () => {
  assert.equal(
    Number((RANK_V2_DOWNWARD_MATRIX_WEIGHTS.priceBurning + RANK_V2_DOWNWARD_MATRIX_WEIGHTS.activityDrop + RANK_V2_DOWNWARD_MATRIX_WEIGHTS.favoritesNetLoss).toFixed(2)),
    1,
  );
  const disabledMonthly = evaluateCaptainMonthlyPartsRankV2(
    { captainId: 'c1', year: 2026, month: 12, currentRank: 'BRONZE', previousCumulativeGrowthPoints: 0, parts: [] },
    createPendingMonthlyRankV2Config(),
  );
  const disabledMatrix = evaluateCaptainDownwardMatrixV22(
    {
      captainId: 'c1', monthKey: '2026-12', currentRank: 'BRONZE', cumulativeGrowthPoints: 0, activeTenureDays: 90,
      adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 }, repeatedPriceBurningWeeksInMonth: 2,
      currentMonthlyBestTwoActivity: 0, previousThreeMonthsActivity: [], currentWeeklyQualifiedTrips: 0,
      favoritesStats: { activeFavoritesBase: 0, totalRemovedInMonth: 0, removedByDeletedOrInactive90d: 0, newAddedInMonth: 0 },
    },
    createPendingDownwardMatrixConfig(),
  );
  assert.equal(disabledMonthly.decision, 'ENGINE_DISABLED');
  assert.equal(disabledMatrix.action, 'ENGINE_DISABLED');

  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const name of ['rank-v2-monthly-parts.ts', 'rank-v2-downward-matrix.ts', 'rank-v2-v22.test.ts']) {
    const content = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(content.trimEnd().split('\n').length <= 250, `${name} must stay <= 250 lines`);
    if (!name.endsWith('.test.ts')) {
      assert.equal(/firebase|firestore/i.test(content), false, `${name} must never reference Firebase`);
    }
    if (name === 'rank-v2-downward-matrix.ts') {
      assert.equal(/excusedPause|EXCUSED_MAINTENANCE|ACTIVITY_SHIELD_ACTIVE|درع الحماية الإنساني|activeShields/.test(content), false);
    }
  }
  const indexContent = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8');
  assert.equal(indexContent.includes('rank-v2-monthly-parts'), false);
  assert.equal(indexContent.includes('rank-v2-downward-matrix'), false);
});

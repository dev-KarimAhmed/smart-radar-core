import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE,
  calculateBayesianAdCredibilityScore,
  calculateRankV2WeeklyBreakdown,
  countQualifiedWeeklyFieldTrips,
  createPendingMonthlyRankV2Config,
  evaluateCaptainMonthlyRankV2,
  isTripQualifiedForFieldActivity,
} from './rank-v2-weekly-monthly';

test('1. Weekly/Monthly V2.1 stays disabled by default and preserves cumulative growth', () => {
  const result = evaluateCaptainMonthlyRankV2(
    {
      captainId: 'cap-w1',
      monthKey: '2026-12',
      currentRank: 'BRONZE',
      previousCumulativeGrowthPoints: 120,
      weeks: [
        {
          weekKey: '2026-W50',
          uniqueWeeklyFavorites: 5,
          qualifiedExecutionTripsCount: 40,
          adCredibility: { compliantRatingsCount: 10, totalRatingsCount: 10 },
        },
      ],
      vehicleEvaluation: { vehicleId: 'veh-1', vehicleConditionScore: 0.2 },
    },
    createPendingMonthlyRankV2Config(),
  );

  assert.equal(result.featureEnabled, false);
  assert.equal(result.decision, 'ENGINE_DISABLED');
  assert.equal(result.nextRank, 'BRONZE');
  assert.equal(result.cumulativeGrowthPoints, 120);
  assert.equal(result.vehicleEvaluationIsolated?.vehicleId, 'veh-1');
});

test('2. Field activity counts trips that entered agreement & execution even if incomplete/cancelled, excluding ads', () => {
  assert.equal(isTripQualifiedForFieldActivity({ tripId: 't1', status: 'ACCEPTED' }), true);
  assert.equal(isTripQualifiedForFieldActivity({ tripId: 't2', status: 'ARRIVED' }), true);
  assert.equal(isTripQualifiedForFieldActivity({ tripId: 't3', status: 'TRIP_ACTIVE' }), true);
  assert.equal(isTripQualifiedForFieldActivity({ tripId: 't4', status: 'COMPLETED' }), true);
  assert.equal(
    isTripQualifiedForFieldActivity({
      tripId: 't5',
      status: 'CANCELLED',
      enteredAgreementAndExecution: true,
    }),
    true,
  );
  assert.equal(isTripQualifiedForFieldActivity({ tripId: 't6', status: 'PENDING' }), false);
  assert.equal(isTripQualifiedForFieldActivity({ tripId: 't7', status: 'CANCELLED' }), false);
  assert.equal(
    isTripQualifiedForFieldActivity({
      tripId: 'ad1',
      status: 'COMPLETED',
      eventType: 'ad_watch',
      enteredAgreementAndExecution: true,
    }),
    false,
  );

  const count = countQualifiedWeeklyFieldTrips([
    { tripId: 't1', status: 'ACCEPTED' },
    { tripId: 't1', status: 'COMPLETED' }, // duplicate tripId deduplicated
    { tripId: 't2', status: 'CANCELLED', enteredAgreementAndExecution: true },
    { tripId: 't3', status: 'PENDING' },
    { tripId: 'ad1', status: 'COMPLETED', eventType: 'ad_view' },
  ]);
  assert.equal(count, 2);
});

test('3. Exact 1:8 symmetry, 80% cap, and automatic favorites saturation compensation (IV)', () => {
  assert.equal(RANK_V2_FAVORITE_TO_TRIPS_EQUIVALENCE, 8);

  const balanced = calculateRankV2WeeklyBreakdown({
    weekKey: '2026-W50',
    uniqueWeeklyFavorites: 5,
    qualifiedExecutionTripsCount: 40,
    adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 },
  });
  assert.equal(balanced.combinedFavoritesAndActivityScore, 80);
  assert.equal(balanced.vehicleExcludedFromCaptainRank, true);

  // Surplus favorites: 7 favs (56 pts) + 24 trips (24 pts) = exact 80%
  const favSurplus = calculateRankV2WeeklyBreakdown({
    weekKey: '2026-W50',
    uniqueWeeklyFavorites: 7,
    qualifiedExecutionTripsCount: 24,
    adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 },
  });
  assert.equal(favSurplus.combinedFavoritesAndActivityScore, 80);

  // Market saturation (0 new favorites) compensated cleanly by 80 agreed trips = exact 80%
  const saturated = calculateRankV2WeeklyBreakdown({
    weekKey: '2026-W50',
    uniqueWeeklyFavorites: 0,
    qualifiedExecutionTripsCount: 80,
    adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 },
  });
  assert.equal(saturated.combinedFavoritesAndActivityScore, 80);
  assert.equal(saturated.saturationAutoCompensated, true);
});

test('4. Bayesian smoothing protects 20% ad credibility from single-rating shock while reflecting feedback', () => {
  const noRatings = calculateBayesianAdCredibilityScore({ compliantRatingsCount: 0, totalRatingsCount: 0 });
  assert.equal(noRatings.weightedScore, 16); // neutral 80% prior -> 16/20

  const singleNegative = calculateBayesianAdCredibilityScore({ compliantRatingsCount: 0, totalRatingsCount: 1 });
  assert.equal(singleNegative.weightedScore, 12); // drops clearly from 16 to 12, never 0

  const singlePositive = calculateBayesianAdCredibilityScore({ compliantRatingsCount: 1, totalRatingsCount: 1 });
  assert.equal(singlePositive.weightedScore, 17); // rises from 16 to 17, never 20 on 1 review

  const strongTrack = calculateBayesianAdCredibilityScore({ compliantRatingsCount: 47, totalRatingsCount: 47 });
  assert.ok(strongTrack.weightedScore >= 19.7);
});

test('5. Announced regional slowdown relief (III) is bounded at 30% and transparent', () => {
  const relief = calculateRankV2WeeklyBreakdown({
    weekKey: '2026-W51',
    uniqueWeeklyFavorites: 5,
    qualifiedExecutionTripsCount: 28,
    adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 },
    announcedSlowdownRelief: { active: true, reliefRatio: 0.9, regionLabel: 'Irbid' }, // clamped to 0.30 -> target 28
  });
  assert.equal(relief.slowdownReliefAppliedRatio, 0.3);
  assert.equal(relief.effectiveTripsTarget, 28);
  assert.equal(relief.fieldActivityRawPoints, 40);
  assert.equal(relief.combinedFavoritesAndActivityScore, 80);
  assert.equal(relief.excusesOrJustificationsExposed, false);
  assert.equal(relief.numericStatusCode, 'NUMERIC_GROWTH_RECORDED');
});

test('6. Monthly evaluation enforces CONFIG_PENDING_APPROVAL on null thresholds and promotes on fixed config (II)', () => {
  const weeks = ['2026-W49', '2026-W50', '2026-W51', '2026-W52', '2026-W52'].map((weekKey) => ({
    weekKey,
    uniqueWeeklyFavorites: 5,
    qualifiedExecutionTripsCount: 40,
    adCredibility: { compliantRatingsCount: 10, totalRatingsCount: 10 },
  }));

  const pending = evaluateCaptainMonthlyRankV2(
    {
      captainId: 'cap-m1',
      monthKey: '2026-12',
      currentRank: 'BRONZE',
      previousCumulativeGrowthPoints: 0,
      weeks,
    },
    createPendingMonthlyRankV2Config(),
    { featureEnabled: true },
  );
  assert.equal(pending.decision, 'CONFIG_PENDING_APPROVAL');
  assert.equal(pending.weeklyBreakdowns.length, 4); // duplicate W52 deduplicated

  const approvedConfig = createPendingMonthlyRankV2Config();
  approvedConfig.tierThresholds.SILVER = { minMonthlyAverageScore: 85, minCumulativeGrowthPoints: 300 };

  const promoted = evaluateCaptainMonthlyRankV2(
    {
      captainId: 'cap-m1',
      monthKey: '2026-12',
      currentRank: 'BRONZE',
      previousCumulativeGrowthPoints: 50,
      weeks,
      vehicleEvaluation: { vehicleId: 'veh-2', vehicleConditionScore: 0.1 },
    },
    approvedConfig,
    { featureEnabled: true },
  );
  assert.equal(promoted.decision, 'PROMOTE');
  assert.equal(promoted.nextRank, 'SILVER');
  assert.ok(promoted.cumulativeGrowthPoints > 400);
  assert.equal(promoted.vehicleEvaluationIsolated?.vehicleId, 'veh-2');
});

test('7. Protocol 14 line limits (<= 250), barrel isolation, and ZERO_FIREBASE_POLICY_LOCKED guard', () => {
  const logicPath = path.resolve(process.cwd(), 'src/core/logic/driver-tier/rank-v2-weekly-monthly.ts');
  const testPath = path.resolve(process.cwd(), 'src/core/logic/driver-tier/rank-v2-weekly-monthly.test.ts');
  const logicContent = fs.readFileSync(logicPath, 'utf8');
  const testContent = fs.readFileSync(testPath, 'utf8');

  const logicLines = logicContent.split('\n').length;
  const testLines = testContent.split('\n').length;
  assert.ok(logicLines <= 250, `rank-v2-weekly-monthly.ts exceeded 250 lines (${logicLines})`);
  assert.ok(testLines <= 250, `rank-v2-weekly-monthly.test.ts exceeded 250 lines (${testLines})`);
  assert.equal(logicContent.includes('driver-tier-governance-engine'), false);
  assert.equal(/firebase|firestore/i.test(logicContent), false);
  assert.equal(/صمام أمان الركود الإقليمي المعلن نشط|excusedPause/i.test(logicContent), false);

  const barrel = fs.readFileSync(path.resolve(process.cwd(), 'src/core/logic/driver-tier/index.ts'), 'utf8');
  assert.equal(barrel.includes('rank-v2'), false);
});

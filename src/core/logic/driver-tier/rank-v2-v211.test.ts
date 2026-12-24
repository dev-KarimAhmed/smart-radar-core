import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RANK_V211_ENGINE_VERSION,
  TEMPORAL_REPORT_V211_DEFAULT_ENABLED,
  buildTemporalReportSummaryV211,
  resolveCalendarMonthPartNumber,
} from './rank-v2-temporal-reports';

test('1. V2.11 temporal report engine defaults to FLAG OFF and exposes zero PII', () => {
  assert.equal(TEMPORAL_REPORT_V211_DEFAULT_ENABLED, false);
  const res = buildTemporalReportSummaryV211({
    captainId: 'cap-v211-1',
    year: 2026,
    month: 12,
    currentRank: 'GOLD',
    previousCumulativeGrowthPoints: 340,
    partSnapshots: [],
  });

  assert.equal(res.engineVersion, RANK_V211_ENGINE_VERSION);
  assert.equal(res.featureEnabled, false);
  assert.equal(res.cyclePhase, 'ENGINE_DISABLED');
  assert.equal(res.zeroPiiGuaranteed, true);
  assert.equal(res.vehicleExcludedFromCaptainRank, true);
  assert.equal(res.parts.length, 0);
  assert.equal(res.indicators.rankTrajectory.cumulativeGrowthPoints, 340);
});

test('2. Calendar month partitioning maps days 1-31 accurately and normalizes Part 4 across 28/30/31-day months', () => {
  assert.equal(resolveCalendarMonthPartNumber(1), 1);
  assert.equal(resolveCalendarMonthPartNumber(7), 1);
  assert.equal(resolveCalendarMonthPartNumber(8), 2);
  assert.equal(resolveCalendarMonthPartNumber(14), 2);
  assert.equal(resolveCalendarMonthPartNumber(15), 3);
  assert.equal(resolveCalendarMonthPartNumber(21), 3);
  assert.equal(resolveCalendarMonthPartNumber(22), 4);
  assert.equal(resolveCalendarMonthPartNumber(31), 4);

  const dec31 = buildTemporalReportSummaryV211(
    {
      captainId: 'cap-v211-2',
      year: 2026,
      month: 12,
      currentRank: 'SILVER',
      previousCumulativeGrowthPoints: 100,
      partSnapshots: [
        { partNumber: 4, executedTripsCount: 50, favoritesAddedCount: 0, favoritesRemovedCount: 0, captainPositiveCount: 0, captainNegativeCount: 0, vehiclePositiveCount: 0, vehicleNegativeCount: 0 },
      ],
    },
    { featureEnabled: true },
  );

  assert.equal(dec31.parts.length, 4);
  assert.equal(dec31.parts[3].window.daysInPart, 10);
  assert.equal(dec31.parts[3].rawExecutedTrips, 50);
  // 50 trips across 10 days normalized to 7-day scale = 35
  assert.equal(dec31.parts[3].normalizedExecutedTrips, 35);

  const feb28 = buildTemporalReportSummaryV211(
    {
      captainId: 'cap-v211-2b',
      year: 2026,
      month: 2,
      currentRank: 'SILVER',
      previousCumulativeGrowthPoints: 100,
      partSnapshots: [
        { partNumber: 4, executedTripsCount: 35, favoritesAddedCount: 0, favoritesRemovedCount: 0, captainPositiveCount: 0, captainNegativeCount: 0, vehiclePositiveCount: 0, vehicleNegativeCount: 0 },
      ],
    },
    { featureEnabled: true },
  );
  assert.equal(feb28.parts[3].window.daysInPart, 7);
  assert.equal(feb28.parts[3].normalizedExecutedTrips, 35);
});

test('3. Month-Start Neutral Shield (days 1-7) hides downward signals and keeps cumulative growth untouched', () => {
  const res = buildTemporalReportSummaryV211(
    {
      captainId: 'cap-v211-3',
      year: 2026,
      month: 12,
      currentRank: 'GOLD',
      previousCumulativeGrowthPoints: 500,
      activeMonthDayOfMonth: 4,
      partSnapshots: [
        { partNumber: 1, executedTripsCount: 12, favoritesAddedCount: 2, favoritesRemovedCount: 0, captainPositiveCount: 3, captainNegativeCount: 0, vehiclePositiveCount: 1, vehicleNegativeCount: 2 },
      ],
    },
    { featureEnabled: true },
  );

  assert.equal(res.cyclePhase, 'MONTH_START_NEUTRAL');
  assert.equal(res.downwardSignalsHidden, true);
  assert.equal(res.indicators.rankTrajectory.monthStartNeutralActive, true);
  assert.deepEqual(res.indicators.rankTrajectory.bestTwoPartNumbers, []);
  assert.equal(res.indicators.rankTrajectory.cumulativeGrowthPoints, 500);
});

test('4. Five indicators compute Best 2 of 4 accurately and enforce 0% vehicle firewall on captain rank score', () => {
  const baseParts = [
    { partNumber: 1 as const, executedTripsCount: 40, favoritesAddedCount: 5, favoritesRemovedCount: 1, captainPositiveCount: 8, captainNegativeCount: 0, vehiclePositiveCount: 5, vehicleNegativeCount: 0 },
    { partNumber: 2 as const, executedTripsCount: 20, favoritesAddedCount: 2, favoritesRemovedCount: 0, captainPositiveCount: 4, captainNegativeCount: 1, vehiclePositiveCount: 2, vehicleNegativeCount: 0 },
    { partNumber: 3 as const, executedTripsCount: 38, favoritesAddedCount: 4, favoritesRemovedCount: 1, captainPositiveCount: 6, captainNegativeCount: 0, vehiclePositiveCount: 3, vehicleNegativeCount: 0 },
    { partNumber: 4 as const, executedTripsCount: 10, favoritesAddedCount: 1, favoritesRemovedCount: 0, captainPositiveCount: 2, captainNegativeCount: 0, vehiclePositiveCount: 1, vehicleNegativeCount: 0 },
  ];

  const cleanVehicle = buildTemporalReportSummaryV211(
    {
      captainId: 'cap-v211-4',
      year: 2026,
      month: 11,
      currentRank: 'PLATINUM',
      previousCumulativeGrowthPoints: 800,
      partSnapshots: baseParts,
      historicalMonths: [
        { monthKey: '2026-10', executedTripsCount: 95, favoritesNetDelta: 6, captainPositiveCount: 18, captainNegativeCount: 2, vehicleNegativeCount: 3 },
      ],
    },
    { featureEnabled: true },
  );

  const badVehicle = buildTemporalReportSummaryV211(
    {
      captainId: 'cap-v211-4',
      year: 2026,
      month: 11,
      currentRank: 'PLATINUM',
      previousCumulativeGrowthPoints: 800,
      partSnapshots: baseParts.map((p) => ({ ...p, vehiclePositiveCount: 0, vehicleNegativeCount: 40 })),
    },
    { featureEnabled: true },
  );

  // Best 2 parts must be Part 1 and Part 3
  assert.deepEqual(cleanVehicle.indicators.rankTrajectory.bestTwoPartNumbers, [1, 3]);
  assert.equal(cleanVehicle.parts[0].includedInBestTwo, true);
  assert.equal(cleanVehicle.parts[2].includedInBestTwo, true);
  assert.equal(cleanVehicle.parts[1].includedInBestTwo, false);
  assert.equal(cleanVehicle.indicators.fieldActivity.rawTrips, 108);
  assert.equal(cleanVehicle.indicators.favoritesMovement.netDelta, 10);
  assert.equal(cleanVehicle.indicators.adCredibility.positiveCount, 20);
  assert.equal(cleanVehicle.indicators.adCredibility.verifiedNegativeCount, 1);
  assert.equal(cleanVehicle.historicalMonths.length, 1);
  assert.equal(cleanVehicle.historicalMonths[0].credibilityPositiveRatio, 0.9);

  // Constitutional Pillar (4) Firewall: heavy negative vehicle counts produce ZERO change in captain rank/part scores
  assert.equal(badVehicle.indicators.rankTrajectory.bestTwoAverageScore, cleanVehicle.indicators.rankTrajectory.bestTwoAverageScore);
  assert.equal(badVehicle.indicators.rankTrajectory.monthlyAccumulatedPoints, cleanVehicle.indicators.rankTrajectory.monthlyAccumulatedPoints);
  assert.equal(badVehicle.indicators.adCredibility.weightedScore, cleanVehicle.indicators.adCredibility.weightedScore);
  assert.equal(badVehicle.indicators.isolatedVehicleTrack.negativeCount, 160);
  assert.equal(badVehicle.indicators.isolatedVehicleTrack.positiveRatio, 0);
  assert.equal(badVehicle.indicators.isolatedVehicleTrack.excludedFromCaptainRank, true);
});

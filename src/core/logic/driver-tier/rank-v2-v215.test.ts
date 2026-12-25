import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RANK_V215_APPROVED_CONFIG, RANK_V215_CONSTITUTIONAL_INVARIANTS, RANK_V215_ENGINE_VERSION,
  classifyOfferPriceDeviationV226, countRepeatedPriceBurningWeeksV226,
} from './rank-v2-unified-config';
import { evaluateCaptainUnifiedRankV215, formatCaptainReferralVisibility, type RankV215UnifiedEvaluationInput } from './rank-v2-unified-coordinator';

function buildBaseInput(overrides: Partial<RankV215UnifiedEvaluationInput> = {}): RankV215UnifiedEvaluationInput {
  return {
    captainId: 'C-TEST-215',
    year: 2026,
    month: 12,
    currentDayOfMonth: 28,
    currentRank: 'BRONZE',
    previousCumulativeGrowthPoints: 220,
    activeTenureDays: 95,
    parts: [
      { partNumber: 1, uniqueFavorites: 3, qualifiedExecutionTripsCount: 30, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
      { partNumber: 2, uniqueFavorites: 4, qualifiedExecutionTripsCount: 35, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
      { partNumber: 3, uniqueFavorites: 2, qualifiedExecutionTripsCount: 20, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
      { partNumber: 4, uniqueFavorites: 3, qualifiedExecutionTripsCount: 25, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
    ],
    verifiedUniqueFavoritesTotal: 15,
    realFieldTripsTotal: 120,
    monthlyAdCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 },
    repeatedPriceBurningWeeksInMonth: 0,
    previousThreeMonthsTrips: [95, 100, 105],
    favoritesStats: { activeFavoritesBase: 20, totalRemovedInMonth: 1, removedByDeletedOrInactive90d: 0, newAddedInMonth: 3 },
    continuity: {
      consecutiveQualifyingMonthsPrior: 1,
      previousMonthBestTwoScore: 60,
      previousMonthAccumulatedPoints: 220,
      cleanLastSixtyDays: true,
    },
    vehicleEvaluation: { vehicleId: 'V-777', vehicleConditionScore: 0.1 },
    ...overrides,
  };
}

test('V2.15-1: locked OFF by default and exposes constitutional SSOT invariants', () => {
  const res = evaluateCaptainUnifiedRankV215(buildBaseInput());
  assert.equal(res.engineVersion, RANK_V215_ENGINE_VERSION);
  assert.equal(res.featureEnabled, false);
  assert.equal(res.decision, 'ENGINE_DISABLED');
  assert.equal(res.nextRank, 'BRONZE');
  assert.equal(res.vehicleExcludedFromCaptainRank, true);
  assert.equal(RANK_V215_CONSTITUTIONAL_INVARIANTS.soleDownwardEngine, 'V2.10-DOWNWARD-603010');
  assert.equal(RANK_V215_CONSTITUTIONAL_INVARIANTS.surplusMode, 'OPTION_B_FULL_CUMULATIVE_WITH_CONTINUITY');
  assert.equal(RANK_V215_CONSTITUTIONAL_INVARIANTS.captainRecruitmentMandatory, false);
  assert.equal(RANK_V215_APPROVED_CONFIG.surplusCarryoverPolicy.carryoverRetentionRatio, 1);
});

test('V2.15-2: Bronze gate requires >=5 verified riders + >=1 real trip and rejects dummy captain links', () => {
  const blocked = evaluateCaptainUnifiedRankV215(
    buildBaseInput({
      currentRank: 'UNRANKED',
      verifiedUniqueFavoritesTotal: 4,
      unverifiedCaptainLinksCount: 5,
      realFieldTripsTotal: 10,
    }),
    { featureEnabled: true },
  );
  assert.equal(blocked.decision, 'BRONZE_PENDING');
  assert.equal(blocked.nextRank, 'UNRANKED');
  assert.equal(blocked.bronzeGate?.dummyCaptainLinksIgnored, true);

  const activated = evaluateCaptainUnifiedRankV215(
    buildBaseInput({
      currentRank: 'UNRANKED',
      verifiedUniqueFavoritesTotal: 5,
      realFieldTripsTotal: 1,
      monthlyAdCredibility: { compliantRatingsCount: 0, totalRatingsCount: 1 },
    }),
    { featureEnabled: true },
  );
  assert.equal(activated.decision, 'BRONZE_ACTIVATED');
  assert.equal(activated.nextRank, 'BRONZE');
  assert.equal(activated.tierEntitlement?.activeAdWalletCapacity, 5);
});

test('V2.15-3: Month-start days 1-7 neutral shield blocks all downward signals', () => {
  const res = evaluateCaptainUnifiedRankV215(
    buildBaseInput({
      currentDayOfMonth: 5,
      repeatedPriceBurningWeeksInMonth: 2,
      monthlyAdCredibility: { compliantRatingsCount: 0, totalRatingsCount: 10 },
    }),
    { featureEnabled: true },
  );
  assert.equal(res.decision, 'MONTH_START_NEUTRAL');
  assert.equal(res.downwardSignalsBlocked, true);
  assert.equal(res.nextRank, 'BRONZE');
});

test('V2.15-4: Option B 100% cumulative growth promotes BRONZE->SILVER with 80% cap & 0% vehicle impact', () => {
  const res = evaluateCaptainUnifiedRankV215(buildBaseInput(), { featureEnabled: true });
  assert.equal(res.decision, 'PROMOTE');
  assert.equal(res.nextRank, 'SILVER');
  assert.equal(res.tierEntitlement?.activeAdWalletCapacity, 10);
  assert.equal(res.captainRecruitmentMandatory, false);
  assert.equal(res.vehicleExcludedFromCaptainRank, true);
  assert.ok(res.cumulativeGrowthPoints > 300);

  // Favorites floor guard (8 for Silver) prevents 0-favorite promotion even with high trips.
  const noFavs = evaluateCaptainUnifiedRankV215(
    buildBaseInput({ verifiedUniqueFavoritesTotal: 5 }),
    { featureEnabled: true },
  );
  assert.equal(noFavs.decision, 'MAINTAIN');
  assert.equal(noFavs.nextRank, 'BRONZE');
});

test('V2.15-5: Independent Price Burning ladder (10-14.9% amber, >=15% crimson, TAXI exempt, >=2/wk) & red gate (<0.60)', () => {
  assert.equal(classifyOfferPriceDeviationV226({ offeredPrice: 9.1, marketReferenceFare: 10 }).status, 'NORMAL');
  assert.equal(classifyOfferPriceDeviationV226({ offeredPrice: 8.8, marketReferenceFare: 10 }).status, 'AMBER_WARNING');
  assert.equal(classifyOfferPriceDeviationV226({ offeredPrice: 8.5, marketReferenceFare: 10 }).status, 'CRIMSON_BLOCK');
  assert.equal(classifyOfferPriceDeviationV226({ offeredPrice: 5.0, marketReferenceFare: 10, pricingMode: 'TAXI' }).status, 'EXEMPT_TAXI');
  const agg = countRepeatedPriceBurningWeeksV226([1, 2, 0, 3]);
  assert.equal(agg.repeatedWeeksCount, 2);
  assert.equal(agg.isolatedSingleWarningsCount, 1);
  assert.equal(RANK_V215_APPROVED_CONFIG.cleanlinessGateConfig.priceBurningDetectionAuthority, 'SERVER_ONLY');

  const freeze = evaluateCaptainUnifiedRankV215(buildBaseInput({ currentRank: 'SILVER', repeatedPriceBurningWeeksInMonth: 1 }), { featureEnabled: true });
  assert.equal(freeze.decision, 'PROMOTION_FREEZE');
  assert.equal(freeze.nextRank, 'SILVER');

  const reviewPending = evaluateCaptainUnifiedRankV215(buildBaseInput({ currentRank: 'GOLD', repeatedPriceBurningWeeksInMonth: agg.repeatedWeeksCount, reviewConfirmedDemotion: false }), { featureEnabled: true });
  assert.equal(reviewPending.decision, 'ELIGIBILITY_REVIEW');
  assert.equal(reviewPending.reasonCode, 'PRICE_BURNING_2_WEEKS_REVIEW_REQUIRED');
  assert.equal(reviewPending.nextRank, 'GOLD');

  const demote = evaluateCaptainUnifiedRankV215(buildBaseInput({ currentRank: 'GOLD', repeatedPriceBurningWeeksInMonth: agg.repeatedWeeksCount, reviewConfirmedDemotion: true }), { featureEnabled: true });
  assert.equal(demote.decision, 'ONE_STEP_DEMOTE');
  assert.equal(demote.nextRank, 'SILVER');
  assert.ok(demote.cumulativeGrowthPoints >= 220);

  const redGate = evaluateCaptainUnifiedRankV215(buildBaseInput({ currentRank: 'GOLD', monthlyAdCredibility: { compliantRatingsCount: 1, totalRatingsCount: 8 } }), { featureEnabled: true });
  assert.equal(redGate.decision, 'ELIGIBILITY_REVIEW');
  assert.equal(redGate.reasonCode, 'AD_CREDIBILITY_RED_GATE');
});

test('V2.15-6: Sole constitutional 60/30/10 downward engine enforces review confirmation & preserves ledger', () => {
  const highRiskNoConfirm = evaluateCaptainUnifiedRankV215(
    buildBaseInput({
      currentRank: 'PLATINUM',
      previousCumulativeGrowthPoints: 2000,
      parts: [
        { partNumber: 1, uniqueFavorites: 0, qualifiedExecutionTripsCount: 5, adCredibility: { compliantRatingsCount: 7, totalRatingsCount: 10 } },
        { partNumber: 2, uniqueFavorites: 0, qualifiedExecutionTripsCount: 5, adCredibility: { compliantRatingsCount: 7, totalRatingsCount: 10 } },
      ],
      monthlyAdCredibility: { compliantRatingsCount: 7, totalRatingsCount: 10 }, // 30% neg >= 25% (60pts), Bayesian ~0.723 > 0.60 red gate
      previousThreeMonthsTrips: [100, 100, 100], // 90% drop >= 50% (30pts) => 90 >= 70
      reviewConfirmedDemotion: false,
    }),
    { featureEnabled: true },
  );
  assert.equal(highRiskNoConfirm.decision, 'ELIGIBILITY_REVIEW');
  assert.equal(highRiskNoConfirm.nextRank, 'PLATINUM');
  assert.equal(highRiskNoConfirm.downward603010?.weightedDownwardScore, 90);

  const confirmed = evaluateCaptainUnifiedRankV215(
    buildBaseInput({
      currentRank: 'PLATINUM',
      previousCumulativeGrowthPoints: 2000,
      parts: [
        { partNumber: 1, uniqueFavorites: 0, qualifiedExecutionTripsCount: 5, adCredibility: { compliantRatingsCount: 7, totalRatingsCount: 10 } },
        { partNumber: 2, uniqueFavorites: 0, qualifiedExecutionTripsCount: 5, adCredibility: { compliantRatingsCount: 7, totalRatingsCount: 10 } },
      ],
      monthlyAdCredibility: { compliantRatingsCount: 7, totalRatingsCount: 10 },
      previousThreeMonthsTrips: [100, 100, 100],
      reviewConfirmedDemotion: true,
    }),
    { featureEnabled: true },
  );
  assert.equal(confirmed.decision, 'ONE_STEP_DEMOTE');
  assert.equal(confirmed.nextRank, 'GOLD');
  assert.ok(confirmed.cumulativeGrowthPoints >= 2000);
});

test('V2.15-7: Platinum (1 mo + 30 clean days) & decoupled Diamond (2 consecutive mos + 60 clean days) + peer privacy', () => {
  const highParts = [
    { partNumber: 1 as const, uniqueFavorites: 5, qualifiedExecutionTripsCount: 40, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
    { partNumber: 2 as const, uniqueFavorites: 5, qualifiedExecutionTripsCount: 40, adCredibility: { compliantRatingsCount: 9, totalRatingsCount: 10 } },
  ];
  const platOk = evaluateCaptainUnifiedRankV215(buildBaseInput({
    currentRank: 'GOLD', previousCumulativeGrowthPoints: 1800, verifiedUniqueFavoritesTotal: 40, parts: highParts,
    continuity: { consecutiveQualifyingMonthsPrior: 0, previousMonthBestTwoScore: 70, previousMonthAccumulatedPoints: 240, cleanLastThirtyDays: true, cleanLastSixtyDays: false },
  }), { featureEnabled: true });
  assert.equal(platOk.decision, 'PROMOTE');
  assert.equal(platOk.nextRank, 'PLATINUM');

  const platDirty = evaluateCaptainUnifiedRankV215(buildBaseInput({
    currentRank: 'GOLD', previousCumulativeGrowthPoints: 1800, verifiedUniqueFavoritesTotal: 40, parts: highParts,
    continuity: { consecutiveQualifyingMonthsPrior: 0, previousMonthBestTwoScore: 70, previousMonthAccumulatedPoints: 240, cleanLastThirtyDays: false, cleanLastSixtyDays: false },
  }), { featureEnabled: true });
  assert.equal(platDirty.decision, 'MAINTAIN');

  const diamondOneMo = evaluateCaptainUnifiedRankV215(buildBaseInput({
    currentRank: 'PLATINUM', previousCumulativeGrowthPoints: 1800, verifiedUniqueFavoritesTotal: 40, parts: highParts,
    continuity: { consecutiveQualifyingMonthsPrior: 0, previousMonthBestTwoScore: 78, previousMonthAccumulatedPoints: 260, cleanLastThirtyDays: true, cleanLastSixtyDays: true },
  }), { featureEnabled: true });
  assert.equal(diamondOneMo.decision, 'MAINTAIN');

  const diamondNo60 = evaluateCaptainUnifiedRankV215(buildBaseInput({
    currentRank: 'PLATINUM', previousCumulativeGrowthPoints: 1800, verifiedUniqueFavoritesTotal: 40, parts: highParts,
    continuity: { consecutiveQualifyingMonthsPrior: 1, previousMonthBestTwoScore: 78, previousMonthAccumulatedPoints: 260, cleanLastThirtyDays: true, cleanLastSixtyDays: false },
  }), { featureEnabled: true });
  assert.equal(diamondNo60.decision, 'MAINTAIN');

  const diamondOk = evaluateCaptainUnifiedRankV215(buildBaseInput({
    currentRank: 'PLATINUM', previousCumulativeGrowthPoints: 1800, verifiedUniqueFavoritesTotal: 40, parts: highParts,
    continuity: { consecutiveQualifyingMonthsPrior: 1, previousMonthBestTwoScore: 78, previousMonthAccumulatedPoints: 260, cleanLastThirtyDays: true, cleanLastSixtyDays: true },
  }), { featureEnabled: true });
  assert.equal(diamondOk.decision, 'PROMOTE');
  assert.equal(diamondOk.nextRank, 'DIAMOND');
  assert.equal(diamondOk.tierEntitlement?.activeAdWalletCapacity, 50);

  const peer = formatCaptainReferralVisibility({ viewerRelation: 'PEER_INVITEE', fullName: 'Ahmad Ali', atomicId: 'C-900', isQualified: true });
  assert.equal(peer.visibility, 'HIDDEN_ZERO_PEER_VISIBILITY');
  assert.equal(peer.phoneExposed, false);
  const inviter = formatCaptainReferralVisibility({ viewerRelation: 'INVITER', fullName: 'Ahmad Ali', atomicId: 'C-900', isQualified: true });
  assert.equal(inviter.visibility, 'INVITER_MASKED_STATUS_ONLY');
  assert.equal(inviter.displayLabel, 'Ahmad A.');
});

test('V2.15-8: Protocol 14 line limits (<=250), index.ts isolation (3 lines), zero Firebase & zero Ad Nucleus', async () => {
  const fs = await import('node:fs');
  const sourceModules = [
    'src/core/logic/driver-tier/rank-v2-unified-config.ts',
    'src/core/logic/driver-tier/rank-v2-unified-coordinator.ts',
  ];
  for (const f of [...sourceModules, 'src/core/logic/driver-tier/rank-v2-v215.test.ts']) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(src.split('\n').length <= 250, `${f} exceeds 250 lines`);
  }
  for (const f of sourceModules) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /firebase/i);
    assert.doesNotMatch(src, /ad_nuclei|canJoinNucleus/i);
  }
  const barrel = fs.readFileSync('src/core/logic/driver-tier/index.ts', 'utf8');
  assert.equal(barrel.trim().split('\n').length, 3);
  assert.doesNotMatch(barrel, /rank-v2/);
});

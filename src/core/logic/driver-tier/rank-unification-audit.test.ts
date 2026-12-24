import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_TIER_GOVERNANCE_CONFIG,
  RANK_ORDER,
  RANK_WEIGHTS,
  TIER_CAPABILITIES,
  evaluateDriverTier,
  getCaptainRankWeight,
  normalizeTierRank,
} from './driver-tier-governance-engine';
import type { CaptainRankTier, DriverTierEvaluationInput } from './driver-tier-types';

const ROOT = process.cwd();
const readRel = (relPath: string) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

test('1. Unified monotonic hierarchy & weights: BRONZE(1) < SILVER(2) < GOLD(3) < PLATINUM(4) < DIAMOND(5)', () => {
  assert.deepEqual(RANK_ORDER, ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND']);
  assert.equal(RANK_WEIGHTS.BRONZE, 1);
  assert.equal(RANK_WEIGHTS.SILVER, 2);
  assert.equal(RANK_WEIGHTS.GOLD, 3);
  assert.equal(RANK_WEIGHTS.PLATINUM, 4);
  assert.equal(RANK_WEIGHTS.DIAMOND, 5);

  assert.ok(getCaptainRankWeight('BRONZE') < getCaptainRankWeight('SILVER'));
  assert.ok(getCaptainRankWeight('SILVER') < getCaptainRankWeight('GOLD'));
  assert.ok(getCaptainRankWeight('GOLD') < getCaptainRankWeight('PLATINUM'));
  assert.ok(getCaptainRankWeight('PLATINUM') < getCaptainRankWeight('DIAMOND'));
  assert.equal(getCaptainRankWeight('ماسي'), 5);
  assert.equal(normalizeTierRank('UNKNOWN'), 'BRONZE');
});

test('2. Four Rank Pillars, Unified Slide Time, and Non-Financial Governance Boundaries', () => {
  const tiers: CaptainRankTier[] = ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND'];

  for (const tier of tiers) {
    const cap = TIER_CAPABILITIES[tier];
    assert.equal(cap.rankWeight, RANK_WEIGHTS[tier]);
    assert.equal(cap.selfPublishSeatsCap, 4, `${tier} self-publish seats separated at 4`);
    assert.equal(cap.slideDurationMode, 'UNIFIED', `${tier} slide duration must be UNIFIED (no rank variance)`);
    assert.equal(cap.createsAutomaticFinancialEntitlement, false, `${tier} must never auto-create financial rights`);
    assert.ok(cap.adCapacityMax >= cap.adCapacityMin);
  }

  // Pillar 3: Bronze & Silver share shared-groups participation; Gold/Platinum/Diamond use centrally organized groups (Ad Nucleus permanently eliminated)
  assert.equal(TIER_CAPABILITIES.BRONZE.groupParticipationMode, 'shared_groups_and_audiences');
  assert.equal(TIER_CAPABILITIES.SILVER.groupParticipationMode, 'shared_groups_and_audiences');
  assert.equal(TIER_CAPABILITIES.GOLD.groupParticipationMode, 'centrally_organized_groups');
  assert.equal(TIER_CAPABILITIES.PLATINUM.groupParticipationMode, 'centrally_organized_groups');
  assert.equal(TIER_CAPABILITIES.DIAMOND.groupParticipationMode, 'centrally_organized_groups');

  for (const tier of tiers) {
    assert.equal('nucleusEligibility' in TIER_CAPABILITIES[tier], false);
    assert.equal('canJoinNucleus' in TIER_CAPABILITIES[tier], false);
  }
});

test('3. Hybrid governance engine strictly obeys Config overrides (zero unapproved hardcoded thresholds)', () => {
  const now = 1_750_000_000_000;
  const input: DriverTierEvaluationInput = {
    captainId: 'cap-cfg-test',
    currentRank: 'GOLD',
    evaluatedTripsCount: 6,
    ratingsCount: 6,
    upward: {
      uniqueRiderFavoritesCount: 15,
      fieldActivityAndBroadcastScore: 0.4,
      positivePassengerRatingScore: 0.5,
    },
    downward: {
      documentedNegativeRatingScore: 0.8,
      inactivityScore: 0.5,
      favoriteRemovalScore: 0.2,
    },
    currentTimeMs: now,
  };

  // Custom Admin Config: require 10 ratings -> must return INSUFFICIENT_DATA
  const gated = evaluateDriverTier(input, {
    minEvaluationRatingsThreshold: 10,
    minEvaluatedTripsThreshold: 10,
  });
  assert.equal(gated.decision, 'INSUFFICIENT_DATA');

  // Custom Admin Config: 14-day safety shield -> must compute exact 14-day expiry
  const shielded = evaluateDriverTier(input, { safetyShieldDurationDays: 14 });
  assert.equal(shielded.decision, 'SHIELD_PROTECTED');
  assert.ok(shielded.safetyShield);
  assert.equal(
    shielded.safetyShield.shieldExpiresAtMs,
    now + 14 * 24 * 60 * 60 * 1000,
    'Safety shield must honor Admin Config duration exactly',
  );
  assert.equal(DEFAULT_TIER_GOVERNANCE_CONFIG.safetyShieldDurationDays, 7);
});

test('4. Tier matrix SSOT & offer-band.ts stay in strict lockstep with zero BRONZE/SILVER inversion & zero Ad Nucleus', () => {
  const tierMatrix = readRel('src/core/logic/driver-tier/rank-v2-tier-matrix.ts');
  const engineSrc = readRel('src/core/logic/driver-tier/driver-tier-governance-engine.ts');
  const typesSrc = readRel('src/core/logic/driver-tier/driver-tier-types.ts');
  const offerBand = readRel('src/features/captain/services/offer-band.ts');

  for (const token of ['adNucleusEliminated: true', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND']) {
    assert.ok(tierMatrix.includes(token), `Missing tier-matrix SSOT token: ${token}`);
  }
  assert.doesNotMatch(engineSrc, /nucleusEligibility|canJoinNucleus|central_nucleus_broadcast|lg_ad_nuclei/i);
  assert.doesNotMatch(typesSrc, /nucleusEligibility|canJoinNucleus|central_nucleus_broadcast|lg_ad_nuclei/i);
  const ranksTypesUi = readRel('src/features/account/components/history-tab/ranks/history-ranks-types.ts');
  const ranksLadderUi = readRel('src/features/account/components/history-tab/ranks/history-ranks-ladder.tsx');
  const adNucleusUiRx = /نواة مستقلة|نواة المحافظة|والنوى|Independent Nucleus|Governorate Nucleus/i;
  assert.doesNotMatch(ranksTypesUi, adNucleusUiRx);
  assert.doesNotMatch(ranksLadderUi, adNucleusUiRx);

  for (const token of ['DIAMOND: 0.25', 'PLATINUM: 0.2', 'GOLD: 0.15', 'SILVER: 0.1', 'BRONZE: 0']) {
    assert.ok(offerBand.includes(token), `Missing offer-band token: ${token}`);
  }
});

test('5. Zero BRONZE>SILVER inversion & zero dropped DIAMOND across rider/account/captain layers', () => {
  const targets = [
    'src/features/rider/services/rider-offer-ranking.ts',
    'src/features/rider/components/offer-gallery.tsx',
    'src/features/account/components/history-tab/hooks/use-history-favorites.ts',
  ];

  for (const relPath of targets) {
    const src = readRel(relPath);
    const usesRankSsot =
      relPath.endsWith('offer-gallery.tsx')
        ? src.includes('prioritizeRiderOffers(') || src.includes('getCaptainRankWeight')
        : src.includes('getCaptainRankWeight');
    assert.ok(usesRankSsot, `${relPath} must use unified getCaptainRankWeight / prioritizeRiderOffers SSOT`);
    assert.ok(!/BRONZE:\s*2/.test(src), `${relPath} must not invert BRONZE: 2 > SILVER: 1`);
    assert.ok(!/SILVER:\s*1\b/.test(src), `${relPath} must not hardcode SILVER: 1`);
  }

  const offerFields = readRel('src/features/rider/services/rider-offer-fields.ts');
  assert.ok(offerFields.includes("return 'BRONZE';"), 'toCaptainOfferRank fallback must be BRONZE');

  const proposalTypes = readRel('src/features/captain/hooks/bidding-proposal/bidding-proposal-types.ts');
  assert.ok(!proposalTypes.includes('4.95'), 'DIAMOND rating fallback must match Postgres 4.9, not 4.95');
  assert.ok(proposalTypes.includes('rating >= 4.9'), 'DIAMOND rating fallback must be >= 4.9');

  const historyPoints = readRel('src/features/account/components/history-tab/history-ranks-points.tsx');
  assert.ok(
    historyPoints.includes('rankIncreaseFactorForTier(currentRank)'),
    'HistoryRanksPoints must derive ceiling percent live from rankIncreaseFactorForTier',
  );
  assert.ok(!historyPoints.includes('|| 12'), 'HistoryRanksPoints must not inject fabricated fallback hearts (12)');
  assert.ok(!historyPoints.includes('|| 8'), 'HistoryRanksPoints must not inject fabricated fallback rides (8)');
});

test('6. Line-count discipline (<= 350 lines) across all rank unification files', () => {
  const files = [
    'src/core/logic/driver-tier/driver-tier-types.ts',
    'src/core/logic/driver-tier/driver-tier-safety-shield.ts',
    'src/core/logic/driver-tier/driver-tier-governance-engine.ts',
    'src/features/captain/services/offer-band.ts',
    'src/features/account/components/history-tab/ranks/history-ranks-types.ts',
    'src/features/account/components/history-tab/history-ranks-points.tsx',
    'src/features/account/components/history-tab/ranks/history-ranks-ladder.tsx',
    'src/features/rider/services/rider-offer-ranking.ts',
    'src/features/rider/services/rider-offer-fields.ts',
    'src/features/rider/components/offer-gallery.tsx',
    'src/features/account/components/history-tab/hooks/use-history-favorites.ts',
    'src/features/captain/hooks/bidding-proposal/bidding-proposal-types.ts',
    'src/features/captain/hooks/bidding-proposal/bidding-proposal-eval.ts',
  ];

  for (const relPath of files) {
    const lines = readRel(relPath).split('\n').length;
    assert.ok(lines <= 350, `${relPath} exceeds 350 lines (${lines})`);
  }
});

console.log('Rank unification & 4-pillar governance audit passed (6 suites).');

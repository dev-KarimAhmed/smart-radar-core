import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RANK_ENGINE_V2_DEFAULT_ENABLED } from './rank-v2-types';
import {
  CAMPAIGN_WATERFALL_INVARIANTS,
  CAMPAIGN_WATERFALL_ORDER,
  createPendingWaterfallConfig,
  evaluateCorporateCampaignWaterfall,
} from './rank-v2-campaign-waterfall';
import {
  BRONZE_MIN_STABLE_QUALIFIED_RIDERS,
  TIER_PROGRESSION_V25_INVARIANTS,
  createPendingBronzeConfig,
  evaluateBronzeActivationGate,
  evaluateTierPromotionCleanlinessGate,
  formatCaptainReferralVisibility,
  maskCaptainDisplayName,
} from './rank-v2-tier-progression-gates';

const ON = { featureEnabled: true } as const;

const WATERFALL_CFG = {
  priorityWindowHoursByRank: { DIAMOND: 6, PLATINUM: 4, GOLD: 3, SILVER: 2, BRONZE: 0 },
  minFillRatioToHoldTier: 0.6,
  minRecentEngagementScore: 0.5,
  minAdCredibilityGate: 0.7,
} as const;

test('V2.5 Test 1: Feature Flag locked OFF by default & null config fails closed', () => {
  assert.equal(RANK_ENGINE_V2_DEFAULT_ENABLED, false);
  assert.equal(
    evaluateCorporateCampaignWaterfall({ campaignId: 'CMP-1', requiredCampaignSlots: 2, candidates: [] }, WATERFALL_CFG).status,
    'ENGINE_DISABLED',
  );
  assert.equal(
    evaluateCorporateCampaignWaterfall({ campaignId: 'CMP-1', requiredCampaignSlots: 2, candidates: [] }, createPendingWaterfallConfig(), ON).status,
    'CONFIG_PENDING_APPROVAL',
  );
  assert.equal(
    evaluateBronzeActivationGate(
      { captainAtomicId: 'C-1', qualifiedStableRidersCount: 5, realFieldTripsCount: 1, adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 } },
      createPendingBronzeConfig(),
    ).status,
    'ENGINE_DISABLED',
  );
  assert.equal(
    evaluateTierPromotionCleanlinessGate({ targetRank: 'SILVER', repeatedPriceBurningWeeksInMonth: 0 }).status,
    'ENGINE_DISABLED',
  );
});

test('V2.5 Test 2: Waterfall spills immediately on 0-eligible/out-of-scope Diamond and respects engagement/wallet filters', () => {
  assert.deepEqual(CAMPAIGN_WATERFALL_ORDER, ['DIAMOND', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE']);
  assert.equal(CAMPAIGN_WATERFALL_INVARIANTS.adNucleusEliminated, true);
  assert.equal(CAMPAIGN_WATERFALL_INVARIANTS.slideDurationMode, 'UNIFIED');
  assert.equal(CAMPAIGN_WATERFALL_INVARIANTS.createsAutomaticFinancialEntitlement, false);

  const res = evaluateCorporateCampaignWaterfall(
    {
      campaignId: 'CMP-AMMAN-1',
      requiredCampaignSlots: 3,
      candidates: [
        // Diamond out of geo scope -> filtered out -> instant 0-wait spillover
        { captainAtomicId: 'C-D1', currentRank: 'DIAMOND', geoScopeMatches: false, availableWalletSlots: 5, recentEngagementScore: 0.9, adCredibilityScore: 0.95, priorityScore: 0.95 },
        // Platinum low engagement -> filtered out
        { captainAtomicId: 'C-P1', currentRank: 'PLATINUM', geoScopeMatches: true, availableWalletSlots: 3, recentEngagementScore: 0.2, adCredibilityScore: 0.9, priorityScore: 0.85 },
        // Platinum eligible (1/3 = 33% < 60% hold ratio) -> immediate capacity spillover to Gold
        { captainAtomicId: 'C-P2', currentRank: 'PLATINUM', geoScopeMatches: true, availableWalletSlots: 2, recentEngagementScore: 0.8, adCredibilityScore: 0.9, priorityScore: 0.88 },
        // Gold eligible x2 -> fills remaining 2 slots
        { captainAtomicId: 'C-G1', currentRank: 'GOLD', geoScopeMatches: true, availableWalletSlots: 2, recentEngagementScore: 0.75, adCredibilityScore: 0.85, priorityScore: 0.72 },
        { captainAtomicId: 'C-G2', currentRank: 'GOLD', geoScopeMatches: true, availableWalletSlots: 1, recentEngagementScore: 0.8, adCredibilityScore: 0.88, priorityScore: 0.79 },
      ],
    },
    WATERFALL_CFG,
    ON,
  );
  assert.equal(res.status, 'CAMPAIGN_FULLY_ALLOCATED');
  assert.equal(res.remainingUnfilledSlots, 0);
  assert.deepEqual(res.allocatedCaptains.map((c) => c.captainAtomicId), ['C-P2', 'C-G2', 'C-G1']);
  assert.equal(res.tierTrace[0].spilloverReason, 'WATERFALL_SPILLOVER_CAPACITY_EXHAUSTED');
  assert.equal(res.tierTrace[1].spilloverReason, 'WATERFALL_SPILLOVER_CAPACITY_EXHAUSTED');
  assert.equal(res.allocatedCaptains[0].slideDurationMode, 'UNIFIED');
  assert.equal(res.allocatedCaptains[0].createsAutomaticFinancialEntitlement, false);
});

test('V2.5 Test 3: Waterfall holds briefly when fillRatio>=minFill within window, then spills over once window elapses', () => {
  const candidates = [
    { captainAtomicId: 'C-D1', currentRank: 'DIAMOND' as const, geoScopeMatches: true, availableWalletSlots: 2, recentEngagementScore: 0.9, adCredibilityScore: 0.95, priorityScore: 0.95 },
    { captainAtomicId: 'C-D2', currentRank: 'DIAMOND' as const, geoScopeMatches: true, availableWalletSlots: 2, recentEngagementScore: 0.85, adCredibilityScore: 0.9, priorityScore: 0.9 },
    { captainAtomicId: 'C-P1', currentRank: 'PLATINUM' as const, geoScopeMatches: true, availableWalletSlots: 2, recentEngagementScore: 0.85, adCredibilityScore: 0.9, priorityScore: 0.85 },
  ];
  // 2/3 = 66.7% >= 60% and elapsed 2h < 6h -> holds in Diamond
  const held = evaluateCorporateCampaignWaterfall(
    { campaignId: 'CMP-2', requiredCampaignSlots: 3, elapsedHoursByRank: { DIAMOND: 2 }, candidates },
    WATERFALL_CFG,
    ON,
  );
  assert.equal(held.status, 'HOLDING_IN_HIGHER_TIER_WINDOW');
  assert.deepEqual(held.allocatedCaptains.map((c) => c.captainAtomicId), ['C-D1', 'C-D2']);
  assert.equal(held.remainingUnfilledSlots, 1);

  // Elapsed 6h >= 6h -> spills over to Platinum and fills 3rd slot
  const spilled = evaluateCorporateCampaignWaterfall(
    { campaignId: 'CMP-2', requiredCampaignSlots: 3, elapsedHoursByRank: { DIAMOND: 6 }, candidates },
    WATERFALL_CFG,
    ON,
  );
  assert.equal(spilled.status, 'CAMPAIGN_FULLY_ALLOCATED');
  assert.deepEqual(spilled.allocatedCaptains.map((c) => c.captainAtomicId), ['C-D1', 'C-D2', 'C-P1']);
  assert.equal(spilled.tierTrace[0].spilloverReason, 'WATERFALL_SPILLOVER_WINDOW_ELAPSED');
});

test('V2.5 Test 4: Bronze Activation requires >=5 verified riders + real trip, rejects dummy captain links, shields <5 ratings', () => {
  assert.equal(BRONZE_MIN_STABLE_QUALIFIED_RIDERS, 5);
  assert.equal(TIER_PROGRESSION_V25_INVARIANTS.dummyCaptainLinksCountForBronze, false);

  // 4 verified riders + 10 unverified dummy captain links -> REJECTED
  const blockedDummy = evaluateBronzeActivationGate(
    {
      captainAtomicId: 'C-10',
      qualifiedStableRidersCount: 4,
      realFieldTripsCount: 2,
      unverifiedCaptainLinksCount: 10,
      adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 0 },
    },
    { minBronzeAdCredibility: 0.6 },
    ON,
  );
  assert.equal(blockedDummy.status, 'BRONZE_PENDING_VERIFIED_RIDERS');
  assert.equal(blockedDummy.bronzeActivated, false);
  assert.equal(blockedDummy.dummyCaptainLinksIgnored, true);

  // 5 verified riders + 1 real trip + 1 negative rating (total 1 < 5 shield) -> PROTECTED & ACTIVATED
  const starterShielded = evaluateBronzeActivationGate(
    {
      captainAtomicId: 'C-11',
      qualifiedStableRidersCount: 5,
      realFieldTripsCount: 1,
      adCredibility: { compliantRatingsCount: 0, totalRatingsCount: 1 },
    },
    { minBronzeAdCredibility: 0.6 },
    ON,
  );
  assert.equal(starterShielded.status, 'BRONZE_ACTIVATED_VERIFIED');
  assert.equal(starterShielded.bronzeActivated, true);
  assert.equal(starterShielded.credibilityShieldApplied, true);

  // 5+ ratings with low credibility -> BLOCKED
  const lowCred = evaluateBronzeActivationGate(
    {
      captainAtomicId: 'C-12',
      qualifiedStableRidersCount: 5,
      realFieldTripsCount: 3,
      adCredibility: { compliantRatingsCount: 1, totalRatingsCount: 6 },
    },
    { minBronzeAdCredibility: 0.6 },
    ON,
  );
  assert.equal(lowCred.status, 'BRONZE_BLOCKED_AD_CREDIBILITY');
  assert.equal(lowCred.bronzeActivated, false);
});

test('V2.5 Test 5: Promotion cleanliness aligns Record 14 price burning & decouples Diamond across all ranks', () => {
  // Single isolated warning (0 repeated weeks) + 0 recruited captains -> CLEAR for Silver/Gold/Platinum/Diamond
  for (const targetRank of ['SILVER', 'GOLD', 'PLATINUM', 'DIAMOND'] as const) {
    const clear = evaluateTierPromotionCleanlinessGate(
      { targetRank, repeatedPriceBurningWeeksInMonth: 0, isolatedSinglePriceWarningsCount: 1, recruitedCaptainsCount: 0 },
      ON,
    );
    assert.equal(clear.status, 'PROMOTION_CLEANLINESS_CLEAR');
    assert.equal(clear.eligibleToProceedToScoreCheck, true);
    assert.equal(clear.captainRecruitmentMandatory, false);
    assert.equal(clear.diamondDeferredUntilSpreadLink, false);
  }

  // Repeated price burning (>=1 week in month) -> FREEZE
  const frozen = evaluateTierPromotionCleanlinessGate({ targetRank: 'SILVER', repeatedPriceBurningWeeksInMonth: 1 }, ON);
  assert.equal(frozen.status, 'PROMOTION_CLEANLINESS_BLOCKED_PRICE_BURNING');
  assert.equal(frozen.eligibleToProceedToScoreCheck, false);
  assert.equal(TIER_PROGRESSION_V25_INVARIANTS.diamondSpreadLinkGate, 'DECOUPLED_FIELD_EXCELLENCE_ONLY');
});

test('V2.5 Test 6: Privacy guard enforces ZERO peer-to-peer visibility and masked inviter-only display', () => {
  assert.equal(maskCaptainDisplayName('أحمد محمد علي'), 'أحمد م.');
  const peer = formatCaptainReferralVisibility({ viewerRelation: 'PEER_INVITEE', fullName: 'أحمد محمد علي', atomicId: 'C-202', isQualified: true });
  assert.equal(peer.visibility, 'HIDDEN_ZERO_PEER_VISIBILITY');
  assert.equal(peer.displayLabel, null);
  assert.equal(peer.phoneExposed, false);

  const inviter = formatCaptainReferralVisibility({ viewerRelation: 'INVITER', fullName: 'أحمد محمد علي', atomicId: 'C-202', isQualified: true });
  assert.equal(inviter.visibility, 'INVITER_MASKED_STATUS_ONLY');
  assert.equal(inviter.displayLabel, 'أحمد م.');
  assert.equal(inviter.qualificationStatus, 'QUALIFIED');
  assert.equal(inviter.fullNameExposed, false);
  assert.equal(inviter.phoneExposed, false);
});

test('V2.5 Test 7: Protocol (14) <=250 lines, index.ts isolation, zero Firebase, zero cancelled Ad Nucleus tokens', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const file of ['rank-v2-campaign-waterfall.ts', 'rank-v2-tier-progression-gates.ts', 'rank-v2-v25.test.ts']) {
    const content = fs.readFileSync(path.join(dir, file), 'utf8');
    const lines = content.split('\n').length;
    assert.ok(lines <= 250, `${file} exceeds 250 lines (${lines})`);
    if (!file.endsWith('.test.ts')) {
      assert.doesNotMatch(content, /firebase|firestore|ad_nuclei|lg_ad_nuclei|canJoinNucleus/i);
    }
  }
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'index.ts'), 'utf8'), /rank-v2-/);
});

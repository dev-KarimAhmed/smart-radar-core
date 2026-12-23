import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RANK_ENGINE_V2_DEFAULT_ENABLED } from './rank-v2-types';
import {
  RANK_V2_APPROVED_BASE_WALLET_CAPACITY,
  RANK_V2_APPROVED_TIER_MATRIX,
  RANK_V2_TIER_MATRIX_INVARIANTS,
  evaluateCaptainRankGeoScopeMatch,
  getApprovedRankTierSpec,
  type RankV2CaptainGeoProfile,
} from './rank-v2-tier-matrix';
import {
  AD_WALLET_CONSTITUTIONAL_INVARIANTS,
  createApprovedBaseAdWalletConfig,
  evaluateAdWalletCapacity,
} from './rank-v2-ad-wallet-campaigns';
import {
  CAMPAIGN_WATERFALL_INVARIANTS,
  evaluateCorporateCampaignWaterfall,
} from './rank-v2-campaign-waterfall';

const ON = { featureEnabled: true } as const;

const CAPTAIN_AMMAN_QASABAH: RankV2CaptainGeoProfile = {
  homeDistrictId: 'DIST-AMMAN-QASABAH',
  homeGovernorateId: 'GOV-AMMAN',
  countryCode: 'JO',
  adjacentDistrictIds: ['DIST-AMMAN-MARKA', 'DIST-ZARQA-RUSAIFA'],
  adjacentGovernorateIds: ['GOV-ZARQA', 'GOV-BALQA', 'GOV-MADABA'],
};

test('V2.7 Test 1: Feature Flag locked OFF by default for SSOT geographic scope matcher', () => {
  assert.equal(RANK_ENGINE_V2_DEFAULT_ENABLED, false);
  const res = evaluateCaptainRankGeoScopeMatch({
    rank: 'DIAMOND',
    captainGeo: CAPTAIN_AMMAN_QASABAH,
    campaignGeo: { isNationwide: true, countryCode: 'JO' },
  });
  assert.equal(res.status, 'ENGINE_DISABLED');
  assert.equal(res.featureEnabled, false);
  assert.equal(res.matches, false);
  assert.equal(res.isOperationalEntitlementOnly, true);
  assert.equal(res.isPurchasableSubscription, false);
});

test('V2.7 Test 2: Exact approved 5-tier active ad wallet capacities (5/10/20/25/50) and operational-only invariants', () => {
  assert.deepEqual(RANK_V2_APPROVED_BASE_WALLET_CAPACITY, {
    BRONZE: 5,
    SILVER: 10,
    GOLD: 20,
    PLATINUM: 25,
    DIAMOND: 50,
  });
  assert.equal(RANK_V2_TIER_MATRIX_INVARIANTS.isOperationalEntitlementOnly, true);
  assert.equal(RANK_V2_TIER_MATRIX_INVARIANTS.isPurchasableSubscription, false);
  assert.equal(RANK_V2_TIER_MATRIX_INVARIANTS.adNucleusEliminated, true);
  assert.equal(RANK_V2_TIER_MATRIX_INVARIANTS.slideDurationMode, 'UNIFIED');
  assert.equal(RANK_V2_TIER_MATRIX_INVARIANTS.createsAutomaticFinancialEntitlement, false);

  assert.equal(getApprovedRankTierSpec('BRONZE').displayName.ar, 'برونزي');
  assert.equal(getApprovedRankTierSpec('SILVER').displayName.en, 'Silver');
  assert.equal(getApprovedRankTierSpec('GOLD').geographicScope, 'HOME_GOVERNORATE_AND_ADJACENT_DISTRICTS');
  assert.equal(getApprovedRankTierSpec('PLATINUM').geographicScope, 'HOME_GOVERNORATE_AND_ADJACENT_GOVERNORATES');
  assert.equal(getApprovedRankTierSpec('DIAMOND').geographicScope, 'NATIONWIDE');
  assert.equal(Object.keys(RANK_V2_APPROVED_TIER_MATRIX).length, 5);
});

test('V2.7 Test 3: BRONZE & SILVER geographic boundaries strictly enforce district vs adjacent districts', () => {
  const home = { targetDistrictId: 'DIST-AMMAN-QASABAH', targetGovernorateId: 'GOV-AMMAN', countryCode: 'JO' };
  const adjDist = { targetDistrictId: 'DIST-AMMAN-MARKA', targetGovernorateId: 'GOV-AMMAN', countryCode: 'JO' };
  const otherGovDist = { targetDistrictId: 'DIST-AMMAN-SAHAB', targetGovernorateId: 'GOV-AMMAN', countryCode: 'JO' };

  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'BRONZE', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: home }, ON).matches, true);
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'BRONZE', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: adjDist }, ON).matches, false);

  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'SILVER', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: home }, ON).matches, true);
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'SILVER', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: adjDist }, ON).matches, true);
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'SILVER', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: otherGovDist }, ON).matches, false);
});

test('V2.7 Test 4: GOLD vs PLATINUM vs DIAMOND strict 5-tier geographic discrimination', () => {
  const sameGovOtherDist = { targetDistrictId: 'DIST-AMMAN-SAHAB', targetGovernorateId: 'GOV-AMMAN', countryCode: 'JO' };
  const adjDistOtherGov = { targetDistrictId: 'DIST-ZARQA-RUSAIFA', targetGovernorateId: 'GOV-ZARQA', countryCode: 'JO' };
  const farDistInAdjGov = { targetDistrictId: 'DIST-ZARQA-HASHEMIYA', targetGovernorateId: 'GOV-ZARQA', countryCode: 'JO' };
  const farGov = { targetDistrictId: 'DIST-AQABA-CENTER', targetGovernorateId: 'GOV-AQABA', countryCode: 'JO' };

  // GOLD: home governorate + adjacent districts ONLY (rejects non-adjacent district in adjacent governorate)
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'GOLD', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: sameGovOtherDist }, ON).matches, true);
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'GOLD', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: adjDistOtherGov }, ON).matches, true);
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'GOLD', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: farDistInAdjGov }, ON).matches, false);

  // PLATINUM: home governorate + adjacent governorates (matches farDistInAdjGov, rejects farGov Aqaba)
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'PLATINUM', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: farDistInAdjGov }, ON).matches, true);
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'PLATINUM', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: farGov }, ON).matches, false);

  // DIAMOND: nationwide (matches Aqaba)
  assert.equal(evaluateCaptainRankGeoScopeMatch({ rank: 'DIAMOND', captainGeo: CAPTAIN_AMMAN_QASABAH, campaignGeo: farGov }, ON).matches, true);
});

test('V2.7 Test 5: Ad Wallet approved base config seeds 5/10/20/25/50, attaches geographicScope, and fails closed on null expansion', () => {
  assert.equal(AD_WALLET_CONSTITUTIONAL_INVARIANTS.isOperationalEntitlementOnly, true);
  assert.equal(AD_WALLET_CONSTITUTIONAL_INVARIANTS.isPurchasableSubscription, false);

  const approvedPending = createApprovedBaseAdWalletConfig();
  assert.deepEqual(approvedPending.baseCapacityByRank, { BRONZE: 5, SILVER: 10, GOLD: 20, PLATINUM: 25, DIAMOND: 50 });
  const pendingRes = evaluateAdWalletCapacity(
    { captainAtomicId: 'C-501', currentRank: 'PLATINUM', qualifiedSubscribersCount: 20 },
    approvedPending,
    ON,
  );
  assert.equal(pendingRes.status, 'CONFIG_PENDING_APPROVAL');
  assert.equal(pendingRes.geographicScope, 'HOME_GOVERNORATE_AND_ADJACENT_GOVERNORATES');

  const calc = evaluateAdWalletCapacity(
    { captainAtomicId: 'C-501', currentRank: 'PLATINUM', qualifiedSubscribersCount: 15 },
    {
      ...approvedPending,
      maxExpansionCapByRank: { BRONZE: 0, SILVER: 0, GOLD: 0, PLATINUM: 0, DIAMOND: 0 },
      selfPublishCapByRank: { BRONZE: 4, SILVER: 4, GOLD: 4, PLATINUM: 4, DIAMOND: 4 },
      subscribersPerExtraSlot: 5,
    },
    ON,
  );
  assert.equal(calc.status, 'CAPACITY_CALCULATED');
  assert.equal(calc.baseRankCapacity, 25);
  assert.equal(calc.totalCorporateWalletCapacity, 25);
  assert.equal(calc.geographicScope, 'HOME_GOVERNORATE_AND_ADJACENT_GOVERNORATES');
});

test('V2.7 Test 6: Corporate Campaign Waterfall computes SSOT geo eligibility when geo profiles are supplied', () => {
  assert.equal(CAMPAIGN_WATERFALL_INVARIANTS.isOperationalEntitlementOnly, true);
  assert.equal(CAMPAIGN_WATERFALL_INVARIANTS.isPurchasableSubscription, false);

  const res = evaluateCorporateCampaignWaterfall(
    {
      campaignId: 'CMP-ZARQA-FAR',
      requiredCampaignSlots: 3,
      elapsedHoursByRank: { DIAMOND: 6, PLATINUM: 4 },
      campaignGeoTarget: { targetDistrictId: 'DIST-ZARQA-HASHEMIYA', targetGovernorateId: 'GOV-ZARQA', countryCode: 'JO' },
      candidates: [
        // PLATINUM in Amman -> Zarqa is adjacent governorate -> ELIGIBLE (even though raw boolean was false!)
        { captainAtomicId: 'C-PLAT', currentRank: 'PLATINUM', geoScopeMatches: false, captainGeoProfile: CAPTAIN_AMMAN_QASABAH, availableWalletSlots: 5, recentEngagementScore: 0.9, adCredibilityScore: 0.9, priorityScore: 0.9 },
        // GOLD in Amman -> Hashemiya is NOT an adjacent district -> REJECTED by SSOT (even though raw boolean was true!)
        { captainAtomicId: 'C-GOLD', currentRank: 'GOLD', geoScopeMatches: true, captainGeoProfile: CAPTAIN_AMMAN_QASABAH, availableWalletSlots: 5, recentEngagementScore: 0.9, adCredibilityScore: 0.9, priorityScore: 0.85 },
        // DIAMOND in Aqaba -> nationwide -> ELIGIBLE
        {
          captainAtomicId: 'C-DIAM',
          currentRank: 'DIAMOND',
          geoScopeMatches: false,
          captainGeoProfile: { homeDistrictId: 'DIST-AQABA-CENTER', homeGovernorateId: 'GOV-AQABA', countryCode: 'JO' },
          availableWalletSlots: 10,
          recentEngagementScore: 0.95,
          adCredibilityScore: 0.95,
          priorityScore: 0.95,
        },
      ],
    },
    {
      priorityWindowHoursByRank: { DIAMOND: 6, PLATINUM: 4, GOLD: 3, SILVER: 2, BRONZE: 0 },
      minFillRatioToHoldTier: 0.5,
      minRecentEngagementScore: 0.5,
      minAdCredibilityGate: 0.7,
    },
    ON,
  );
  assert.equal(res.status, 'CAMPAIGN_PARTIALLY_ALLOCATED_EXHAUSTED');
  assert.deepEqual(res.allocatedCaptains.map((c) => c.captainAtomicId), ['C-DIAM', 'C-PLAT']);
  assert.equal(res.remainingUnfilledSlots, 1);
  assert.equal(res.tierTrace.find((t) => t.tier === 'GOLD')?.eligibleCandidatesCount, 0);
});

test('V2.7 Test 7: Protocol (14) <=250 lines, index.ts isolation, zero Firebase, zero Ad Nucleus, zero excuses', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const file of ['rank-v2-tier-matrix.ts', 'rank-v2-ad-wallet-campaigns.ts', 'rank-v2-campaign-waterfall.ts', 'rank-v2-v27.test.ts']) {
    const content = fs.readFileSync(path.join(dir, file), 'utf8');
    const lines = content.split('\n').length;
    assert.ok(lines <= 250, `${file} exceeds 250 lines (${lines})`);
    if (!file.endsWith('.test.ts')) {
      assert.doesNotMatch(content, /firebase|firestore|ad_nuclei|lg_ad_nuclei|canJoinNucleus|excusedPause/i);
    }
  }
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'index.ts'), 'utf8'), /rank-v2-/);
});

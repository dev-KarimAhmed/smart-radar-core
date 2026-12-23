import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RANK_ENGINE_V2_DEFAULT_ENABLED } from './rank-v2-types';
import {
  QUALIFIED_TRIP_MODE,
  REFERRAL_V2_CONSTITUTIONAL_INVARIANTS,
  evaluateManualRiderFavoriteChoice,
  evaluateQualifiedReferral,
} from './rank-v2-qualified-referral';
import {
  AD_WALLET_CONSTITUTIONAL_INVARIANTS,
  createPendingAdWalletConfig,
  createPendingCampaignPriorityConfig,
  evaluateAdWalletCapacity,
  rankCaptainsForCorporateCampaign,
} from './rank-v2-ad-wallet-campaigns';

const ON = { featureEnabled: true } as const;

test('V2.4 Test 1: Feature Flag locked OFF by default across all V2.4 evaluators', () => {
  assert.equal(RANK_ENGINE_V2_DEFAULT_ENABLED, false);
  const r = evaluateQualifiedReferral({
    captainAtomicId: 'C-1001',
    inviteeAtomicId: 'R-2001',
    inviteeRole: 'RIDER',
    agreedExecutionUncompletedTripsCount: 1,
    completedTripsCount: 0,
    networkWideLinkCaptainByRider: {},
    networkWideCreditedRiderIds: [],
  });
  assert.equal(r.featureEnabled, false);
  assert.equal(r.status, 'ENGINE_DISABLED');
  assert.equal(
    evaluateAdWalletCapacity({ captainAtomicId: 'C-1001', currentRank: 'GOLD', qualifiedSubscribersCount: 15 }, createPendingAdWalletConfig()).status,
    'ENGINE_DISABLED',
  );
  assert.equal(rankCaptainsForCorporateCampaign([], createPendingCampaignPriorityConfig()).status, 'ENGINE_DISABLED');
});

test('V2.4 Test 2: Gap #1 — RIDER-only & blocks CAPTAIN/DRIVER, self-referral, and blocked accounts', () => {
  for (const role of ['CAPTAIN', 'DRIVER'] as const) {
    const blocked = evaluateQualifiedReferral(
      {
        captainAtomicId: 'C-1001',
        inviteeAtomicId: 'C-1002',
        inviteeRole: role,
        agreedExecutionUncompletedTripsCount: 5,
        completedTripsCount: 5,
        networkWideLinkCaptainByRider: {},
        networkWideCreditedRiderIds: [],
      },
      ON,
    );
    assert.equal(blocked.status, 'CAPTAIN_TO_CAPTAIN_DEFERRED_BLOCKED');
    assert.equal(blocked.isQualifiedSubscriber, false);
    assert.equal(blocked.linkFavoriteSeedGranted, false);
  }
  assert.equal(
    evaluateQualifiedReferral(
      {
        captainAtomicId: 'C-1001',
        inviteeAtomicId: 'C-1001',
        inviteeRole: 'RIDER',
        agreedExecutionUncompletedTripsCount: 1,
        completedTripsCount: 0,
        networkWideLinkCaptainByRider: {},
        networkWideCreditedRiderIds: [],
      },
      ON,
    ).status,
    'SELF_REFERRAL_BLOCKED',
  );
  assert.equal(
    evaluateQualifiedReferral(
      {
        captainAtomicId: 'C-1001',
        inviteeAtomicId: 'R-2002',
        inviteeRole: 'RIDER',
        isBlockedOrRestricted: true,
        agreedExecutionUncompletedTripsCount: 2,
        completedTripsCount: 2,
        networkWideLinkCaptainByRider: {},
        networkWideCreditedRiderIds: [],
      },
      ON,
    ).status,
    'ACCOUNT_OR_BLOCK_RESTRICTED',
  );
});

test('V2.4 Test 3: Gap #2 — Eliminates 10-day zero-trip illusion; accepts agreed-execution OR completed trips', () => {
  assert.equal(QUALIFIED_TRIP_MODE, 'AGREED_EXECUTION_OR_COMPLETED');
  assert.equal(REFERRAL_V2_CONSTITUTIONAL_INVARIANTS.zeroTripSignupActiveWindowDays, 0);
  assert.equal(REFERRAL_V2_CONSTITUTIONAL_INVARIANTS.adViewCountsAsActivity, false);

  const zeroTrip = evaluateQualifiedReferral(
    {
      captainAtomicId: 'C-1001',
      inviteeAtomicId: 'R-3001',
      inviteeRole: 'RIDER',
      agreedExecutionUncompletedTripsCount: 0,
      completedTripsCount: 0,
      adViewsOrClientPingsCount: 500,
      networkWideLinkCaptainByRider: {},
      networkWideCreditedRiderIds: [],
    },
    ON,
  );
  assert.equal(zeroTrip.status, 'PENDING_FIRST_REAL_TRIP');
  assert.equal(zeroTrip.isActiveByRealTrip, false);
  assert.equal(zeroTrip.isQualifiedSubscriber, false);
  assert.equal(zeroTrip.linkFavoriteSeedGranted, true);

  const agreedTrip = evaluateQualifiedReferral(
    {
      captainAtomicId: 'C-1001',
      inviteeAtomicId: 'R-3001',
      inviteeRole: 'RIDER',
      agreedExecutionUncompletedTripsCount: 1,
      completedTripsCount: 0,
      networkWideLinkCaptainByRider: zeroTrip.updatedLinkCaptainByRider,
      networkWideCreditedRiderIds: zeroTrip.updatedNetworkWideCreditedRiderIds,
    },
    ON,
  );
  assert.equal(agreedTrip.status, 'QUALIFIED_SUBSCRIBER_CREDITED');
  assert.equal(agreedTrip.isActiveByRealTrip, true);
  assert.equal(agreedTrip.linkFavoriteSeedGranted, false);

  const completedTrip = evaluateQualifiedReferral(
    {
      captainAtomicId: 'C-1001',
      inviteeAtomicId: 'R-3002',
      inviteeRole: 'RIDER',
      agreedExecutionUncompletedTripsCount: 0,
      completedTripsCount: 1,
      networkWideLinkCaptainByRider: agreedTrip.updatedLinkCaptainByRider,
      networkWideCreditedRiderIds: agreedTrip.updatedNetworkWideCreditedRiderIds,
    },
    ON,
  );
  assert.equal(completedTrip.status, 'QUALIFIED_SUBSCRIBER_CREDITED');
  assert.equal(completedTrip.linkFavoriteSeedGranted, true);
});

test('V2.4 Test 4: Gap #3 + Constitutional Rule — Network-wide 1-time link favorite & credit; manual choice ALWAYS free', () => {
  const first = evaluateQualifiedReferral(
    {
      captainAtomicId: 'C-1001',
      inviteeAtomicId: 'R-4001',
      inviteeRole: 'RIDER',
      agreedExecutionUncompletedTripsCount: 1,
      completedTripsCount: 0,
      networkWideLinkCaptainByRider: {},
      networkWideCreditedRiderIds: [],
    },
    ON,
  );
  assert.equal(first.status, 'QUALIFIED_SUBSCRIBER_CREDITED');

  for (const captainAtomicId of ['C-1001', 'C-2002']) {
    const repeat = evaluateQualifiedReferral(
      {
        captainAtomicId,
        inviteeAtomicId: 'R-4001',
        inviteeRole: 'RIDER',
        agreedExecutionUncompletedTripsCount: 2,
        completedTripsCount: 2,
        networkWideLinkCaptainByRider: first.updatedLinkCaptainByRider,
        networkWideCreditedRiderIds: first.updatedNetworkWideCreditedRiderIds,
      },
      ON,
    );
    assert.equal(repeat.status, 'LINK_FAVORITE_AND_CREDIT_ALREADY_CONSUMED_NETWORK_WIDE');
    assert.equal(repeat.isQualifiedSubscriber, false);
    assert.equal(repeat.linkFavoriteSeedGranted, false);
    assert.equal(repeat.riderManualFavoriteAllowed, true);
  }

  const manual = evaluateManualRiderFavoriteChoice({ riderAtomicId: 'R-4001', targetCaptainAtomicId: 'C-2002' });
  assert.equal(manual.allowed, true);
  assert.equal(manual.unaffectedByInviteLinkHistory, true);
});

test('V2.4 Test 5: Ad Wallet config-driven defaults, expansion math, zero Ad Nucleus, unified slide duration', () => {
  assert.equal(AD_WALLET_CONSTITUTIONAL_INVARIANTS.adNucleusEliminated, true);
  assert.equal(AD_WALLET_CONSTITUTIONAL_INVARIANTS.slideDurationMode, 'UNIFIED');
  assert.equal(AD_WALLET_CONSTITUTIONAL_INVARIANTS.createsAutomaticFinancialEntitlement, false);

  const pending = evaluateAdWalletCapacity(
    { captainAtomicId: 'C-1001', currentRank: 'GOLD', qualifiedSubscribersCount: 25 },
    createPendingAdWalletConfig(),
    ON,
  );
  assert.equal(pending.status, 'CONFIG_PENDING_APPROVAL');
  assert.equal(pending.totalCorporateWalletCapacity, null);

  const calc = evaluateAdWalletCapacity(
    { captainAtomicId: 'C-1001', currentRank: 'GOLD', qualifiedSubscribersCount: 37 },
    {
      baseCapacityByRank: { BRONZE: 5, SILVER: 10, GOLD: 12, PLATINUM: 15, DIAMOND: 20 },
      maxExpansionCapByRank: { BRONZE: 3, SILVER: 5, GOLD: 6, PLATINUM: 10, DIAMOND: 30 },
      selfPublishCapByRank: { BRONZE: 4, SILVER: 4, GOLD: 4, PLATINUM: 4, DIAMOND: 4 },
      subscribersPerExtraSlot: 5,
    },
    ON,
  );
  assert.equal(calc.status, 'CAPACITY_CALCULATED');
  assert.equal(calc.extraExpansionSlots, 6);
  assert.equal(calc.totalCorporateWalletCapacity, 18);
  assert.equal(calc.selfPublishCap, 4);
  assert.equal(calc.adNucleusEliminated, true);
});

test('V2.4 Test 6: Corporate Campaign distribution ranker respects credibility gate, deterministic order, unified slide', () => {
  assert.equal(rankCaptainsForCorporateCampaign([], createPendingCampaignPriorityConfig(), ON).status, 'CONFIG_PENDING_APPROVAL');
  const ranked = rankCaptainsForCorporateCampaign(
    [
      { captainAtomicId: 'C-LOW', currentRank: 'DIAMOND', qualifiedSubscribersCount: 50, adCredibilityScore: 0.4 },
      { captainAtomicId: 'C-MID', currentRank: 'SILVER', qualifiedSubscribersCount: 20, adCredibilityScore: 0.9 },
      { captainAtomicId: 'C-TOP', currentRank: 'PLATINUM', qualifiedSubscribersCount: 40, adCredibilityScore: 0.95 },
    ],
    { rankWeight: 0.4, qualifiedNetworkWeight: 0.35, adCredibilityWeight: 0.25, networkNormalizationTarget: 40, minAdCredibilityGate: 0.7 },
    ON,
  );
  assert.equal(ranked.status, 'CORPORATE_CAMPAIGN_PRIORITY_READY');
  assert.deepEqual(ranked.excludedCaptainIds, ['C-LOW']);
  assert.deepEqual(ranked.rankedCaptains.map((c) => c.captainAtomicId), ['C-TOP', 'C-MID']);
  assert.equal(ranked.rankedCaptains[0].slideDurationMode, 'UNIFIED');
  assert.equal(ranked.rankedCaptains[0].createsAutomaticFinancialEntitlement, false);
});

test('V2.4 Test 7: Protocol (14) <=250 lines, index.ts isolation, zero Firebase, zero cancelled Ad Nucleus tokens', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const file of ['rank-v2-qualified-referral.ts', 'rank-v2-ad-wallet-campaigns.ts', 'rank-v2-v24.test.ts']) {
    const content = fs.readFileSync(path.join(dir, file), 'utf8');
    const lines = content.split('\n').length;
    assert.ok(lines <= 250, `${file} exceeds 250 lines (${lines})`);
    if (!file.endsWith('.test.ts')) {
      assert.doesNotMatch(content, /firebase|firestore|ad_nuclei|lg_ad_nuclei|canJoinNucleus/i);
    }
  }
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'index.ts'), 'utf8'), /rank-v2-/);
});

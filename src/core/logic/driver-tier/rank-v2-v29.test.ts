import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  RANK_V29_BASE_SELF_AD_QUOTA,
  createPendingPaidAddonConfigV29,
  evaluateCaptainControlRoomAdQuotaV29,
  evaluateGeographicAdDiscoveryV29,
  type RankV29GeoAdCandidate,
} from './rank-v2-ad-quota-discovery';

const CAPTAIN_GEO = {
  homeDistrictId: 'AMMAN-QASABAH',
  homeGovernorateId: 'AMMAN',
  adjacentDistrictIds: ['AMMAN-MARKA', 'ZARQA-RUSSEIFA'],
  adjacentGovernorateIds: ['ZARQA', 'MADABA'],
};

test('1. V2.9 stays locked OFF by default (Feature Flag = false) for both F-07 quota and F-10 discovery', () => {
  const q = evaluateCaptainControlRoomAdQuotaV29({
    captainId: 'C-1001',
    captainRank: 'DIAMOND',
    requestedMediaType: 'POST',
    activeSelfPostsCount: 0,
    activeSelfVideosCount: 0,
    paidExtraPostSlotsOwned: 0,
    paidExtraVideoSlotsOwned: 0,
  });
  assert.equal(q.featureEnabled, false);
  assert.equal(q.decision, 'ENGINE_DISABLED');
  assert.equal(q.allowed, false);
  assert.equal(q.operationalRankWalletCapacity, 50);

  const d = evaluateGeographicAdDiscoveryV29(
    { districtId: 'AMMAN-QASABAH', governorateId: 'AMMAN' },
    [],
  );
  assert.equal(d.featureEnabled, false);
  assert.deepEqual(d.visibleAds, []);
});

test('2. F-07 enforces 1 base post + 1 base video and fails closed on unpriced paid extras while keeping rank wallet separate', () => {
  assert.equal(RANK_V29_BASE_SELF_AD_QUOTA.freePostSlots, 1);
  assert.equal(RANK_V29_BASE_SELF_AD_QUOTA.freeVideoSlots, 1);
  assert.equal(RANK_V29_BASE_SELF_AD_QUOTA.separateFromOperationalRankWallet, true);

  const firstPost = evaluateCaptainControlRoomAdQuotaV29(
    {
      captainId: 'C-1001',
      captainRank: 'BRONZE',
      requestedMediaType: 'POST',
      activeSelfPostsCount: 0,
      activeSelfVideosCount: 1,
      paidExtraPostSlotsOwned: 0,
      paidExtraVideoSlotsOwned: 0,
    },
    createPendingPaidAddonConfigV29(),
    { featureEnabled: true },
  );
  assert.equal(firstPost.decision, 'ALLOWED_BASE_QUOTA');
  assert.equal(firstPost.allowed, true);
  assert.equal(firstPost.operationalRankWalletCapacity, 5);

  const secondVideoPending = evaluateCaptainControlRoomAdQuotaV29(
    {
      captainId: 'C-1001',
      captainRank: 'DIAMOND',
      requestedMediaType: 'VIDEO',
      activeSelfPostsCount: 1,
      activeSelfVideosCount: 1,
      paidExtraPostSlotsOwned: 0,
      paidExtraVideoSlotsOwned: 0,
    },
    createPendingPaidAddonConfigV29(),
    { featureEnabled: true },
  );
  assert.equal(secondVideoPending.decision, 'PAID_ADDON_REQUIRED_CONFIG_PENDING');
  assert.equal(secondVideoPending.allowed, false);
  assert.equal(secondVideoPending.requiresPaidAddon, true);
  assert.equal(secondVideoPending.estimatedAddonPriceJod, null);

  const secondVideoOwned = evaluateCaptainControlRoomAdQuotaV29(
    {
      captainId: 'C-1001',
      captainRank: 'GOLD',
      requestedMediaType: 'VIDEO',
      activeSelfPostsCount: 1,
      activeSelfVideosCount: 1,
      paidExtraPostSlotsOwned: 0,
      paidExtraVideoSlotsOwned: 1,
    },
    { extraPostPriceJod: 5, extraVideoPriceJod: 10 },
    { featureEnabled: true },
  );
  assert.equal(secondVideoOwned.decision, 'ALLOWED_PAID_ENTITLEMENT');
  assert.equal(secondVideoOwned.allowed, true);
});

test('3. F-10 filters active ads strictly by V2.7 5-rank geographic scopes and strips PII', () => {
  const candidates: RankV29GeoAdCandidate[] = [
    {
      adId: 'ad-bronze',
      captainId: 'C-B',
      captainRank: 'BRONZE',
      captainGeo: CAPTAIN_GEO,
      mediaType: 'POST',
      seatLabel: 'إعلان برونزي',
      postBody: 'خدمة داخل اللواء',
      status: 'ACTIVE',
    },
    {
      adId: 'ad-silver',
      captainId: 'C-S',
      captainRank: 'SILVER',
      captainGeo: CAPTAIN_GEO,
      mediaType: 'IMAGE',
      seatLabel: 'إعلان فضي',
      imageUrl: '/images/ad.webp',
      status: 'ACTIVE',
    },
    {
      adId: 'ad-diamond',
      captainId: 'C-D',
      captainRank: 'DIAMOND',
      captainGeo: CAPTAIN_GEO,
      mediaType: 'VIDEO',
      seatLabel: 'إعلان ماسي',
      videoUrl: 'https://cdn.example.com/ad.mp4',
      status: 'ACTIVE',
    },
    {
      adId: 'ad-paused',
      captainId: 'C-P',
      captainRank: 'DIAMOND',
      captainGeo: CAPTAIN_GEO,
      mediaType: 'IMAGE',
      seatLabel: 'موقوف',
      status: 'PAUSED',
    },
  ];

  // Rider in adjacent district ZARQA-RUSSEIFA: BRONZE blocked, SILVER & DIAMOND visible, PAUSED blocked
  const adjRes = evaluateGeographicAdDiscoveryV29(
    { districtId: 'ZARQA-RUSSEIFA', governorateId: 'ZARQA' },
    candidates,
    { featureEnabled: true },
  );
  assert.deepEqual(adjRes.visibleAds.map((a) => a.adId), ['ad-silver', 'ad-diamond']);
  assert.equal(adjRes.filteredOutCount, 2);
  assert.equal(adjRes.visibleAds.every((a) => a.piiStripped === true), true);

  // Rider in distant governorate AQABA: only DIAMOND (NATIONWIDE) visible
  const farRes = evaluateGeographicAdDiscoveryV29(
    { districtId: 'AQABA-CENTER', governorateId: 'AQABA' },
    candidates,
    { featureEnabled: true },
  );
  assert.deepEqual(farRes.visibleAds.map((a) => a.adId), ['ad-diamond']);
  assert.equal(farRes.filteredOutCount, 3);
});

test('4. Protocol 14 line limits (<=250), index.ts isolation (3 lines), and ZERO_FIREBASE_POLICY_LOCKED', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const name of ['rank-v2-ad-quota-discovery.ts', 'rank-v2-v29.test.ts']) {
    const content = fs.readFileSync(path.join(dir, name), 'utf8');
    const lines = content.trimEnd().split('\n').length;
    assert.ok(lines <= 250, `${name} must stay <= 250 lines (actual: ${lines})`);
    if (!name.endsWith('.test.ts')) {
      assert.equal(/firebase|firestore/i.test(content), false, `${name} must never reference Firebase`);
    }
  }
  const indexContent = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8');
  assert.equal(indexContent.trimEnd().split('\n').length, 3);
  assert.equal(indexContent.includes('rank-v2-ad-quota-discovery'), false);
});

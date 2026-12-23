import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AD_WALLET_APPROVED_STALE_RECYCLE_HOURS, AD_WALLET_WAVE_V212_INVARIANTS,
  allocateAdWalletWavesV212, recycleStaleUnviewedSlotsV212,
  resolveOperationalWalletCapacityV212, selectRiderTripWalletAdsV212,
} from './rank-v2-ad-wallet-wave-allocator';

const JO_AMMAN = {
  homeDistrictId: 'AMMAN_KASABAH',
  homeGovernorateId: 'AMMAN',
  countryCode: 'JO',
  adjacentDistrictIds: ['WADI_AL_SEIR'],
  adjacentGovernorateIds: ['ZARQA'],
};

const JO_IRBID = {
  homeDistrictId: 'IRBID_KASABAH',
  homeGovernorateId: 'IRBID',
  countryCode: 'JO',
  adjacentDistrictIds: ['RAMTHA'],
  adjacentGovernorateIds: ['AJLOUN'],
};

test('1. V2.12 defaults to FLAG OFF and locks all constitutional invariants', () => {
  const res = allocateAdWalletWavesV212({ captains: [], campaigns: [] });
  assert.equal(res.status, 'ENGINE_DISABLED');
  assert.equal(res.featureEnabled, false);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.isOperationalEntitlementOnly, true);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.isPurchasableSubscription, false);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.consumptionLogicEliminated, true);
  assert.equal('penalizesUnconsumedWallet' in AD_WALLET_WAVE_V212_INVARIANTS, false);
  assert.equal('consumptionRequiredForPromotion' in AD_WALLET_WAVE_V212_INVARIANTS, false);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.allowsDuplicateCampaignInSameWallet, false);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.priorityHoldWindowEliminated, true);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.engagementExclusionEliminated, true);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.riderTripDeliveryMode, 'UNIFORM_ALL_RIDERS');
});

test('2. Continuous ring wave fills 1 dose from DIAMOND to BRONZE before starting Wave #2 at DIAMOND', () => {
  const res = allocateAdWalletWavesV212(
    {
      captains: [
        { captainAtomicId: 'C-BRONZE', currentRank: 'BRONZE', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-SILVER', currentRank: 'SILVER', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-GOLD', currentRank: 'GOLD', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-PLAT', currentRank: 'PLATINUM', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-DIAM', currentRank: 'DIAMOND', captainGeo: JO_AMMAN },
      ],
      campaigns: [
        { campaignId: 'CMP-1', campaignGeo: { isNationwide: true, countryCode: 'JO' }, remainingSlots: 3 },
        { campaignId: 'CMP-2', campaignGeo: { isNationwide: true, countryCode: 'JO' }, remainingSlots: 4 },
      ],
    },
    { featureEnabled: true },
  );

  assert.equal(res.status, 'WAVES_ALLOCATED');
  assert.equal(res.wavesCompleted, 2);
  assert.equal(res.allocations.length, 7);

  // Wave 1 must strictly visit DIAMOND -> PLATINUM -> GOLD -> SILVER -> BRONZE (1 slot each)
  const wave1 = res.allocations.filter((a) => a.doseWaveNumber === 1);
  assert.deepEqual(
    wave1.map((a) => a.captainRank),
    ['DIAMOND', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE'],
  );

  // Wave 2 starts back at DIAMOND then PLATINUM (only 2 remaining slots across campaigns)
  const wave2 = res.allocations.filter((a) => a.doseWaveNumber === 2);
  assert.deepEqual(
    wave2.map((a) => a.captainRank),
    ['DIAMOND', 'PLATINUM'],
  );
});

test('3. Upper ranks retain priority when ad supply is limited', () => {
  const res = allocateAdWalletWavesV212(
    {
      captains: [
        { captainAtomicId: 'C-BRONZE', currentRank: 'BRONZE', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-DIAM-1', currentRank: 'DIAMOND', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-DIAM-2', currentRank: 'DIAMOND', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-PLAT', currentRank: 'PLATINUM', captainGeo: JO_AMMAN },
      ],
      campaigns: [
        { campaignId: 'CMP-SCARCE', campaignGeo: { isNationwide: true, countryCode: 'JO' }, remainingSlots: 2 },
      ],
    },
    { featureEnabled: true },
  );

  assert.equal(res.allocations.length, 2);
  assert.deepEqual(
    res.allocations.map((a) => a.captainAtomicId),
    ['C-DIAM-1', 'C-DIAM-2'],
  );
});

test('4. Inside same rank: fewest slots first, then longest waiting (zero favoritism)', () => {
  const res = allocateAdWalletWavesV212(
    {
      captains: [
        {
          captainAtomicId: 'C-GOLD-FILLED',
          currentRank: 'GOLD',
          captainGeo: JO_AMMAN,
          existingCampaignIds: ['CMP-OLD'],
          lastAllocatedAtMs: 100,
        },
        {
          captainAtomicId: 'C-GOLD-RECENT',
          currentRank: 'GOLD',
          captainGeo: JO_AMMAN,
          lastAllocatedAtMs: 5000,
        },
        {
          captainAtomicId: 'C-GOLD-OLDEST',
          currentRank: 'GOLD',
          captainGeo: JO_AMMAN,
          lastAllocatedAtMs: 200,
        },
      ],
      campaigns: [
        { campaignId: 'CMP-NEW', campaignGeo: { isNationwide: true, countryCode: 'JO' }, remainingSlots: 1 },
      ],
    },
    { featureEnabled: true },
  );

  assert.equal(res.allocations.length, 1);
  assert.equal(res.allocations[0].captainAtomicId, 'C-GOLD-OLDEST');
});

test('5. Never duplicates the same campaign inside one captain wallet even when campaign has surplus slots', () => {
  const res = allocateAdWalletWavesV212(
    {
      captains: [
        { captainAtomicId: 'C-DIAM', currentRank: 'DIAMOND', captainGeo: JO_AMMAN },
      ],
      campaigns: [
        { campaignId: 'CMP-SINGLE', campaignGeo: { isNationwide: true, countryCode: 'JO' }, remainingSlots: 10 },
      ],
    },
    { featureEnabled: true },
  );

  assert.equal(res.allocations.length, 1);
  assert.equal(res.remainingCampaignSlots['CMP-SINGLE'], 9);
  assert.deepEqual(res.captainSnapshots[0].campaignIds, ['CMP-SINGLE']);
});

test('6. Enforces exact 5-tier geographic scope matching and preserves unapproved expansion config as-is', () => {
  const cap = resolveOperationalWalletCapacityV212({ rank: 'DIAMOND', qualifiedSubscribersCount: 40 });
  assert.equal(cap.baseCapacity, 50);
  assert.equal(cap.extraExpansionSlots, 0);
  assert.equal(cap.totalCapacity, 50);
  assert.equal(cap.expansionConfigPendingApproval, true);

  const res = allocateAdWalletWavesV212(
    {
      captains: [
        { captainAtomicId: 'C-BRONZE-IRBID', currentRank: 'BRONZE', captainGeo: JO_IRBID },
        { captainAtomicId: 'C-SILVER-AMMAN', currentRank: 'SILVER', captainGeo: JO_AMMAN },
        { captainAtomicId: 'C-PLAT-AMMAN', currentRank: 'PLATINUM', captainGeo: JO_AMMAN },
      ],
      campaigns: [
        {
          campaignId: 'CMP-WADI',
          campaignGeo: { targetDistrictId: 'WADI_AL_SEIR', targetGovernorateId: 'AMMAN', countryCode: 'JO' },
          remainingSlots: 5,
        },
      ],
    },
    { featureEnabled: true },
  );

  const allocatedIds = res.allocations.map((a) => a.captainAtomicId);
  assert.ok(allocatedIds.includes('C-PLAT-AMMAN'));
  assert.ok(allocatedIds.includes('C-SILVER-AMMAN'));
  assert.equal(allocatedIds.includes('C-BRONZE-IRBID'), false);
});

test('7. Uniform rider trip delivery exposes active wallet ads to every rider starting a trip without discrimination', () => {
  const started = selectRiderTripWalletAdsV212({
    tripStatus: 'STARTED',
    captainWalletAds: [
      { campaignId: 'CMP-1', title: 'Ad 1', posterUrl: 'https://cdn.example/1.jpg', targetUrl: null, doseWaveNumber: 1, geoScope: 'HOME_DISTRICT' },
      { campaignId: 'CMP-1', title: 'Dup 1', posterUrl: null, targetUrl: null, doseWaveNumber: 1, geoScope: 'HOME_DISTRICT' },
      { campaignId: 'CMP-2', title: 'Ad 2', posterUrl: null, targetUrl: null, doseWaveNumber: 2, geoScope: 'NATIONWIDE' },
    ],
  });
  assert.equal(started.eligible, true);
  assert.equal(started.deliveryMode, 'UNIFORM_ALL_RIDERS');
  assert.equal(started.slideDurationMode, 'UNIFIED');
  assert.equal(started.ads.length, 2);

  const cancelled = selectRiderTripWalletAdsV212({
    tripStatus: 'CANCELLED',
    captainWalletAds: started.ads,
  });
  assert.equal(cancelled.eligible, false);
  assert.equal(cancelled.ads.length, 0);
});

test('8. Option (A) enforces zero ad-trapping invariants, 48h approved threshold, and fails closed on null', () => {
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.ringRotationMode, 'OPTION_A_PURE_RING_STALE_RECYCLE');
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.soleCorporateDistributionEngine, 'V2.12-WAVE-RING');
  assert.equal(AD_WALLET_APPROVED_STALE_RECYCLE_HOURS, 48);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.adTrappingStrictlyForbidden, true);
  assert.equal(AD_WALLET_WAVE_V212_INVARIANTS.exclusiveImpressionLocking, false);
  const disabled = recycleStaleUnviewedSlotsV212({ slots: [], nowMs: 10_000_000, maxUnviewedHours: AD_WALLET_APPROVED_STALE_RECYCLE_HOURS });
  assert.equal(disabled.status, 'ENGINE_DISABLED');
  const pending = recycleStaleUnviewedSlotsV212({ slots: [], nowMs: 10_000_000, maxUnviewedHours: null }, { featureEnabled: true });
  assert.equal(pending.status, 'CONFIG_PENDING_APPROVAL');
  assert.equal(pending.captainRankPenalty, 0);
});

test('9. Stale unviewed slots recycle at approved 48h threshold with 0% captain penalty while viewed slots stay active', () => {
  const nowMs = 1_700_000_000_000;
  const hour = 3_600_000;
  const res = recycleStaleUnviewedSlotsV212(
    {
      nowMs,
      maxUnviewedHours: AD_WALLET_APPROVED_STALE_RECYCLE_HOURS,
      slots: [
        { allocationId: 'A-STALE', captainAtomicId: 'C1', campaignId: 'CMP-1', allocatedAtMs: nowMs - 49 * hour, verifiedImpressionsCount: 0, status: 'ACTIVE' },
        { allocationId: 'A-VIEWED', captainAtomicId: 'C2', campaignId: 'CMP-1', allocatedAtMs: nowMs - 60 * hour, verifiedImpressionsCount: 3, status: 'ACTIVE' },
        { allocationId: 'A-FRESH', captainAtomicId: 'C3', campaignId: 'CMP-2', allocatedAtMs: nowMs - 47 * hour, verifiedImpressionsCount: 0, status: 'ACTIVE' },
      ],
    },
    { featureEnabled: true },
  );
  assert.equal(res.status, 'RECYCLED_TO_RING');
  assert.equal(res.captainRankPenalty, 0);
  assert.deepEqual(res.recycledIds, ['A-STALE']);
  assert.deepEqual(res.keptIds, ['A-VIEWED', 'A-FRESH']);
});

test('10. Zero-Stall Ring (V2.28): allocates new campaign when ALL eligible captains already hold >= 1 existing slot', () => {
  const res = allocateAdWalletWavesV212(
    {
      captains: [
        { captainAtomicId: 'C-DIAM-1', currentRank: 'DIAMOND', captainGeo: JO_AMMAN, existingCampaignIds: ['CMP-PREV-1'] },
        { captainAtomicId: 'C-GOLD-1', currentRank: 'GOLD', captainGeo: JO_AMMAN, existingCampaignIds: ['CMP-PREV-1'] },
      ],
      campaigns: [
        { campaignId: 'CMP-NEW-2', campaignGeo: { isNationwide: true, countryCode: 'JO' }, remainingSlots: 2 },
      ],
    },
    { featureEnabled: true },
  );
  assert.equal(res.status, 'WAVES_ALLOCATED');
  assert.equal(res.wavesCompleted, 1);
  assert.equal(res.allocations.length, 2);
  assert.deepEqual(res.allocations.map((a) => a.captainAtomicId), ['C-DIAM-1', 'C-GOLD-1']);
  assert.deepEqual(res.allocations.map((a) => a.doseWaveNumber), [2, 2]);
  assert.equal(res.remainingCampaignSlots['CMP-NEW-2'], 0);
});

test('11. Zero-Stall Ring (V2.28): geo-mismatched 0-slot captain never stalls allocation to geo-matched 1-slot captain', () => {
  const res = allocateAdWalletWavesV212(
    {
      captains: [
        { captainAtomicId: 'C-IRBID-EMPTY', currentRank: 'BRONZE', captainGeo: JO_IRBID },
        { captainAtomicId: 'C-AMMAN-HELD', currentRank: 'GOLD', captainGeo: JO_AMMAN, existingCampaignIds: ['CMP-OLD'] },
      ],
      campaigns: [
        { campaignId: 'CMP-AMMAN-ONLY', campaignGeo: { targetDistrictId: 'AMMAN_KASABAH', targetGovernorateId: 'AMMAN', countryCode: 'JO' }, remainingSlots: 1 },
      ],
    },
    { featureEnabled: true },
  );
  assert.equal(res.status, 'WAVES_ALLOCATED');
  assert.equal(res.allocations.length, 1);
  assert.equal(res.allocations[0].captainAtomicId, 'C-AMMAN-HELD');
  assert.equal(res.allocations[0].doseWaveNumber, 2);
});


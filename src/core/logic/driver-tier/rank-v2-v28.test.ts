import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  RANK_V28_ADVERTISER_IDENTITY,
  RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS,
  RANK_V28_UNIFIED_RATING_TITLE,
  validateAndSplitCaptainAdRatingV28,
} from './rank-v2-ad-credibility-splitter';
import {
  RANK_V2_PUBLIC_CREDIBILITY_TITLE,
  RANK_V2_PURGE_DEFER_MS,
  evaluateHiddenAtomicCredibilityV23,
} from './rank-v2-credibility-privacy';

const NOW_MS = Date.UTC(2026, 11, 17, 16, 0, 0);
const OLD_TRIP_MS = NOW_MS - RANK_V2_PURGE_DEFER_MS - 60_000;

const BASE_TRIP = {
  tripId: 'trip-v28-001',
  tripRiderId: 'R-9001',
  tripAcceptedCaptainId: 'C-1001',
  tripStatus: 'COMPLETED' as const,
  tripCompletedAtMs: OLD_TRIP_MS,
};

test('1. V2.8 stays locked OFF by default (Feature Flag = false) and enforces independent advertiser identity (F-01, F-06)', () => {
  const disabled = validateAndSplitCaptainAdRatingV28(
    {
      tripId: BASE_TRIP.tripId,
      authenticatedRiderId: 'R-9001',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: 'V-5001',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
    },
    BASE_TRIP,
  );

  assert.equal(disabled.featureEnabled, false);
  assert.equal(disabled.status, 'ENGINE_DISABLED');
  assert.equal(disabled.streams, null);
  assert.equal(RANK_V28_UNIFIED_RATING_TITLE.ar, 'تقييم إعلان الكابتن');
  assert.equal(RANK_V2_PUBLIC_CREDIBILITY_TITLE.ar, 'تقييم إعلان الكابتن');
  assert.equal(RANK_V28_ADVERTISER_IDENTITY.role, 'INDEPENDENT_ADVERTISER');
  assert.equal(RANK_V28_ADVERTISER_IDENTITY.platformIsEmployer, false);
  assert.equal(RANK_V28_ADVERTISER_IDENTITY.zeroBehavioralEvaluation, true);
  assert.ok(RANK_V28_ADVERTISER_IDENTITY.forbiddenEmploymentKeys.includes('employment_type'));
});

test('2. Rejects any behavioral/moral keys at engine boundary (F-02)', () => {
  assert.ok(RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS.includes('communication_stars'));
  assert.ok(RANK_V28_FORBIDDEN_BEHAVIORAL_KEYS.includes('behavior_rating'));

  const res = validateAndSplitCaptainAdRatingV28(
    {
      tripId: BASE_TRIP.tripId,
      authenticatedRiderId: 'R-9001',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: 'V-5001',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
      rawPayloadKeys: ['serviceRealityVerdict', 'communication_stars', 'behavior_rating'],
    },
    BASE_TRIP,
    [],
    { featureEnabled: true },
  );

  assert.equal(res.status, 'REJECTED_BEHAVIORAL_FIELD');
  assert.deepEqual(res.rejectedKeys, ['communication_stars', 'behavior_rating']);
  assert.equal(res.streams, null);
});

test('3. Enforces server-authoritative trip ownership, completion, vehicle entity, and idempotency (F-04, F-08)', () => {
  const wrongRider = validateAndSplitCaptainAdRatingV28(
    {
      tripId: BASE_TRIP.tripId,
      authenticatedRiderId: 'R-INTRUDER',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: 'V-5001',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
    },
    BASE_TRIP,
    [],
    { featureEnabled: true },
  );
  assert.equal(wrongRider.status, 'REJECTED_UNAUTHORIZED_RIDER');

  const unagreed = validateAndSplitCaptainAdRatingV28(
    { tripId: BASE_TRIP.tripId, authenticatedRiderId: 'R-9001', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', adListingAtomicId: 'AD-7001', serviceRealityVerdict: 'positive', vehicleRealityVerdict: 'positive' },
    { ...BASE_TRIP, tripStatus: 'PENDING' }, [], { featureEnabled: true },
  );
  assert.equal(unagreed.status, 'REJECTED_TRIP_NOT_COMPLETED');

  const agreedActive = validateAndSplitCaptainAdRatingV28(
    { tripId: 'trip-v28-active', authenticatedRiderId: 'R-9001', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', adListingAtomicId: 'AD-7001', serviceRealityVerdict: 'positive', vehicleRealityVerdict: 'positive' },
    { ...BASE_TRIP, tripId: 'trip-v28-active', tripStatus: 'ACTIVE' }, [], { featureEnabled: true },
  );
  assert.equal(agreedActive.status, 'ACCEPTED_3WAY_SPLIT');

  const missingVehicle = validateAndSplitCaptainAdRatingV28(
    {
      tripId: BASE_TRIP.tripId,
      authenticatedRiderId: 'R-9001',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: '   ',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
    },
    BASE_TRIP,
    [],
    { featureEnabled: true },
  );
  assert.equal(missingVehicle.status, 'REJECTED_MISSING_VEHICLE_ENTITY');

  const duplicate = validateAndSplitCaptainAdRatingV28(
    {
      tripId: BASE_TRIP.tripId,
      authenticatedRiderId: 'R-9001',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: 'V-5001',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
    },
    BASE_TRIP,
    ['trip-v28-001::R-9001'],
    { featureEnabled: true },
  );
  assert.equal(duplicate.status, 'REJECTED_DUPLICATE_SUBMISSION');
});

test('4. Silently splits single unified rating into 3 permanent independent streams (CAPTAIN, VEHICLE, AD_CREDIBILITY) & integrates with V2.3 post-72h privacy (F-03, F-04, F-05, F-06, F-09)', () => {
  const split1 = validateAndSplitCaptainAdRatingV28(
    {
      tripId: 'trip-v28-101',
      authenticatedRiderId: 'R-9001',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: 'V-5001',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'negative',
    },
    { ...BASE_TRIP, tripId: 'trip-v28-101' },
    [],
    { featureEnabled: true },
  );

  assert.equal(split1.status, 'ACCEPTED_3WAY_SPLIT');
  assert.equal(split1.publicSplitHidden, true);
  assert.equal(split1.singleRiderActionOnly, true);
  assert.equal(split1.vehicleExcludedFromCaptainRank, true);
  assert.equal(split1.streams?.captainStream.atomicId, 'C-1001');
  assert.equal(split1.streams?.captainStream.portableWithCaptain, true);
  assert.equal(split1.streams?.captainStream.survives72hTripPurge, true);
  assert.equal(split1.streams?.vehicleStream.atomicId, 'V-5001');
  assert.equal(split1.streams?.vehicleStream.portableWithVehicle, true);
  assert.equal(split1.streams?.vehicleStream.affectsCaptainRank, false);
  assert.equal(split1.streams?.adCredibilityStream.atomicId, 'AD-7001');
  // Hard Vehicle Firewall: vehicle negative verdict NEVER bleeds into captain rank's 20% ad credibility stream
  assert.equal(split1.streams?.adCredibilityStream.verdict, 'positive');
  assert.equal(split1.streams?.adCredibilityStream.feedsRankCredibilityAxis20, true);
  assert.deepEqual(split1.riderDisplayAdMatchIndex, {
    displayOnlyForRider: true, affectsCaptainRank: false, captainWeightPercent: 50, vehicleWeightPercent: 50, matchPercent: 50,
  });

  // Vehicle V-5001 moves to Captain C-1002; Captain C-1001 moves to Vehicle V-5002
  const split2 = validateAndSplitCaptainAdRatingV28(
    {
      tripId: 'trip-v28-102',
      authenticatedRiderId: 'R-9002',
      captainAtomicId: 'C-1002',
      vehicleAtomicId: 'V-5001',
      adListingAtomicId: 'AD-7002',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
    },
    { ...BASE_TRIP, tripId: 'trip-v28-102', tripRiderId: 'R-9002', tripAcceptedCaptainId: 'C-1002' },
    [],
    { featureEnabled: true },
  );
  const split3 = validateAndSplitCaptainAdRatingV28(
    {
      tripId: 'trip-v28-103',
      authenticatedRiderId: 'R-9003',
      captainAtomicId: 'C-1001',
      vehicleAtomicId: 'V-5002',
      adListingAtomicId: 'AD-7001',
      serviceRealityVerdict: 'positive',
      vehicleRealityVerdict: 'positive',
    },
    { ...BASE_TRIP, tripId: 'trip-v28-103', tripRiderId: 'R-9003', tripAcceptedCaptainId: 'C-1001' },
    [],
    { featureEnabled: true },
  );

  const postPurge = evaluateHiddenAtomicCredibilityV23(
    [
      { ...split1.atomicCredibilityEvent!, tripDataPurged: true },
      { ...split2.atomicCredibilityEvent!, tripDataPurged: true },
      { ...split3.atomicCredibilityEvent!, tripDataPurged: true },
    ],
    { nowMs: NOW_MS, auditSalt: 'salt-v28', minBatchSize: 3 },
    { featureEnabled: true },
  );

  assert.equal(postPurge.blindedTableStatus, 'READY');
  assert.equal(postPurge.captainFingerprints['C-1001'].positiveCount, 2);
  assert.equal(postPurge.captainFingerprints['C-1002'].positiveCount, 1);
  assert.equal(postPurge.vehicleFingerprints['V-5001'].totalCount, 2);
  assert.equal(postPurge.vehicleFingerprints['V-5002'].positiveCount, 1);
  assert.equal(postPurge.adCredibilityFingerprints['AD-7001'].positiveCount, 2);
  assert.equal(postPurge.adCredibilityFingerprints['AD-7001'].negativeCount, 0);
  assert.equal(postPurge.adCredibilityFingerprints['AD-7002'].positiveCount, 1);
  assert.ok(postPurge.blindedNegativeRows.some((r) => r.entityTarget === 'VEHICLE'));
});

test('5. Protocol 14 line limits (<=250), barrel isolation (index.ts=3), and ZERO_FIREBASE_POLICY_LOCKED', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const name of [
    'rank-v2-ad-credibility-splitter.ts',
    'rank-v2-credibility-privacy.ts',
    'rank-v2-v28.test.ts',
  ]) {
    const content = fs.readFileSync(path.join(dir, name), 'utf8');
    const lines = content.trimEnd().split('\n').length;
    assert.ok(lines <= 250, `${name} must stay <= 250 lines (actual: ${lines})`);
    if (!name.endsWith('.test.ts')) {
      assert.equal(/firebase|firestore/i.test(content), false, `${name} must never reference Firebase`);
    }
  }
  const indexContent = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8');
  assert.equal(indexContent.trimEnd().split('\n').length, 3);
  assert.equal(indexContent.includes('rank-v2-ad-credibility-splitter'), false);
});

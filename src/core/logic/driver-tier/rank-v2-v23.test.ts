import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  RANK_V2_PURGE_DEFER_MS,
  evaluateHiddenAtomicCredibilityV23,
  generateOpaqueAuditRefCode,
  isEventEligiblePostPurge,
} from './rank-v2-credibility-privacy';
import {
  RANK_V2_DISRUPTIVE_CLIENT_MIN_CAPTAINS,
  evaluateClientConductIndicatorV23,
} from './rank-v2-client-conduct';

const NOW_MS = Date.UTC(2026, 11, 17, 12, 0, 0);
const OLD_TRIP_MS = NOW_MS - RANK_V2_PURGE_DEFER_MS - 60_000;
const FRESH_TRIP_MS = NOW_MS - 2 * 60 * 60 * 1000;

test('1. Hidden atomic split binds C-xxxx and V-xxxx independently across multi-captain shared vehicle with zero auto-intervention', () => {
  const res = evaluateHiddenAtomicCredibilityV23(
    [
      { tripId: 'trip-101', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'positive', vehicleVerdict: 'negative', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
      { tripId: 'trip-102', captainAtomicId: 'C-1002', vehicleAtomicId: 'V-5001', captainVerdict: 'negative', vehicleVerdict: 'positive', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
      { tripId: 'trip-103', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5002', captainVerdict: 'positive', vehicleVerdict: 'positive', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
    ],
    { nowMs: NOW_MS, auditSalt: 'salt-2026' },
    { featureEnabled: true },
  );

  assert.equal(res.publicSplitHidden, true);
  assert.equal(res.autoInterventionOnDivergence, false);
  assert.equal(res.captainFingerprints['C-1001'].positiveCount, 2);
  assert.equal(res.captainFingerprints['C-1001'].negativeCount, 0);
  assert.equal(res.captainFingerprints['C-1002'].negativeCount, 1);
  assert.equal(res.vehicleFingerprints['V-5001'].positiveCount, 1);
  assert.equal(res.vehicleFingerprints['V-5001'].negativeCount, 1);
  assert.equal(res.vehicleFingerprints['V-5002'].positiveCount, 1);
});

test('2. Pre-72h or unpurged ratings automatically defer to NEXT_WEEK_CARRYOVER and never impact current cycle', () => {
  const freshPurged = { tripId: 't-fresh', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'negative' as const, vehicleVerdict: null, tripCompletedAtMs: FRESH_TRIP_MS, tripDataPurged: true };
  const oldUnpurged = { tripId: 't-unpurged', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'negative' as const, vehicleVerdict: null, tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: false };

  assert.equal(isEventEligiblePostPurge(freshPurged, NOW_MS), false);
  assert.equal(isEventEligiblePostPurge(oldUnpurged, NOW_MS), false);

  const res = evaluateHiddenAtomicCredibilityV23(
    [freshPurged, oldUnpurged],
    { nowMs: NOW_MS, auditSalt: 'salt-2026' },
    { featureEnabled: true },
  );

  assert.equal(res.eligiblePostPurgeCount, 0);
  assert.equal(res.deferredToNextWeekCount, 2);
  assert.deepEqual(res.captainFingerprints, {});
  assert.equal(res.blindedNegativeRows.length, 0);
  assert.equal(res.blindedTableStatus, 'EMPTY');
});

test('3. Blinded post-purge table hides dates, replaces raw tripId with salted AUD- code, and enforces batch privacy floor', () => {
  const held = evaluateHiddenAtomicCredibilityV23(
    [
      { tripId: 'SECRET-TRIP-999', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'negative', vehicleVerdict: null, tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
      { tripId: 'SECRET-TRIP-998', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'positive', vehicleVerdict: 'positive', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
    ],
    { nowMs: NOW_MS, auditSalt: 'salt-2026', minBatchSize: 3 },
    { featureEnabled: true },
  );
  assert.equal(held.blindedTableStatus, 'BATCH_PRIVACY_HOLD');
  assert.equal(held.blindedNegativeRows.length, 0);

  const ready = evaluateHiddenAtomicCredibilityV23(
    [
      { tripId: 'SECRET-TRIP-999', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'negative', vehicleVerdict: 'negative', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
      { tripId: 'SECRET-TRIP-998', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'positive', vehicleVerdict: 'positive', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
      { tripId: 'SECRET-TRIP-997', captainAtomicId: 'C-1001', vehicleAtomicId: 'V-5001', captainVerdict: 'positive', vehicleVerdict: 'positive', tripCompletedAtMs: OLD_TRIP_MS, tripDataPurged: true },
    ],
    { nowMs: NOW_MS, auditSalt: 'salt-2026', minBatchSize: 3 },
    { featureEnabled: true },
  );

  assert.equal(ready.blindedTableStatus, 'READY');
  assert.equal(ready.blindedNegativeRows.length, 2);
  for (const row of ready.blindedNegativeRows) {
    assert.match(row.auditRefCode, /^AUD-[0-9A-F]{8}$/);
    assert.equal(row.auditRefCode.includes('999'), false);
    assert.equal(row.dateHidden, true);
    assert.equal('tripId' in row, false);
    assert.equal('tripCompletedAtMs' in row, false);
  }
  assert.notEqual(
    generateOpaqueAuditRefCode('SECRET-TRIP-999', 'CAPTAIN', 'salt-2026'),
    generateOpaqueAuditRefCode('SECRET-TRIP-999', 'VEHICLE', 'salt-2026'),
  );
});

test('4. Client conduct indicator blocks single-captain malice and activates only at >=2 distinct captains', () => {
  assert.equal(RANK_V2_DISRUPTIVE_CLIENT_MIN_CAPTAINS, 2);

  const singleCaptainSpam = evaluateClientConductIndicatorV23(
    'R-3001',
    [
      { reportId: 'rep-1', riderAtomicId: 'R-3001', reportingCaptainAtomicId: 'C-1001', category: 'AD_TERMS_NON_COMPLIANCE', verifiedAfterTripAgreement: true },
      { reportId: 'rep-2', riderAtomicId: 'R-3001', reportingCaptainAtomicId: 'C-1001', category: 'SERVICE_MISCONDUCT', verifiedAfterTripAgreement: true },
    ],
    { featureEnabled: true },
  );
  assert.equal(singleCaptainSpam.status, 'INTERNAL_LOG_ONLY');
  assert.equal(singleCaptainSpam.distinctCaptainReportsCount, 1);
  assert.equal(singleCaptainSpam.visibleToOtherCaptains, false);
  assert.equal(singleCaptainSpam.eligibleForCorideSyncBridge, false);

  const twoIndependentCaptains = evaluateClientConductIndicatorV23(
    'R-3001',
    [
      { reportId: 'rep-1', riderAtomicId: 'R-3001', reportingCaptainAtomicId: 'C-1001', category: 'AD_TERMS_NON_COMPLIANCE', verifiedAfterTripAgreement: true },
      { reportId: 'rep-2', riderAtomicId: 'R-3001', reportingCaptainAtomicId: 'C-1002', category: 'PROVIDER_DISRESPECT', verifiedAfterTripAgreement: true },
    ],
    { featureEnabled: true },
  );
  assert.equal(twoIndependentCaptains.status, 'DISRUPTIVE_CLIENT_ALERT');
  assert.equal(twoIndependentCaptains.visibleToOtherCaptains, true);
  assert.equal(twoIndependentCaptains.eligibleForCorideSyncBridge, true);
  assert.equal(twoIndependentCaptains.affectsCaptainRank, false);
  assert.ok(twoIndependentCaptains.badgeCopy?.ar.includes('عدم الالتزام'));
});

test('5. Unverified or mismatched rider conduct reports are ignored cleanly', () => {
  const res = evaluateClientConductIndicatorV23(
    'R-3002',
    [
      { reportId: 'r1', riderAtomicId: 'R-3002', reportingCaptainAtomicId: 'C-1001', category: 'SERVICE_MISCONDUCT', verifiedAfterTripAgreement: false },
      { reportId: 'r2', riderAtomicId: 'R-9999', reportingCaptainAtomicId: 'C-1002', category: 'SERVICE_MISCONDUCT', verifiedAfterTripAgreement: true },
    ],
    { featureEnabled: true },
  );
  assert.equal(res.status, 'CLEAN');
  assert.equal(res.distinctCaptainReportsCount, 0);
});

test('6. Both V2.3 modules stay disabled by default when featureEnabled is omitted', () => {
  const cred = evaluateHiddenAtomicCredibilityV23([], { nowMs: NOW_MS, auditSalt: 'salt' });
  const cond = evaluateClientConductIndicatorV23('R-3001', []);
  assert.equal(cred.featureEnabled, false);
  assert.equal(cred.blindedTableStatus, 'ENGINE_DISABLED');
  assert.equal(cond.featureEnabled, false);
  assert.equal(cond.status, 'ENGINE_DISABLED');
});

test('7. Protocol 14 line limits (<=250), barrel isolation (index.ts=3 lines), and ZERO_FIREBASE_POLICY_LOCKED', () => {
  const dir = path.resolve(process.cwd(), 'src/core/logic/driver-tier');
  for (const name of ['rank-v2-credibility-privacy.ts', 'rank-v2-client-conduct.ts', 'rank-v2-v23.test.ts']) {
    const content = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(content.trimEnd().split('\n').length <= 250, `${name} must stay <= 250 lines`);
    if (!name.endsWith('.test.ts')) {
      assert.equal(/firebase|firestore/i.test(content), false, `${name} must never reference Firebase`);
    }
  }
  const indexContent = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8');
  assert.equal(indexContent.trimEnd().split('\n').length, 3);
  assert.equal(indexContent.includes('rank-v2-credibility-privacy'), false);
  assert.equal(indexContent.includes('rank-v2-client-conduct'), false);
});

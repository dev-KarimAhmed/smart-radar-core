import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CAPTAIN_PEER_POLICY_INVARIANTS,
  CAPTAIN_PEER_SLIDING_MAX_LAYERS,
  evaluateCaptainGroupConsentJoinOrSwitch,
  evaluateCaptainGroupLeave,
  evaluateCaptainPeerBirthLink,
  evaluateCaptainPeerQualification,
  selectSliding3LayerGroup,
  type SlidingGroupMemberNode,
} from './rank-v2-captain-peer-linking';

const ON = { enabled: true };

test('V2.37 Test 1: Locked OFF by default & enforces constitutional invariants (zero penalty, zero rank coupling, zero Ad Nucleus)', () => {
  assert.equal(CAPTAIN_PEER_SLIDING_MAX_LAYERS, 3);
  assert.equal(CAPTAIN_PEER_POLICY_INVARIANTS.featureEnabledByDefault, false);
  assert.equal(CAPTAIN_PEER_POLICY_INVARIANTS.unrestrictedInvitesForAllCaptains, true);
  assert.equal(CAPTAIN_PEER_POLICY_INVARIANTS.zeroRankImpactOnFiveTiers, true);
  assert.equal(CAPTAIN_PEER_POLICY_INVARIANTS.zeroPenaltyOnSwitchOrLeave, true);
  assert.equal(CAPTAIN_PEER_POLICY_INVARIANTS.zeroPhoneExposureInGroupList, true);

  const offBirth = evaluateCaptainPeerBirthLink({
    inviterCaptainId: 'C-A',
    inviterFullName: 'أحمد العلي',
    inviteeCaptainId: 'C-B',
    existingBirthInviterByCaptain: {},
  });
  assert.equal(offBirth.allowed, false);
  assert.equal(offBirth.status, 'FEATURE_DISABLED');

  const offQual = evaluateCaptainPeerQualification({
    isAccountVerified: true,
    verifiedRealRidersCount: 6,
    completedOrAgreedRealTripsCount: 3,
    bayesianAdCredibility: 0.8,
    totalCredibilityRatingsCount: 10,
  });
  assert.equal(offQual.stage, 'FEATURE_DISABLED');
});

test('V2.37 Test 2: Separated birth link enforces one-time lock, zero favorites, masked inviter, and 3-hop cycle guard', () => {
  const first = evaluateCaptainPeerBirthLink({
    ...ON,
    inviterCaptainId: 'C-AHMED',
    inviterFullName: 'أحمد منصور',
    inviteeCaptainId: 'C-KHALED',
    existingBirthInviterByCaptain: {},
  });
  assert.equal(first.allowed, true);
  assert.equal(first.status, 'PENDING_GROUP_CONSENT');
  assert.equal(first.maskedInviterLabel, 'أحمد م.');
  assert.equal(first.writesToRiderFavorites, false);
  assert.equal(first.affectsFiveTierRanks, false);

  const secondAttempt = evaluateCaptainPeerBirthLink({
    ...ON,
    inviterCaptainId: 'C-OTHER',
    inviterFullName: 'طارق سالم',
    inviteeCaptainId: 'C-KHALED',
    existingBirthInviterByCaptain: { 'C-KHALED': 'C-AHMED' },
  });
  assert.equal(secondAttempt.allowed, false);
  assert.equal(secondAttempt.status, 'ONE_TIME_BIRTH_LOCK_CONSUMED');

  const cycle3Hop = evaluateCaptainPeerBirthLink({
    ...ON,
    inviterCaptainId: 'C-SAMI',
    inviterFullName: 'سامي حسن',
    inviteeCaptainId: 'C-AHMED',
    existingBirthInviterByCaptain: { 'C-KHALED': 'C-AHMED', 'C-SAMI': 'C-KHALED' },
  });
  assert.equal(cycle3Hop.allowed, false);
  assert.equal(cycle3Hop.status, 'CYCLE_BLOCKED');
});

test('V2.37 Test 3: Two-Stage Qualification (REGISTERED -> ACTIVE -> BRONZE_QUALIFIED) without affecting inviter rank', () => {
  const reg = evaluateCaptainPeerQualification({ ...ON, isAccountVerified: true, verifiedRealRidersCount: 0, completedOrAgreedRealTripsCount: 0, bayesianAdCredibility: 0.8, totalCredibilityRatingsCount: 0 });
  assert.equal(reg.stage, 'REGISTERED');
  assert.equal(reg.countsAsActive, false);

  const active = evaluateCaptainPeerQualification({ ...ON, isAccountVerified: true, verifiedRealRidersCount: 2, completedOrAgreedRealTripsCount: 0, bayesianAdCredibility: 0.8, totalCredibilityRatingsCount: 0 });
  assert.equal(active.stage, 'ACTIVE');
  assert.equal(active.countsAsActive, true);
  assert.equal(active.countsAsBronzeQualified, false);

  const bronze = evaluateCaptainPeerQualification({ ...ON, isAccountVerified: true, verifiedRealRidersCount: 5, completedOrAgreedRealTripsCount: 1, bayesianAdCredibility: 0.68, totalCredibilityRatingsCount: 8 });
  assert.equal(bronze.stage, 'BRONZE_QUALIFIED');
  assert.equal(bronze.countsAsBronzeQualified, true);
  assert.equal(bronze.affectsInviterRank, false);
});

test('V2.37 Test 4: Sliding 3-Layer Window (Ahmed -> Khaled -> Sami -> Jaafar/Mohammad/Omar/Samer) — 100% free spread, 3-layer cap per captain', () => {
  let nodes: SlidingGroupMemberNode[] = [
    { captainId: 'C-AHMED', displayName: 'أحمد', serialId: 'C-1001', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-1' },
  ];
  const join = (id: string, name: string, serial: string, parent: string) => {
    const res = evaluateCaptainGroupConsentJoinOrSwitch({
      ...ON, captainId: id, displayName: name, serialId: serial, targetParentCaptainId: parent, explicitConsentAccepted: true, existingNodes: nodes, deedId: `DEC-${serial}`,
    });
    assert.equal(res.allowed, true);
    assert.equal(res.requiresInviterSecondApproval, false);
    assert.equal(res.penaltyApplied, 0);
    nodes = res.updatedNodes;
  };

  join('C-KHALED', 'خالد', 'C-1002', 'C-AHMED');
  join('C-SAMI', 'سامي', 'C-1003', 'C-KHALED');
  // Sami (Layer 3 for Ahmed) is 100% FREE to invite Jaafar, Mohammad, Omar, Samer!
  join('C-JAAFAR', 'جعفر', 'C-1004', 'C-SAMI');
  join('C-MOHAMMAD', 'محمد', 'C-1005', 'C-SAMI');
  join('C-OMAR', 'عمر', 'C-1006', 'C-SAMI');
  join('C-SAMER', 'سامر', 'C-1007', 'C-SAMI');

  // Ahmed's sliding group = {Ahmed(1), Khaled(2), Sami(3)} — stops at Layer 3!
  const ahmedGroup = selectSliding3LayerGroup('C-AHMED', nodes);
  assert.deepEqual(ahmedGroup.map((m) => `${m.captainId}:L${m.relativeLayer}`), ['C-AHMED:L1', 'C-KHALED:L2', 'C-SAMI:L3']);

  // Khaled automatically becomes Layer 1 for {Khaled(1), Sami(2), Jaafar/Mohammad/Omar/Samer(3)}!
  const khaledGroup = selectSliding3LayerGroup('C-KHALED', nodes);
  assert.deepEqual(khaledGroup.map((m) => `${m.captainId}:L${m.relativeLayer}`), [
    'C-KHALED:L1', 'C-SAMI:L2', 'C-JAAFAR:L3', 'C-MOHAMMAD:L3', 'C-OMAR:L3', 'C-SAMER:L3',
  ]);

  // Sami becomes Layer 1 for {Sami(1), Jaafar/Mohammad/Omar/Samer(2)} and opens Layer 3 for their invitees!
  const samiGroup = selectSliding3LayerGroup('C-SAMI', nodes);
  assert.deepEqual(samiGroup.map((m) => `${m.captainId}:L${m.relativeLayer}`), [
    'C-SAMI:L1', 'C-JAAFAR:L2', 'C-MOHAMMAD:L2', 'C-OMAR:L2', 'C-SAMER:L2',
  ]);
  // Zero phone field exists on returned members
  assert.equal('phone' in ahmedGroup[0], false);
});

test('V2.37 Test 5: Pre-consent hides list, unlimited switching runs 1-hop grandparent sync & blocks group cycles', () => {
  const baseNodes: SlidingGroupMemberNode[] = [
    { captainId: 'C-AHMED', displayName: 'أحمد', serialId: 'C-1', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-1' },
    { captainId: 'C-OMAR', displayName: 'عمر', serialId: 'C-2', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-2' },
    { captainId: 'C-KHALED', displayName: 'خالد', serialId: 'C-3', parentCaptainId: 'C-AHMED', grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-3' },
    { captainId: 'C-SAMI', displayName: 'سامي', serialId: 'C-4', parentCaptainId: 'C-KHALED', grandparentCaptainId: 'C-AHMED', status: 'ACTIVE', consentRecordId: 'DEC-4' },
    { captainId: 'C-PENDING', displayName: 'معلق', serialId: 'C-5', parentCaptainId: 'C-AHMED', grandparentCaptainId: null, status: 'PENDING_CONSENT', consentRecordId: null },
  ];

  // Unconsented captain cannot view list and is not exposed
  assert.deepEqual(selectSliding3LayerGroup('C-PENDING', baseNodes), []);
  assert.equal(selectSliding3LayerGroup('C-AHMED', baseNodes).some((m) => m.captainId === 'C-PENDING'), false);

  // Without explicit consent, join is refused
  const noConsent = evaluateCaptainGroupConsentJoinOrSwitch({
    captainId: 'C-PENDING', displayName: 'معلق', serialId: 'C-5', targetParentCaptainId: 'C-AHMED',
    explicitConsentAccepted: false, existingNodes: baseNodes, deedId: 'DEC-X', ...ON,
  });
  assert.equal(noConsent.allowed, false);
  assert.equal(noConsent.reason, 'EXPLICIT_CONSENT_REQUIRED');

  // Cycle guard prevents Khaled from switching under his own child Sami
  const cycleSwitch = evaluateCaptainGroupConsentJoinOrSwitch({
    captainId: 'C-KHALED', displayName: 'خالد', serialId: 'C-3', targetParentCaptainId: 'C-SAMI',
    explicitConsentAccepted: true, existingNodes: baseNodes, deedId: 'DEC-CYC', ...ON,
  });
  assert.equal(cycleSwitch.allowed, false);
  assert.equal(cycleSwitch.reason, 'CYCLE_BLOCKED');

  // Khaled switches from Ahmed to Omar -> 1-hop atomic sync updates Sami's grandparent to Omar!
  const switched = evaluateCaptainGroupConsentJoinOrSwitch({
    captainId: 'C-KHALED', displayName: 'خالد', serialId: 'C-3', targetParentCaptainId: 'C-OMAR',
    explicitConsentAccepted: true, existingNodes: baseNodes, deedId: 'DEC-SW', ...ON,
  });
  assert.equal(switched.allowed, true);
  const samiAfter = switched.updatedNodes.find((n) => n.captainId === 'C-SAMI');
  assert.equal(samiAfter?.grandparentCaptainId, 'C-OMAR');
  assert.equal(selectSliding3LayerGroup('C-AHMED', switched.updatedNodes).some((m) => m.captainId === 'C-SAMI'), false);
  assert.equal(selectSliding3LayerGroup('C-OMAR', switched.updatedNodes).some((m) => m.captainId === 'C-SAMI' && m.relativeLayer === 3), true);
});

test('V2.37 Test 6: SQL migration #10 & Protocol (14) compliance (<=250 lines, zero DROP, zero Ad Nucleus, safe trips branch)', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261221020000_restructuring_captain_peer_linking_and_groups.sql'),
    'utf8',
  );
  const executable = sql.replace(/--.*$/gm, '');
  assert.equal(/\b(DROP TABLE|DROP COLUMN|TRUNCATE)\b/i.test(executable), false);
  assert.equal(/lg_ad_nuclei|ad_nuclei|whatsapp_group_|firebase|firestore/i.test(executable), false);
  assert.match(executable, /v_caller_role = 'RIDER' AND EXISTS \(SELECT 1 FROM public\.captain_rider_referrals/);
  assert.match(executable, /FROM public\.ride_requests rr/);
  assert.match(executable, /FROM public\.trips_72h_ledger tl/);
  assert.match(executable, /captain_legal_consent_records_are_immutable/);

  for (const rel of [
    'supabase/migrations/20261221020000_restructuring_captain_peer_linking_and_groups.sql',
    'src/core/logic/driver-tier/rank-v2-captain-peer-linking.ts',
    'src/core/logic/driver-tier/rank-v2-captain-peer-linking.test.ts',
    'src/features/referral/services/captain-peer-linking.ts',
  ]) {
    const lines = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8').split('\n').length;
    assert.ok(lines <= 250, `${rel} exceeds 250 lines (${lines})`);
  }
  assert.equal(fs.readFileSync(path.resolve(process.cwd(), 'src/core/logic/driver-tier/index.ts'), 'utf8').trim().split('\n').length, 3);
});

test('V2.38 Test 7: Clean group leave (LEFT) detaches children/grandchildren, prevents forced re-pull, and guards Migration #11', () => {
  const nodes: SlidingGroupMemberNode[] = [
    { captainId: 'C-AHMED', displayName: 'أحمد', serialId: 'C-1', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-1' },
    { captainId: 'C-OMAR', displayName: 'عمر', serialId: 'C-2', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-2' },
    { captainId: 'C-KHALED', displayName: 'خالد', serialId: 'C-3', parentCaptainId: 'C-AHMED', grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'DEC-3' },
    { captainId: 'C-SAMI', displayName: 'سامي', serialId: 'C-4', parentCaptainId: 'C-KHALED', grandparentCaptainId: 'C-AHMED', status: 'ACTIVE', consentRecordId: 'DEC-4' },
    { captainId: 'C-JAAFAR', displayName: 'جعفر', serialId: 'C-5', parentCaptainId: 'C-SAMI', grandparentCaptainId: 'C-KHALED', status: 'ACTIVE', consentRecordId: 'DEC-5' },
  ];
  assert.equal(evaluateCaptainGroupLeave({ captainId: 'C-KHALED', existingNodes: nodes, deedId: 'DEC-L1' }).reason, 'FEATURE_DISABLED');
  const left = evaluateCaptainGroupLeave({ ...ON, captainId: 'C-KHALED', existingNodes: nodes, deedId: 'DEC-C2C-LEAVE-1' });
  assert.equal(left.allowed, true);
  assert.equal(left.reason, 'LEFT_CLEANLY');
  assert.equal(left.penaltyApplied, 0);
  assert.equal(left.preservesOneTimeBirthRecord, true);
  assert.equal(left.updatedNodes.find((n) => n.captainId === 'C-KHALED')?.status, 'LEFT');
  assert.deepEqual(selectSliding3LayerGroup('C-KHALED', left.updatedNodes), []);
  assert.equal(selectSliding3LayerGroup('C-AHMED', left.updatedNodes).some((m) => m.captainId === 'C-KHALED' || m.captainId === 'C-SAMI'), false);
  const sami = left.updatedNodes.find((n) => n.captainId === 'C-SAMI');
  const jaafar = left.updatedNodes.find((n) => n.captainId === 'C-JAAFAR');
  assert.equal(sami?.parentCaptainId, null);
  assert.equal(sami?.grandparentCaptainId, null);
  assert.equal(jaafar?.parentCaptainId, 'C-SAMI');
  assert.equal(jaafar?.grandparentCaptainId, null);
  // If Khaled later joins Omar, Sami is NOT forcibly pulled under Omar
  const rejoined = evaluateCaptainGroupConsentJoinOrSwitch({
    ...ON, captainId: 'C-KHALED', displayName: 'خالد', serialId: 'C-3', targetParentCaptainId: 'C-OMAR',
    explicitConsentAccepted: true, existingNodes: left.updatedNodes, deedId: 'DEC-REJOIN',
  });
  assert.equal(rejoined.allowed, true);
  assert.equal(rejoined.updatedNodes.find((n) => n.captainId === 'C-SAMI')?.grandparentCaptainId, null);
  assert.equal(selectSliding3LayerGroup('C-OMAR', rejoined.updatedNodes).some((m) => m.captainId === 'C-SAMI'), false);
  const sql11 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/20261221030000_restructuring_captain_group_leave_rpc.sql'), 'utf8');
  const svc = fs.readFileSync(path.resolve(process.cwd(), 'src/features/referral/services/captain-peer-linking.ts'), 'utf8');
  assert.ok(sql11.split('\n').length <= 250);
  assert.match(sql11, /leave_captain_advertising_group/);
  assert.match(sql11, /CAPTAIN_GROUP_LEFT_OR_SWITCHED/);
  assert.match(sql11, /SET status = 'LEFT'/);
  assert.match(sql11, /SET parent_captain_id = NULL, grandparent_captain_id = NULL/);
  assert.match(sql11, /REVOKE ALL ON FUNCTION public\.leave_captain_advertising_group\(text\) FROM PUBLIC, anon/);
  assert.equal(/\b(DROP TABLE|DROP COLUMN|TRUNCATE)\b|lg_ad_nuclei|firebase|firestore/i.test(sql11.replace(/--.*$/gm, '')), false);
  assert.match(svc, /export async function leaveCaptainAdvertisingGroup/);
});


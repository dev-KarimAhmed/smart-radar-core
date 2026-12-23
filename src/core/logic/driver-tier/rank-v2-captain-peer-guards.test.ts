import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  checkCaptainGroupAccessGuard,
  filterEligibleSlidingGroupMembers,
  hasGroupHierarchyCycle,
  hasPeerBirthCycle,
} from './rank-v2-captain-peer-guards';
import {
  evaluateCaptainGroupConsentJoinOrSwitch,
  evaluateCaptainPeerBirthLink,
  type SlidingGroupMemberNode,
} from './rank-v2-captain-peer-linking';

const ON = { enabled: true };

test('V2.40 Test 1: Birth cycle guard blocks 4-hop, 5-hop (A->B->C->D->E->A), and 6-hop cycles & terminates on corrupted loops', () => {
  // 5-captain chain A -> B -> C -> D -> E; E inviting A must be blocked
  const fiveChain = {
    'C-B': 'C-A',
    'C-C': 'C-B',
    'C-D': 'C-C',
    'C-E': 'C-D',
  };
  assert.equal(hasPeerBirthCycle('C-E', 'C-A', fiveChain), true);
  const blocked5 = evaluateCaptainPeerBirthLink({
    ...ON,
    inviterCaptainId: 'C-E',
    inviterFullName: 'عماد سالم',
    inviteeCaptainId: 'C-A',
    existingBirthInviterByCaptain: fiveChain,
  });
  assert.equal(blocked5.allowed, false);
  assert.equal(blocked5.status, 'CYCLE_BLOCKED');

  // 6-captain chain A -> B -> C -> D -> E -> F; F inviting A must be blocked
  const sixChain = { ...fiveChain, 'C-F': 'C-E' };
  assert.equal(hasPeerBirthCycle('C-F', 'C-A', sixChain), true);

  // Acyclic new invitee C-Z under C-F is allowed
  assert.equal(hasPeerBirthCycle('C-F', 'C-Z', sixChain), false);

  // Pre-existing corrupted sub-loop without invitee terminates cleanly (no infinite loop)
  const corrupted = { 'C-X': 'C-Y', 'C-Y': 'C-X' };
  assert.equal(hasPeerBirthCycle('C-X', 'C-Z', corrupted), false);
});

test('V2.40 Test 2: Group hierarchy cycle guard blocks 4-hop (A->B->C->D then A under D) and 6-hop cycles', () => {
  const fourNodes: SlidingGroupMemberNode[] = [
    { captainId: 'C-A', displayName: 'أحمد', serialId: 'C-1', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'D1' },
    { captainId: 'C-B', displayName: 'باسم', serialId: 'C-2', parentCaptainId: 'C-A', grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'D2' },
    { captainId: 'C-C', displayName: 'جمال', serialId: 'C-3', parentCaptainId: 'C-B', grandparentCaptainId: 'C-A', status: 'ACTIVE', consentRecordId: 'D3' },
    { captainId: 'C-D', displayName: 'داني', serialId: 'C-4', parentCaptainId: 'C-C', grandparentCaptainId: 'C-B', status: 'ACTIVE', consentRecordId: 'D4' },
    { captainId: 'C-OUTSIDE', displayName: 'طارق', serialId: 'C-9', parentCaptainId: null, grandparentCaptainId: null, status: 'ACTIVE', consentRecordId: 'D9' },
  ];

  // A trying to switch under D creates 4-node cycle A -> D -> C -> B -> A -> MUST BE BLOCKED
  assert.equal(hasGroupHierarchyCycle('C-A', 'C-D', fourNodes), true);
  const blocked4 = evaluateCaptainGroupConsentJoinOrSwitch({
    ...ON,
    captainId: 'C-A',
    displayName: 'أحمد',
    serialId: 'C-1',
    targetParentCaptainId: 'C-D',
    explicitConsentAccepted: true,
    existingNodes: fourNodes,
    deedId: 'DEC-CYC4',
  });
  assert.equal(blocked4.allowed, false);
  assert.equal(blocked4.reason, 'CYCLE_BLOCKED');

  // 6-node chain A -> B -> C -> D -> E -> F; A under F must also be blocked
  const sixNodes: SlidingGroupMemberNode[] = [
    ...fourNodes,
    { captainId: 'C-E', displayName: 'إياد', serialId: 'C-5', parentCaptainId: 'C-D', grandparentCaptainId: 'C-C', status: 'ACTIVE', consentRecordId: 'D5' },
    { captainId: 'C-F', displayName: 'فادي', serialId: 'C-6', parentCaptainId: 'C-E', grandparentCaptainId: 'C-D', status: 'ACTIVE', consentRecordId: 'D6' },
  ];
  assert.equal(hasGroupHierarchyCycle('C-A', 'C-F', sixNodes), true);

  // Legitimate switch: A under unrelated C-OUTSIDE is still allowed
  const okSwitch = evaluateCaptainGroupConsentJoinOrSwitch({
    ...ON,
    captainId: 'C-A',
    displayName: 'أحمد',
    serialId: 'C-1',
    targetParentCaptainId: 'C-OUTSIDE',
    explicitConsentAccepted: true,
    existingNodes: fourNodes,
    deedId: 'DEC-OK',
  });
  assert.equal(okSwitch.allowed, true);
  assert.equal(okSwitch.reason, 'CONSENTED_AND_ACTIVE');
});

test('V2.40 Test 3: Ban/Suspension & bidirectional user_blocks guards block joins and filter group lists', () => {
  assert.deepEqual(
    checkCaptainGroupAccessGuard({ callerId: 'C-1', callerStatus: 'BANNED', targetParentId: 'C-2', targetParentStatus: 'ACTIVE' }),
    { allowed: false, error: 'account_restricted' },
  );
  assert.deepEqual(
    checkCaptainGroupAccessGuard({ callerId: 'C-1', callerStatus: 'ACTIVE', targetParentId: 'C-2', targetParentStatus: 'SUSPENDED' }),
    { allowed: false, error: 'captain_account_restricted' },
  );
  assert.deepEqual(
    checkCaptainGroupAccessGuard({
      callerId: 'C-1',
      callerStatus: 'ACTIVE',
      targetParentId: 'C-2',
      targetParentStatus: 'ACTIVE',
      blocks: [{ blockerId: 'C-2', blockedId: 'C-1' }],
    }),
    { allowed: false, error: 'user_block_active' },
  );
  assert.deepEqual(
    checkCaptainGroupAccessGuard({ callerId: 'C-1', callerStatus: 'ACTIVE', targetParentId: 'C-2', targetParentStatus: 'ACTIVE', blocks: [] }),
    { allowed: true },
  );

  const members = [
    { captainId: 'C-1', accountStatus: 'ACTIVE' },
    { captainId: 'C-2', accountStatus: 'BANNED' },
    { captainId: 'C-3', accountStatus: 'SUSPENDED' },
    { captainId: 'C-4', accountStatus: 'ACTIVE' },
    { captainId: 'C-5', accountStatus: 'ACTIVE' },
  ];
  const filtered = filterEligibleSlidingGroupMembers('C-1', 'ACTIVE', members, [
    { blockerId: 'C-1', blockedId: 'C-4' },
  ]);
  assert.deepEqual(filtered.map((m) => m.captainId), ['C-1', 'C-5']);
  assert.deepEqual(filterEligibleSlidingGroupMembers('C-1', 'SUSPENDED', members, []), []);
});

test('V2.40 Test 4: Migration #12 SQL security, WITH RECURSIVE, BANNED/SUSPENDED, user_blocks, & Protocol (14) line limits', () => {
  const sql12Path = 'supabase/migrations/20261221040000_restructuring_captain_group_blocks_and_recursive_cycle_guard.sql';
  const sql12 = fs.readFileSync(path.resolve(process.cwd(), sql12Path), 'utf8');
  const executable = sql12.replace(/--.*$/gm, '');

  assert.equal(/\b(DROP TABLE|DROP COLUMN|TRUNCATE)\b|lg_ad_nuclei|ad_nuclei|whatsapp_group_|firebase|firestore/i.test(executable), false);
  assert.match(executable, /WITH RECURSIVE up_chain/);
  assert.match(executable, /NOT \(cpi\.inviter_captain_id = ANY\(uc\.visited\)\)/);
  assert.match(executable, /NOT \(m\.parent_captain_id = ANY\(uc\.visited\)\)/);
  assert.match(executable, /v_caller_status IN \('BANNED', 'SUSPENDED'\)/);
  assert.match(executable, /v_parent_status IN \('BANNED', 'SUSPENDED'\)/);
  assert.match(executable, /FROM public\.user_blocks ub/);
  assert.match(executable, /REVOKE ALL ON FUNCTION public\.accept_captain_group_invitation\(text, text\) FROM PUBLIC, anon/);
  assert.match(executable, /REVOKE ALL ON FUNCTION public\.get_my_captain_advertising_group\(\) FROM PUBLIC, anon/);

  for (const rel of [
    sql12Path,
    'supabase/migrations/20261221020000_restructuring_captain_peer_linking_and_groups.sql',
    'supabase/migrations/20261221030000_restructuring_captain_group_leave_rpc.sql',
    'src/core/logic/driver-tier/rank-v2-captain-peer-linking.ts',
    'src/core/logic/driver-tier/rank-v2-captain-peer-guards.ts',
    'src/core/logic/driver-tier/rank-v2-captain-peer-guards.test.ts',
  ]) {
    const lines = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8').split('\n').length;
    assert.ok(lines <= 250, `${rel} exceeds 250 lines (${lines})`);
  }
  assert.equal(fs.readFileSync(path.resolve(process.cwd(), 'src/core/logic/driver-tier/index.ts'), 'utf8').trim().split('\n').length, 3);
});

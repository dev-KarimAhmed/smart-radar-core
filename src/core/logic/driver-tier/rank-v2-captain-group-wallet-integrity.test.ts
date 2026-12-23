import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateGroupAutoWalletCapacity, type GroupWalletMemberRecord } from './rank-v2-captain-groups-v2';

test('V2.48: Group auto-wallet excludes mutually blocked captains and rejects expired/inactive campaigns', () => {
  const members: GroupWalletMemberRecord[] = [
    { captainId: 'c-viewer', districtId: 10, tier: 'UNRANKED', status: 'ACTIVE', consentRecordId: 'dec-1' },
    { captainId: 'c-ally', districtId: 10, tier: 'DIAMOND', status: 'ACTIVE', consentRecordId: 'dec-2' },
    { captainId: 'c-blocked', districtId: 10, tier: 'GOLD', status: 'ACTIVE', consentRecordId: 'dec-3' },
  ];

  // Mutually blocked captain is excluded from 1:1 capacity (3 -> 2)
  const withBlock = evaluateGroupAutoWalletCapacity({
    enabled: true,
    viewerCaptainId: 'c-viewer',
    viewerDistrictId: 10,
    groupMembers: members,
    blockedPairs: [['c-viewer', 'c-blocked']],
    activeGroupCampaignsCount: 1,
    campaignIsLiveActive: true,
    optIn: true,
  });
  assert.equal(withBlock.allowed, true);
  assert.equal(withBlock.sameDistrictEligibleMembers, 2);
  assert.equal(withBlock.walletCapacity, 2);
  assert.equal(withBlock.penaltyApplied, 0);

  // If blocking drops eligible same-district members below 2, new additions pause cleanly with 0 penalty
  const belowMin = evaluateGroupAutoWalletCapacity({
    enabled: true,
    viewerCaptainId: 'c-viewer',
    viewerDistrictId: 10,
    groupMembers: [members[0], members[2]],
    blockedPairs: [['c-blocked', 'c-viewer']],
    activeGroupCampaignsCount: 1,
    campaignIsLiveActive: true,
    optIn: true,
  });
  assert.equal(belowMin.allowed, false);
  assert.equal(belowMin.reason, 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED');
  assert.equal(belowMin.gracefulRunoutOnly, true);
  assert.equal(belowMin.penaltyApplied, 0);

  // Expired / stopped / non-existent campaigns are rejected cleanly without locking slots
  const expired = evaluateGroupAutoWalletCapacity({
    enabled: true,
    viewerCaptainId: 'c-viewer',
    viewerDistrictId: 10,
    groupMembers: members,
    activeGroupCampaignsCount: 0,
    campaignIsLiveActive: false,
    optIn: true,
  });
  assert.equal(expired.allowed, false);
  assert.equal(expired.reason, 'CAMPAIGN_NOT_LIVE_ACTIVE');
  assert.equal(expired.penaltyApplied, 0);
});

test('V2.48: Migration #21 integrity invariants (<=250 lines, zero DROP TABLE/COLUMN, per-anchor key, active campaign check, user_blocks)', () => {
  const root = process.cwd();
  const mig21 = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261223010000_restructuring_group_wallet_integrity_hardening.sql'),
    'utf8',
  );
  const executableSql = mig21.replace(/--.*$/gm, '');

  assert.ok(mig21.split('\n').length <= 250, 'Migration #21 must stay <= 250 lines');
  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i, 'Migration #21 must have zero DROP TABLE/COLUMN');
  assert.doesNotMatch(executableSql, /CREATE\s+TRIGGER.*ride_requests/i, 'Migration #21 must not attach triggers to ride_requests');
  assert.doesNotMatch(mig21, /advertising_nuclei|lg_ad_nuclei|النواة الإعلانية/i, 'Zero Ad Nucleus references');
  assert.doesNotMatch(mig21, /firebase|firestore/i, 'ZERO_FIREBASE_POLICY_LOCKED');

  assert.match(mig21, /UNIQUE\s*\(captain_id,\s*campaign_id,\s*group_anchor_captain_id\)/);
  assert.match(mig21, /ON CONFLICT\s*\(captain_id,\s*campaign_id,\s*group_anchor_captain_id\)/);
  assert.match(mig21, /is_group_wallet_campaign_active/);
  assert.match(mig21, /campaign_not_active_or_not_found/);
  assert.match(mig21, /public\.user_blocks/);
  assert.match(mig21, /get_captain_group_wallet_audience_count/);
  assert.match(executableSql, /REVOKE ALL ON FUNCTION public\.get_captain_group_wallet_audience_count\(uuid\) FROM PUBLIC, anon/i);
  assert.match(executableSql, /REVOKE ALL ON FUNCTION public\.is_group_wallet_campaign_active\(uuid\) FROM PUBLIC, anon, authenticated/i);

  const spreadSvc = fs.readFileSync(path.join(root, 'src/features/referral/services/captain-group-spread.ts'), 'utf8');
  assert.match(spreadSvc, /get_captain_group_wallet_audience_count/);
  assert.ok(spreadSvc.split('\n').length <= 250, 'captain-group-spread.ts must stay <= 250 lines');

  const engine = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/rank-v2-captain-groups-v2.ts'), 'utf8');
  assert.ok(engine.split('\n').length <= 250, 'rank-v2-captain-groups-v2.ts must stay <= 250 lines');
  assert.equal(
    fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/index.ts'), 'utf8').trim().split('\n').length,
    3,
    'V1 driver-tier/index.ts must remain untouched',
  );
});

test('V2.49 (Bridge A): Migration #22 invariants, Option A White-Layer consistency, Blue Join v2/cancel/list, and unified contract', () => {
  const root = process.cwd();
  const mig22 = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261223020000_restructuring_blue_join_and_two_layer_hardening.sql'),
    'utf8',
  );
  const execSql = mig22.replace(/--.*$/gm, '');
  assert.ok(mig22.split('\n').length <= 250, 'Migration #22 must stay <= 250 lines');
  assert.doesNotMatch(execSql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i, 'Migration #22 must have zero DROP TABLE/COLUMN');
  assert.doesNotMatch(execSql, /CREATE\s+TRIGGER.*ride_requests/i, 'Migration #22 must not attach triggers to ride_requests');
  assert.doesNotMatch(mig22, /advertising_nuclei|lg_ad_nuclei|النواة الإعلانية/i, 'Zero Ad Nucleus references');
  assert.doesNotMatch(mig22, /firebase|firestore/i, 'ZERO_FIREBASE_POLICY_LOCKED');

  // Option A White Layer + Blue Join target layer + district alert + cancel + list + clean detach + narrow exception
  assert.match(mig22, /'white_role',\s*CASE WHEN m\.captain_id = v_my_parent THEN 'ANCHOR' ELSE 'PEER' END/);
  assert.match(mig22, /request_captain_blue_group_join_v2\(p_target_member_ref text, p_target_layer text DEFAULT 'GREEN'\)/);
  assert.match(mig22, /district_mismatch_warning/);
  assert.match(mig22, /cancel_captain_blue_group_join\(p_request_id uuid\)/);
  assert.match(mig22, /get_captain_blue_group_join_requests\(\)/);
  assert.match(mig22, /detached_children_count/);
  assert.match(mig22, /EXCEPTION WHEN unique_violation THEN/);
  assert.doesNotMatch(execSql, /EXCEPTION\s+WHEN\s+OTHERS/i, 'claim_captain_referral must not swallow arbitrary exceptions');
  assert.match(execSql, /REVOKE ALL ON FUNCTION public\.cancel_captain_blue_group_join\(uuid\) FROM PUBLIC, anon/i);
  assert.match(execSql, /REVOKE ALL ON FUNCTION public\.get_captain_blue_group_join_requests\(\) FROM PUBLIC, anon/i);

  // Deduplicated service & unified contract exports
  const peerSvc = fs.readFileSync(path.join(root, 'src/features/referral/services/captain-peer-linking.ts'), 'utf8');
  assert.doesNotMatch(peerSvc, /fetchMyCaptainAdvertisingGroup/, 'Duplicate 3-layer reader must be removed');
  assert.ok(peerSvc.split('\n').length <= 250);

  const spreadSvc = fs.readFileSync(path.join(root, 'src/features/referral/services/captain-group-spread.ts'), 'utf8');
  assert.match(spreadSvc, /request_captain_blue_group_join_v2/);
  assert.match(spreadSvc, /export async function cancelCaptainBlueGroupJoin/);
  assert.match(spreadSvc, /export async function fetchCaptainBlueGroupJoinRequests/);
  assert.ok(spreadSvc.split('\n').length <= 250);

  const contract = fs.readFileSync(path.join(root, 'src/features/referral/contract.ts'), 'utf8');
  for (const sym of [
    'acceptCaptainGroupInvitation',
    'leaveCaptainAdvertisingGroup',
    'fetchTwoLayerCaptainGroup',
    'requestCaptainBlueGroupJoin',
    'cancelCaptainBlueGroupJoin',
    'fetchCaptainBlueGroupJoinRequests',
    'reviewCaptainBlueGroupJoin',
  ]) {
    assert.match(contract, new RegExp(`\\b${sym}\\b`), `contract.ts must export ${sym}`);
  }
});

test('V2.51: Migration #25 enforces 7-day automatic expiry (EXPIRED) on pending Blue Join requests', () => {
  const root = process.cwd();
  const mig25 = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261223050000_restructuring_blue_join_expiry_hardening.sql'),
    'utf8',
  );
  const execSql = mig25.replace(/--.*$/gm, '');
  assert.ok(mig25.split('\n').length <= 250, 'Migration #25 must stay <= 250 lines');
  assert.doesNotMatch(execSql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i, 'Migration #25 must have zero DROP TABLE/COLUMN');
  assert.doesNotMatch(execSql, /ride_requests/i, 'Migration #25 must not touch ride_requests');
  assert.doesNotMatch(mig25, /firebase|firestore|lg_ad_nuclei/i, 'Zero Firebase / Ad Nucleus');

  assert.match(mig25, /ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT \(now\(\) \+ INTERVAL '7 days'\)/);
  assert.match(mig25, /'EXPIRED'/);
  assert.match(mig25, /join_request_expired/);
  assert.match(mig25, /r\.expires_at > now\(\)/);
  assert.match(execSql, /REVOKE ALL ON FUNCTION public\.request_captain_blue_group_join_v2\(text, text\) FROM PUBLIC, anon/i);
  assert.match(execSql, /REVOKE ALL ON FUNCTION public\.review_captain_blue_group_join\(uuid, boolean, text\) FROM PUBLIC, anon/i);
  assert.match(execSql, /REVOKE ALL ON FUNCTION public\.get_captain_blue_group_join_requests\(\) FROM PUBLIC, anon/i);
});

test('V2.52 (Fix 6.1): Migration #26 aligns accept_captain_group_invitation with 2-layer parity & O(1) child detachment', () => {
  const root = process.cwd();
  const mig26 = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261223060000_restructuring_accept_group_invitation_detach_parity.sql'),
    'utf8',
  );
  const execSql = mig26.replace(/--.*$/gm, '');
  assert.ok(mig26.split('\n').length <= 250, 'Migration #26 must stay <= 250 lines');
  assert.doesNotMatch(execSql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i, 'Migration #26 must have zero DROP TABLE/COLUMN');
  assert.doesNotMatch(execSql, /ride_requests/i, 'Migration #26 must not touch ride_requests');
  assert.doesNotMatch(mig26, /firebase|firestore|lg_ad_nuclei/i, 'Zero Firebase / Ad Nucleus');

  assert.match(execSql, /SET parent_captain_id = NULL, grandparent_captain_id = NULL\s+WHERE parent_captain_id = v_caller AND status = 'ACTIVE'/i);
  assert.match(execSql, /VALUES \(v_caller, v_parent_id, NULL, 'ACTIVE', v_consent_id\)/i);
  assert.doesNotMatch(execSql, /SET grandparent_captain_id = v_parent_id/i, 'Must not populate legacy 3rd-layer grandparent_captain_id');
  assert.match(execSql, /detached_children_count/);
  assert.match(execSql, /REVOKE ALL ON FUNCTION public\.accept_captain_group_invitation\(text, text\) FROM PUBLIC, anon/i);
});




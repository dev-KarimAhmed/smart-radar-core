// V2.50 (Bridge B) Unit & Invariant Tests: Cross-Group Same-District Captain Ad Invitations
// Verifies Migrations #23/#24 (<=250 lines, zero DROP, zero ride_requests triggers, REVOKE guards, advisory lock),
// individual captain accept/reject ONLY, captain-only ad eligibility (blocks corporate ads), & anti-spam rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  GROUP_AD_INVITATION_INVARIANTS,
  evaluateRespondGroupAdInvitation,
  evaluateSendGroupAdInvitation,
  isCaptainGroupAdEligiblePure,
  type GroupAdCandidate,
} from './rank-v2-group-ad-invitations';

const root = process.cwd();
const captainSelfAd: GroupAdCandidate = {
  adId: 'ad-cap-1', adSource: 'CAPTAIN_SELF_AD', ownerRole: 'CAPTAIN', ownerDistrictId: 10, isLiveActive: true,
};
const corporateAd: GroupAdCandidate = {
  adId: 'ad-corp-1', adSource: 'CAPTAIN_MARKETER_CAMPAIGN', ownerRole: 'ADVERTISER', ownerDistrictId: 10, isLiveActive: true,
};

test('V2.50 Test 1: Captain-only same-district ad eligibility blocks corporate company ads & cross-district ads', () => {
  assert.equal(GROUP_AD_INVITATION_INVARIANTS.featureEnabledByDefault, false);
  assert.equal(GROUP_AD_INVITATION_INVARIANTS.individualCaptainDecisionOnly, true);
  assert.equal(GROUP_AD_INVITATION_INVARIANTS.corporateCompanyAdsAllowed, false);
  assert.equal(GROUP_AD_INVITATION_INVARIANTS.createsThirdLayer, false);

  assert.equal(isCaptainGroupAdEligiblePure(captainSelfAd, 10), true);
  assert.equal(isCaptainGroupAdEligiblePure(captainSelfAd, 99), false);
  assert.equal(isCaptainGroupAdEligiblePure(corporateAd, 10), false);
  assert.equal(isCaptainGroupAdEligiblePure({ ...captainSelfAd, isLiveActive: false }, 10), false);
  assert.equal(isCaptainGroupAdEligiblePure({ ...captainSelfAd, ownerRestricted: true }, 10), false);
});

test('V2.50 Test 2: Cross-group same-district send fans out to eligible targets, blocks spam, blocks rejected & user_blocks', () => {
  const members = [
    { captainId: 'c-anchor', districtId: 10, activeConsented: true },
    { captainId: 'c-peer-1', districtId: 10, activeConsented: true },
    { captainId: 'c-rejected', districtId: 10, activeConsented: true, previouslyRejected: true },
    { captainId: 'c-opted-in', districtId: 10, activeConsented: true, alreadyOptedIn: true },
    { captainId: 'c-blocked', districtId: 10, activeConsented: true },
    { captainId: 'c-other-dist', districtId: 20, activeConsented: true },
  ];

  const off = evaluateSendGroupAdInvitation({
    enabled: false, senderCaptainId: 'c-sender', senderDistrictId: 10, senderConsentedInGroup: true,
    dailyInvitesSentLast24h: 0, ad: captainSelfAd, targetGroupAnchorId: 'c-anchor', targetGroupMembers: members,
  });
  assert.equal(off.allowed, false);
  assert.equal(off.reason, 'FEATURE_DISABLED');

  const sent = evaluateSendGroupAdInvitation({
    enabled: true, senderCaptainId: 'c-sender', senderDistrictId: 10, senderConsentedInGroup: true,
    dailyInvitesSentLast24h: 2, ad: captainSelfAd, targetGroupAnchorId: 'c-anchor', targetGroupMembers: members,
    blockedPairs: [['c-sender', 'c-blocked']],
  });
  assert.equal(sent.allowed, true);
  assert.equal(sent.createsThirdLayer, false);
  assert.deepEqual(sent.eligibleRecipientIds.sort(), ['c-anchor', 'c-peer-1']);

  const capped = evaluateSendGroupAdInvitation({
    enabled: true, senderCaptainId: 'c-sender', senderDistrictId: 10, senderConsentedInGroup: true,
    dailyInvitesSentLast24h: 20, ad: captainSelfAd, targetGroupAnchorId: 'c-anchor', targetGroupMembers: members,
  });
  assert.equal(capped.allowed, false);
  assert.equal(capped.reason, 'DAILY_CAP_REACHED');

  const corpBlocked = evaluateSendGroupAdInvitation({
    enabled: true, senderCaptainId: 'c-sender', senderDistrictId: 10, senderConsentedInGroup: true,
    dailyInvitesSentLast24h: 0, ad: corporateAd, targetGroupAnchorId: 'c-anchor', targetGroupMembers: members,
  });
  assert.equal(corpBlocked.allowed, false);
  assert.equal(corpBlocked.reason, 'CAPTAIN_AD_NOT_ELIGIBLE_IN_DISTRICT');
});

test('V2.50 Test 3: Strictly individual captain accept/reject ONLY, zero penalty on reject, and 1:1 capacity enforcement', () => {
  const baseInv = {
    adId: 'ad-cap-1', senderCaptainId: 'c-sender', recipientCaptainId: 'c-peer-1',
    targetGroupAnchorId: 'c-anchor', districtId: 10, status: 'PENDING' as const, isExpired: false,
  };

  // Another group member (even the anchor!) CANNOT accept or reject on behalf of c-peer-1
  const proxyBlocked = evaluateRespondGroupAdInvitation({
    enabled: true, callerCaptainId: 'c-anchor', callerDistrictId: 10, callerActiveInTargetGroup: true,
    invitation: baseInv, ad: captainSelfAd, accept: true, sameDistrictGroupMembersCount: 3, otherActiveDistinctAdsInWallet: 0,
  });
  assert.equal(proxyBlocked.allowed, false);
  assert.equal(proxyBlocked.reason, 'NOT_RECIPIENT_INDIVIDUAL_ONLY');

  // Individual captain rejects cleanly with 0% penalty and never blocks rider phones
  const rejected = evaluateRespondGroupAdInvitation({
    enabled: true, callerCaptainId: 'c-peer-1', callerDistrictId: 10, callerActiveInTargetGroup: true,
    invitation: baseInv, ad: captainSelfAd, accept: false, sameDistrictGroupMembersCount: 3, otherActiveDistinctAdsInWallet: 3,
  });
  assert.equal(rejected.allowed, true);
  assert.equal(rejected.nextStatus, 'REJECTED');
  assert.equal(rejected.blocksRiderPhones, false);
  assert.equal(rejected.penaltyApplied, 0);

  // Individual captain accepts within 1:1 capacity (and fails cleanly when full or expired)
  const accepted = evaluateRespondGroupAdInvitation({
    enabled: true, callerCaptainId: 'c-peer-1', callerDistrictId: 10, callerActiveInTargetGroup: true,
    invitation: baseInv, ad: captainSelfAd, accept: true, sameDistrictGroupMembersCount: 3, otherActiveDistinctAdsInWallet: 2,
  });
  assert.equal(accepted.allowed, true);
  assert.equal(accepted.nextStatus, 'ACCEPTED');
  assert.equal(accepted.deductsCorporateWallet, false);

  const full = evaluateRespondGroupAdInvitation({
    enabled: true, callerCaptainId: 'c-peer-1', callerDistrictId: 10, callerActiveInTargetGroup: true,
    invitation: baseInv, ad: captainSelfAd, accept: true, sameDistrictGroupMembersCount: 3, otherActiveDistinctAdsInWallet: 3,
  });
  assert.equal(full.allowed, false);
  assert.equal(full.reason, 'GROUP_WALLET_CAPACITY_REACHED');

  const expired = evaluateRespondGroupAdInvitation({
    enabled: true, callerCaptainId: 'c-peer-1', callerDistrictId: 10, callerActiveInTargetGroup: true,
    invitation: { ...baseInv, isExpired: true }, ad: captainSelfAd, accept: true, sameDistrictGroupMembersCount: 3, otherActiveDistinctAdsInWallet: 0,
  });
  assert.equal(expired.allowed, false);
  assert.equal(expired.nextStatus, 'EXPIRED');
});

test('V2.50 Test 4: Migrations #23/#24 invariants (<=250 lines, zero DROP, advisory lock, REVOKE, unified contract, zero Firebase)', () => {
  const mig23 = fs.readFileSync(path.join(root, 'supabase/migrations/20261223030000_restructuring_group_ad_invitations_schema.sql'), 'utf8');
  const mig24 = fs.readFileSync(path.join(root, 'supabase/migrations/20261223040000_restructuring_group_ad_invitations_rpcs.sql'), 'utf8');
  const engine = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/rank-v2-group-ad-invitations.ts'), 'utf8');
  const svc = fs.readFileSync(path.join(root, 'src/features/referral/services/captain-group-ad-invitations.ts'), 'utf8');
  const contract = fs.readFileSync(path.join(root, 'src/features/referral/contract.ts'), 'utf8');
  const barrel = fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/index.ts'), 'utf8');

  for (const [name, content] of [['mig23', mig23], ['mig24', mig24], ['engine', engine], ['svc', svc]] as const) {
    assert.ok(content.split('\n').length <= 250, `${name} must stay <= 250 lines`);
    assert.doesNotMatch(content, /firebase|firestore|lg_ad_nuclei/i, `${name} must have zero Firebase/Ad-Nucleus`);
  }
  assert.equal(barrel.trim().split('\n').length, 3, 'driver-tier/index.ts must remain untouched at 3 lines');

  const sql23 = mig23.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const sql24 = mig24.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const sql of [sql23, sql24]) {
    assert.doesNotMatch(sql, /\bDROP\s+(TABLE|COLUMN)\b/i);
    assert.doesNotMatch(sql, /ride_requests/i);
    assert.match(sql, /pg_advisory_xact_lock/i);
  }
  assert.match(sql23, /CREATE TABLE IF NOT EXISTS public\.captain_group_ad_invitations/i);
  assert.match(sql23, /public\.is_captain_group_ad_eligible/i);
  assert.match(sql23, /REVOKE ALL ON FUNCTION public\.is_captain_group_ad_eligible\(uuid, text, integer\) FROM PUBLIC, anon, authenticated/i);
  assert.match(sql24, /recipient_captain_id = v_caller FOR UPDATE/i);
  assert.match(sql24, /REVOKE ALL ON FUNCTION public\.send_captain_group_ad_invitation\(uuid, text, uuid\) FROM PUBLIC, anon/i);
  assert.match(sql24, /REVOKE ALL ON FUNCTION public\.respond_captain_group_ad_invitation\(uuid, boolean\) FROM PUBLIC, anon/i);
  assert.match(sql24, /REVOKE ALL ON FUNCTION public\.cancel_captain_group_ad_invitation\(uuid\) FROM PUBLIC, anon/i);
  assert.match(sql24, /REVOKE ALL ON FUNCTION public\.get_captain_group_ad_inbox_and_active_ads\(uuid\) FROM PUBLIC, anon/i);

  assert.match(contract, /sendCaptainGroupAdInvitation/);
  assert.match(contract, /respondCaptainGroupAdInvitation/);
  assert.match(contract, /cancelCaptainGroupAdInvitation/);
  assert.match(contract, /fetchCaptainGroupAdInboxAndActiveAds/);
});

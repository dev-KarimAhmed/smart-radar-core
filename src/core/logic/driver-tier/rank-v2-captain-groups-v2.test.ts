import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CAPTAIN_GROUPS_V2_INVARIANTS,
  computeDeduplicatedGroupAdvertisingAudience,
  evaluateAtomicExposureCap,
  evaluateBlueGroupJoinReview,
  evaluateGroupAutoWalletCapacity,
  selectTwoLayerCaptainGroup,
} from './rank-v2-captain-groups-v2';
import type { SlidingGroupMemberNode } from './rank-v2-captain-peer-linking';

function makeNode(
  captainId: string,
  serialId: string,
  parentCaptainId: string | null,
  grandparentCaptainId: string | null = null,
): SlidingGroupMemberNode {
  return {
    captainId,
    displayName: `Captain ${serialId}`,
    serialId,
    parentCaptainId,
    grandparentCaptainId,
    status: 'ACTIVE',
    consentRecordId: `DEC-C2C-${serialId}`,
  };
}

test('V2.42: Strictly 2 direct layers (WHITE + GREEN), unbounded size, zero 3rd-layer exposure, FLAG OFF default', () => {
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.featureEnabledByDefault, false);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.maxLayers, 2);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.memberCap, null);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.blueJoinRequiresFounder, false);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.groupWalletMinMembers, 2);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.groupWalletCapacityPerMember, 1);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.groupWalletRankIndependent, true);
  assert.equal(CAPTAIN_GROUPS_V2_INVARIANTS.groupWalletGeoScope, 'HOME_DISTRICT_ONLY');

  const nodes: SlidingGroupMemberNode[] = [
    makeNode('c-grandparent', 'C-1000', null, null),
    makeNode('c-parent', 'C-1001', 'c-grandparent', null),
    makeNode('c-me', 'C-1002', 'c-parent', 'c-grandparent'),
    makeNode('c-child1', 'C-1003', 'c-me', 'c-parent'),
    makeNode('c-child2', 'C-1004', 'c-me', 'c-parent'),
    makeNode('c-grandchild', 'C-1005', 'c-child1', 'c-me'),
  ];

  // FLAG OFF by default returns empty & consentRequired=true
  const disabled = selectTwoLayerCaptainGroup('c-me', nodes);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.allMembers.length, 0);

  // Enabled: strictly WHITE (c-parent) + GREEN (c-child1, c-child2); ZERO grandparent or grandchild!
  const snap = selectTwoLayerCaptainGroup('c-me', nodes, { enabled: true });
  assert.equal(snap.maxLayers, 2);
  assert.equal(snap.memberCap, null);
  assert.deepEqual(snap.whiteLayer.map((m) => m.captainId), ['c-parent']);
  assert.deepEqual(snap.greenLayer.map((m) => m.captainId), ['c-child1', 'c-child2']);
  assert.equal(snap.allMembers.some((m) => m.captainId === 'c-grandparent' || m.captainId === 'c-grandchild'), false);

  // V2.40 ban/block exclusion honored in 2-layer reader
  const filtered = selectTwoLayerCaptainGroup('c-me', nodes, {
    enabled: true,
    restrictedCaptainIds: new Set(['c-child1']),
    blockedPairs: [['c-me', 'c-parent']],
  });
  assert.equal(filtered.whiteLayer.length, 0);
  assert.deepEqual(filtered.greenLayer.map((m) => m.captainId), ['c-child2']);
});

test('V2.42: Blue Join allows ANY active group member to approve (no founder gate) with full V2.40 safety guards', () => {
  const nodes: SlidingGroupMemberNode[] = [
    makeNode('c-anchor', 'C-2001', null),
    makeNode('c-member-b', 'C-2002', 'c-anchor'),
    makeNode('c-outsider', 'C-2099', null),
    makeNode('c-solo', 'C-2050', null),
    makeNode('c-deep', 'C-2060', 'c-member-b'),
    makeNode('c-deeper', 'C-2070', 'c-deep'),
  ];

  // Non-founder active member (c-member-b) CAN approve c-solo into c-anchor's group
  const ok = evaluateBlueGroupJoinReview({
    enabled: true,
    requesterCaptainId: 'c-solo',
    reviewerCaptainId: 'c-member-b',
    groupAnchorCaptainId: 'c-anchor',
    approve: true,
    nodes,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.status, 'APPROVED');
  assert.equal(ok.requiresFounder, false);
  assert.equal(ok.penaltyApplied, 0);

  // Outsider cannot review
  const outsider = evaluateBlueGroupJoinReview({
    enabled: true,
    requesterCaptainId: 'c-solo',
    reviewerCaptainId: 'c-outsider',
    groupAnchorCaptainId: 'c-anchor',
    approve: true,
    nodes,
  });
  assert.equal(outsider.allowed, false);
  assert.equal(outsider.status, 'NOT_ACTIVE_GROUP_MEMBER');

  // Mutual block or ban blocks approval
  const blocked = evaluateBlueGroupJoinReview({
    enabled: true,
    requesterCaptainId: 'c-solo',
    reviewerCaptainId: 'c-member-b',
    groupAnchorCaptainId: 'c-anchor',
    approve: true,
    nodes,
    blockedPairs: [['c-solo', 'c-anchor']],
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.status, 'USER_BLOCK_ACTIVE');

  // Recursive 4-hop cycle blocked (c-anchor trying to join under c-deeper)
  const cycle = evaluateBlueGroupJoinReview({
    enabled: true,
    requesterCaptainId: 'c-anchor',
    reviewerCaptainId: 'c-deeper',
    groupAnchorCaptainId: 'c-deeper',
    approve: true,
    nodes,
  });
  assert.equal(cycle.allowed, false);
  assert.equal(cycle.status, 'CYCLE_BLOCKED');
});

test('V2.43: Independent 1:1 same-district group auto-wallet (>=2 members, UNRANKED=DIAMOND, graceful runout), zero-PII district audience, & exposure cap', () => {
  // 1 member only => wallet inactive (< 2)
  const solo = evaluateGroupAutoWalletCapacity({
    enabled: true, viewerDistrictId: 10, activeGroupCampaignsCount: 0, optIn: true,
    groupMembers: [{ captainId: 'c1', districtId: 10, tier: 'DIAMOND', status: 'ACTIVE', consentRecordId: 'D1' }],
  });
  assert.equal(solo.allowed, false);
  assert.equal(solo.reason, 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED');
  assert.equal(solo.walletCapacity, 0);

  // 2 same-district members (UNRANKED + DIAMOND) + 1 cross-district + 1 suspended => capacity = 2 (1:1 same-district only)
  const members = [
    { captainId: 'c-unranked', districtId: 10, tier: 'UNRANKED' as const, status: 'ACTIVE' as const, consentRecordId: 'D1' },
    { captainId: 'c-diamond', districtId: 10, tier: 'DIAMOND' as const, status: 'ACTIVE' as const, consentRecordId: 'D2' },
    { captainId: 'c-other-dist', districtId: 20, tier: 'GOLD' as const, status: 'ACTIVE' as const, consentRecordId: 'D3' },
    { captainId: 'c-banned', districtId: 10, tier: 'SILVER' as const, status: 'ACTIVE' as const, consentRecordId: 'D4', isRestricted: true },
  ];
  const ok = evaluateGroupAutoWalletCapacity({ enabled: true, viewerDistrictId: 10, groupMembers: members, activeGroupCampaignsCount: 1, optIn: true });
  assert.equal(ok.allowed, true);
  assert.equal(ok.walletCapacity, 2);
  assert.equal(ok.rankIndependent, true);
  assert.equal(ok.walletScope, 'HOME_DISTRICT_ONLY');
  assert.equal(ok.deductsCorporateWallet, false);

  // Shrink graceful runout: 3 running ads when capacity shrank to 2 => blocks NEW adds only, preserves existing (0 penalty)
  const shrink = evaluateGroupAutoWalletCapacity({ enabled: true, viewerDistrictId: 10, groupMembers: members, activeGroupCampaignsCount: 3, optIn: true });
  assert.equal(shrink.allowed, false);
  assert.equal(shrink.reason, 'GROUP_WALLET_CAPACITY_REACHED');
  assert.equal(shrink.gracefulRunoutOnly, true);
  assert.equal(shrink.penaltyApplied, 0);

  // Individual Opt-Out succeeds cleanly and NEVER blocks rider phones
  const optOut = evaluateGroupAutoWalletCapacity({ enabled: true, viewerDistrictId: 10, groupMembers: members, activeGroupCampaignsCount: 2, optIn: false });
  assert.equal(optOut.allowed, true);
  assert.equal(optOut.blocksRiderPhones, false);
  assert.equal(optOut.penaltyApplied, 0);

  // Zero-PII home-district-only deduplicated group advertising audience
  const audience = computeDeduplicatedGroupAdvertisingAudience({
    sameDistrictGroupCaptainIds: new Set(['c-unranked', 'c-diamond']),
    homeDistrictId: 10,
    edges: [
      { captainId: 'c-unranked', riderId: 'r1', source: 'ACTIVE_INVITE_LINK', districtId: 10 },
      { captainId: 'c-diamond', riderId: 'r1', source: 'GREEN_HEART_FAVORITE', districtId: 10 },
      { captainId: 'c-diamond', riderId: 'r2', source: 'GREEN_HEART_FAVORITE', districtId: 10 },
      { captainId: 'c-unranked', riderId: 'r3', source: 'TRANSIENT_TRIP', districtId: 10 },
      { captainId: 'c-unranked', riderId: 'r4', source: 'ACTIVE_INVITE_LINK', districtId: 20 },
    ],
  });
  assert.equal(audience.uniqueAdvertisingRiders, 2);
  assert.equal(audience.walletScope, 'HOME_DISTRICT_ONLY');
  assert.equal(audience.containsPii, false);

  // Atomic key dedup & hourly exposure cap
  const dup = evaluateAtomicExposureCap({
    atomicKey: 'AD-1001', stage: 'EXPOSURE', alreadyRecordedKeysInWindow: new Set(['AD-1001::EXPOSURE']),
    exposuresLastHour: 1, exposuresLastDay: 5, maxPerHour: 6, maxPerDay: 30,
  });
  assert.equal(dup.duplicate, true);
  const capped = evaluateAtomicExposureCap({
    atomicKey: 'AD-1002', stage: 'EXPOSURE', alreadyRecordedKeysInWindow: new Set(),
    exposuresLastHour: 6, exposuresLastDay: 10, maxPerHour: 6, maxPerDay: 30,
  });
  assert.equal(capped.capped, true);
  assert.equal(capped.reason, 'HOURLY_CAP_REACHED');
});

test('V2.43–V2.45: Migrations #14/#15/#16/#17 & Bridge #1 invariants (<=250 lines, zero Firebase, zero Ad Nucleus, zero triggers on ride_requests)', () => {
  const root = process.cwd();
  const mig14 = fs.readFileSync(path.join(root, 'supabase/migrations/20261222010000_restructuring_two_layer_groups_and_blue_join.sql'), 'utf8');
  const mig15 = fs.readFileSync(path.join(root, 'supabase/migrations/20261222020000_restructuring_group_audience_quotas_and_exposure.sql'), 'utf8');
  const mig16 = fs.readFileSync(path.join(root, 'supabase/migrations/20261222030000_restructuring_group_auto_wallet_district_scope.sql'), 'utf8');
  const mig17 = fs.readFileSync(path.join(root, 'supabase/migrations/20261222040000_restructuring_invite_link_revoke_hardening.sql'), 'utf8');

  for (const [name, sql] of [['Migration #14', mig14], ['Migration #15', mig15], ['Migration #16', mig16], ['Migration #17', mig17]] as const) {
    const executableSql = sql.replace(/--.*$/gm, '');
    assert.ok(sql.split('\n').length <= 250, `${name} must stay <= 250 lines`);
    assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i, `${name} must be 100% additive`);
    assert.doesNotMatch(executableSql, /CREATE\s+TRIGGER.*ride_requests/i, `${name} must not attach triggers to ride_requests`);
    assert.doesNotMatch(sql, /advertising_nuclei|lg_ad_nuclei|النواة الإعلانية/i, `${name} must have zero Ad Nucleus references`);
    assert.match(executableSql, /REVOKE ALL ON FUNCTION/i, `${name} must revoke PUBLIC/anon execute`);
  }

  assert.match(mig14, /'max_layers', 2/);
  assert.match(mig14, /'member_cap', NULL/);
  assert.match(mig15, /'SENT', 'DELIVERED', 'IMPRESSION', 'EXPOSURE'/);
  assert.match(mig16, /get_captain_group_wallet_summary/);
  assert.match(mig16, /HOME_DISTRICT_ONLY/);
  assert.match(mig16, /rank_independent/);
  assert.match(mig17, /get_rider_linked_captain\(\)/);
  assert.match(mig17, /get_captain_referred_riders\(\)/);
  assert.match(mig17, /get_safe_counterpart_profiles\(uuid\[\]\)/);

  const adminGet = fs.readFileSync(path.join(root, 'src/app/api/admin/users/services/users-get-handler.ts'), 'utf8');
  const adminSim = fs.readFileSync(path.join(root, 'src/app/api/admin/users/services/users-referrals-actions.ts'), 'utf8');
  const linkedCard = fs.readFileSync(path.join(root, 'src/features/referral/components/linked-captain-card.tsx'), 'utf8');
  assert.match(adminGet, /\.is\('unlinked_at',\s*null\)/, 'Admin GET must filter active referrals only');
  assert.match(adminSim, /\.is\('unlinked_at',\s*null\)/, 'Admin simulate must filter active referrals only');
  assert.doesNotMatch(linkedCard, /dispatchEvent\(new CustomEvent\('radar_favorites_updated'\)\)/, 'LinkedCaptainCard must not double-dispatch favorites event');

  for (const rel of ['src/core/logic/driver-tier/rank-v2-captain-groups-v2.ts', 'src/features/referral/services/captain-group-spread.ts', 'src/core/logic/driver-tier/rank-v2-captain-groups-v2.test.ts']) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(content.split('\n').length <= 250, `${rel} must stay <= 250 lines`);
    if (!rel.endsWith('.test.ts')) assert.doesNotMatch(content, /from\s+['"]firebase|firebase\/|@firebase|firestore/i, `${rel} must honor ZERO_FIREBASE`);
  }
  assert.equal(fs.readFileSync(path.join(root, 'src/core/logic/driver-tier/index.ts'), 'utf8').trim().split('\n').length, 3, 'V1 driver-tier/index.ts must remain untouched');
});

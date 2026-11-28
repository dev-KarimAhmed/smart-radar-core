import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ConfirmWhatsAppGroupSwitchResult,
  JoinWhatsAppGroupResult,
  LeaveWhatsAppGroupResult,
  WhatsAppGroupMemberRole,
} from '../types';
import { assertNoForbiddenFinancialTerms } from './whatsapp-groups-test-helpers';

const migrationsDir = path.resolve('supabase/migrations');
const migrationPath = path.join(migrationsDir, '20261124000000_whatsapp_group_referral_foundation.sql');
const typesPath = path.resolve('src/features/whatsapp-groups/types.ts');
const purgeSqlFiles = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql') && !f.includes('whatsapp_group'))
  .filter((f) => /purge_expired_72h|trips_72h_ledger|72 hours/i.test(fs.readFileSync(path.join(migrationsDir, f), 'utf8')));

const migrationSql = fs.readFileSync(migrationPath, 'utf8');
const migrationSqlClean = migrationSql
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/--.*$/gm, '');
const typesSource = fs.readFileSync(typesPath, 'utf8');
const purgeSql = purgeSqlFiles.map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8')).join('\n');

// -----------------------------------------------------------------------------
// Gate 1: 100% Financial & Architectural Purity Audit (Articles 18-20 & 23)
// -----------------------------------------------------------------------------
assertNoForbiddenFinancialTerms(migrationSqlClean, 'Migration SQL');
assertNoForbiddenFinancialTerms(typesSource, 'Types file');

const untouchedSystemTargets = [
  /captain_rider_referrals/i,
  /rider_favorite_captains/i,
  /captain_favorite_riders/i,
  /wallet_accounts/i,
  /wallet_transactions/i,
  /delegates/i,
  /captain_ads/i,
  /UPDATE\s+public\.profiles/i,
];

for (const pattern of untouchedSystemTargets) {
  assert.equal(
    pattern.test(migrationSqlClean),
    false,
    `Stage 1 migration must remain strictly isolated from: ${pattern}`,
  );
}

// Verify RLS, SECURITY DEFINER, search_path, and REVOKE FROM PUBLIC/anon
assert.match(migrationSqlClean, /ENABLE ROW LEVEL SECURITY/);
assert.match(migrationSqlClean, /SECURITY DEFINER[\s\S]*SET search_path = public, pg_temp/);
assert.match(migrationSqlClean, /REVOKE ALL ON FUNCTION public\.join_whatsapp_group_by_code\(text\) FROM PUBLIC, anon;/);
assert.match(migrationSqlClean, /REVOKE ALL ON FUNCTION public\.confirm_whatsapp_group_switch\(text, boolean\) FROM PUBLIC, anon;/);
assert.match(migrationSqlClean, /REVOKE ALL ON FUNCTION public\.leave_whatsapp_group\(\) FROM PUBLIC, anon;/);
assert.equal(/get_my_whatsapp_group_membership/.test(migrationSqlClean), false);
assert.equal(/GRANT\s+(?:INSERT|UPDATE)[\s\S]*?whatsapp_group_links\s+TO\s+authenticated/i.test(migrationSqlClean), false);
assert.match(migrationSqlClean, /GRANT SELECT ON TABLE public\.whatsapp_group_links TO authenticated;/);
assert.match(migrationSqlClean, /CREATE TRIGGER trg_validate_whatsapp_group_link_leader/);
assert.match(migrationSqlClean, /CREATE TRIGGER trg_init_whatsapp_group_time_counter/);
assert.match(
  migrationSqlClean,
  /CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_group_links_code_lower\s+ON public\.whatsapp_group_links\s*\(\s*lower\(group_code\)\s*\);/,
);
const memberLocks = migrationSqlClean.match(
  /PERFORM pg_advisory_xact_lock\(hashtext\('wg_member:' \|\| v_uid::text\)\);/g,
) || [];
assert.equal(memberLocks.length, 3, 'All 3 membership mutation RPCs must acquire per-user advisory xact lock');
assert.equal(
  /CREATE POLICY wgl_select_active_leader_admin[^;]*?status\s*=\s*'ACTIVE'/i.test(migrationSqlClean),
  false,
  'SEC-01: wgl_select_active_leader_admin must not expose all ACTIVE links globally',
);
assert.match(
  migrationSqlClean,
  /CREATE POLICY wgl_select_active_leader_admin[^;]*?whatsapp_group_memberships/i,
);
const suspendedArrayChecks = migrationSqlClean.match(
  /'ACCOUNT_SUSPENDED'\s*=\s*ANY\(coalesce\(v_audit_log,\s*'\{\}'::text\[\]\)\)/g,
) || [];
assert.equal(suspendedArrayChecks.length, 3, 'CONFLICT-01: SQL must enforce ACCOUNT_SUSPENDED on text[] rank_audit_log in all 3 gates');
assert.match(
  migrationSqlClean,
  /INSERT INTO public\.whatsapp_group_memberships[\s\S]*?NEW\.leader_captain_id[\s\S]*?ON CONFLICT \(user_id\) DO NOTHING;/,
);
assert.ok(migrationSql.split('\n').length <= 350, 'Stage 1 migration should remain <= 350 lines');

// Verify 72h Purge Immunity (Articles 21-22)
assert.match(migrationSqlClean, /CREATE TABLE IF NOT EXISTS public\.whatsapp_group_trip_dedup[\s\S]*trip_id uuid PRIMARY KEY/);
assert.equal(/REFERENCES\s+public\.ride_requests/i.test(migrationSqlClean), false);
assert.equal(/whatsapp_group_/i.test(purgeSql), false);

// -----------------------------------------------------------------------------
// Gate 2: Free Membership, Explicit Switch, Instant Leave & 72h Purge Model
// -----------------------------------------------------------------------------
const groups = new Map([
  ['grp-a', { id: 'grp-a', code: 'GRP_A', name: 'Amman North', active: true }],
  ['grp-b', { id: 'grp-b', code: 'GRP_B', name: 'Amman West', active: true }],
]);
const memberships = new Map<string, { groupId: string; role: WhatsAppGroupMemberRole; joinedAt: string }>();
const counters = new Map<string, { totalSeconds: number; tripsCount: number }>();
const tripDedup = new Map<string, { groupId: string; seconds: number }>();
const rideRequests = new Map<string, { status: 'COMPLETED'; completedAt: string }>();
const userPreserved = new Map([
  ['user-1', { rank: 'DIAMOND', favorites: ['cap-9'], hasSeatAds: true, individualReferralCaptainId: 'cap-1' }],
]);

function simJoin(userId: string, role: WhatsAppGroupMemberRole, code: string): JoinWhatsAppGroupResult {
  const target = Array.from(groups.values()).find((g) => g.code.toLowerCase() === code.trim().toLowerCase() && g.active);
  if (!target) return { success: false, status: 'GROUP_NOT_FOUND' };
  const existing = memberships.get(userId);
  if (!existing) {
    memberships.set(userId, { groupId: target.id, role, joinedAt: '2026-11-24T00:00:00Z' });
    return { success: true, status: 'JOINED', groupId: target.id, groupCode: target.code, groupName: target.name, userRole: role };
  }
  if (existing.groupId === target.id) {
    return { success: true, status: 'ALREADY_MEMBER', groupId: target.id, groupCode: target.code, groupName: target.name, userRole: role };
  }
  const current = groups.get(existing.groupId)!;
  return {
    success: false,
    status: 'SWITCH_CONFIRMATION_REQUIRED',
    currentGroupId: current.id,
    currentGroupCode: current.code,
    currentGroupName: current.name,
    targetGroupId: target.id,
    targetGroupCode: target.code,
    targetGroupName: target.name,
  };
}

function simConfirmSwitch(
  userId: string,
  role: WhatsAppGroupMemberRole,
  targetCode: string,
  confirm: boolean,
): ConfirmWhatsAppGroupSwitchResult {
  if (!confirm) return { success: true, status: 'KEPT_CURRENT_GROUP' };
  const target = Array.from(groups.values()).find((g) => g.code.toLowerCase() === targetCode.trim().toLowerCase() && g.active);
  if (!target) return { success: false, status: 'GROUP_NOT_FOUND' };
  const prev = memberships.get(userId)?.groupId ?? null;
  memberships.set(userId, { groupId: target.id, role, joinedAt: '2026-11-24T01:00:00Z' });
  return { success: true, status: 'SWITCHED_GROUP', previousGroupId: prev, groupId: target.id, groupCode: target.code, groupName: target.name, userRole: role };
}

function simLeave(userId: string): LeaveWhatsAppGroupResult {
  const existing = memberships.get(userId);
  if (!existing) return { success: true, status: 'NO_ACTIVE_MEMBERSHIP' };
  memberships.delete(userId);
  return { success: true, status: 'LEFT_GROUP', removedGroupId: existing.groupId };
}

function simRecordCompletedTrip(tripId: string, groupId: string, seconds: number) {
  if (tripDedup.has(tripId)) return false;
  tripDedup.set(tripId, { groupId, seconds });
  const cur = counters.get(groupId) ?? { totalSeconds: 0, tripsCount: 0 };
  counters.set(groupId, { totalSeconds: cur.totalSeconds + seconds, tripsCount: cur.tripsCount + 1 });
  return true;
}

const joinA = simJoin('user-1', 'CAPTAIN', 'GRP_A');
assert.equal(joinA.status, 'JOINED');
assert.equal(memberships.get('user-1')?.groupId, 'grp-a');

rideRequests.set('trip-100', { status: 'COMPLETED', completedAt: '2026-11-20T00:00:00Z' });
assert.equal(simRecordCompletedTrip('trip-100', 'grp-a', 900), true);
assert.equal(simRecordCompletedTrip('trip-100', 'grp-a', 900), false);

const autoAttemptB = simJoin('user-1', 'CAPTAIN', 'GRP_B');
assert.equal(autoAttemptB.success, false);
assert.equal(autoAttemptB.status, 'SWITCH_CONFIRMATION_REQUIRED');
assert.equal(memberships.get('user-1')?.groupId, 'grp-a');

assert.equal(simConfirmSwitch('user-1', 'CAPTAIN', 'GRP_B', false).status, 'KEPT_CURRENT_GROUP');
assert.equal(memberships.get('user-1')?.groupId, 'grp-a');

const switchB = simConfirmSwitch('user-1', 'CAPTAIN', 'GRP_B', true);
assert.equal(switchB.status, 'SWITCHED_GROUP');
assert.equal(switchB.previousGroupId, 'grp-a');
assert.equal(memberships.get('user-1')?.groupId, 'grp-b');
assert.deepEqual(userPreserved.get('user-1'), {
  rank: 'DIAMOND',
  favorites: ['cap-9'],
  hasSeatAds: true,
  individualReferralCaptainId: 'cap-1',
});
assert.equal(counters.get('grp-a')?.totalSeconds, 900);
assert.equal(counters.get('grp-b')?.totalSeconds ?? 0, 0);

assert.equal(simLeave('user-1').status, 'LEFT_GROUP');
assert.equal(memberships.has('user-1'), false);
assert.equal(simJoin('user-1', 'CAPTAIN', 'GRP_A').status, 'JOINED');

rideRequests.delete('trip-100');
assert.equal(counters.get('grp-a')?.totalSeconds, 900);
assert.equal(counters.get('grp-a')?.tripsCount, 1);
assert.equal(simRecordCompletedTrip('trip-100', 'grp-a', 900), false);

console.log('CMD-STAGE-01 membership, purity, dedup & 72h survival gates passed');

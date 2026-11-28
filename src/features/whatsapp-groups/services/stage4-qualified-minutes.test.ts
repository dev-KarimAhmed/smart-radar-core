import './whatsapp-groups-test-env';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeNonOverlappingSeconds,
  evaluateAndRecordQualifiedTrip,
  getMyWhatsAppGroupLeaderMinutes,
  mapLeaderMinutesPayload,
  type QualifiedTripInput,
  type QualifiedTripLedgerState,
} from './whatsapp-group-qualified-minutes';
import type { RpcLikeClient } from './whatsapp-group-membership';
import { assertNoForbiddenFinancialTerms, readTsFilesRecursive } from './whatsapp-groups-test-helpers';

function makeLedgerState(): QualifiedTripLedgerState {
  return {
    activeGroupIds: new Set(['grp-a', 'grp-b']),
    memberships: new Map<string, string>([
      ['cap-a', 'grp-a'], ['rider-a1', 'grp-a'], ['rider-a2', 'grp-a'],
      ['rider-b1', 'grp-b'], ['cap-b', 'grp-b'],
      ['cap-off', 'grp-inactive'], ['rider-off', 'grp-inactive'],
    ]),
    recordedTripIds: new Set<string>(),
    captainIntervals: new Map(),
    cumulativeSeconds: new Map(),
    monthlySeconds: new Map(),
  };
}

function mkTrip(
  tripId: string,
  captainId: string,
  riderId: string,
  startedAt: string,
  completedAt: string,
  status = 'COMPLETED',
): QualifiedTripInput {
  return { tripId, status, captainId, riderId, startedAt, completedAt };
}

// -----------------------------------------------------------------------------
// Gate 1: Strict A === A + COMPLETED Qualification (Articles 4, 9-10)
// -----------------------------------------------------------------------------
const state = makeLedgerState();

const okTrip = evaluateAndRecordQualifiedTrip(mkTrip('trip-1', 'cap-a', 'rider-a1', '2026-11-24T10:00:00Z', '2026-11-24T10:20:00Z'), state);
assert.equal(okTrip.credited, true);
assert.equal(okTrip.reason, 'CREDITED');
assert.equal(okTrip.qualifiedSeconds, 1200);
assert.equal(okTrip.periodMonth, '2026-11');
assert.equal(state.cumulativeSeconds.get('grp-a'), 1200);
assert.equal(state.monthlySeconds.get('grp-a:2026-11'), 1200);

const mismatch = evaluateAndRecordQualifiedTrip(mkTrip('trip-mismatch', 'cap-a', 'rider-b1', '2026-11-24T11:00:00Z', '2026-11-24T11:15:00Z'), state);
assert.equal(mismatch.credited, false);
assert.equal(mismatch.reason, 'GROUP_MISMATCH');
assert.equal(mismatch.qualifiedSeconds, 0);

assert.equal(evaluateAndRecordQualifiedTrip(mkTrip('trip-no-rider', 'cap-a', 'rider-ungrouped', '2026-11-24T11:20:00Z', '2026-11-24T11:30:00Z'), state).reason, 'MEMBERSHIP_MISSING');
assert.equal(evaluateAndRecordQualifiedTrip(mkTrip('trip-no-cap', 'cap-ungrouped', 'rider-a1', '2026-11-24T11:20:00Z', '2026-11-24T11:30:00Z'), state).reason, 'MEMBERSHIP_MISSING');
assert.equal(evaluateAndRecordQualifiedTrip(mkTrip('trip-inactive', 'cap-off', 'rider-off', '2026-11-24T11:20:00Z', '2026-11-24T11:30:00Z'), state).reason, 'GROUP_INACTIVE');

for (const badStatus of ['CANCELLED', 'ACTIVE', 'TRIP_ACTIVE', 'PENDING']) {
  const res = evaluateAndRecordQualifiedTrip(mkTrip(`trip-${badStatus}`, 'cap-a', 'rider-a1', '2026-11-24T12:00:00Z', '2026-11-24T12:10:00Z', badStatus), state);
  assert.equal(res.credited, false);
  assert.equal(res.reason, 'TRIP_NOT_COMPLETED');
}

// -----------------------------------------------------------------------------
// Gate 2: Idempotency, Multi-Rider Overlap Clipping & Monthly Non-Migration
// -----------------------------------------------------------------------------
const duplicateTrip = evaluateAndRecordQualifiedTrip(mkTrip('trip-1', 'cap-a', 'rider-a1', '2026-11-24T10:00:00Z', '2026-11-24T10:20:00Z'), state);
assert.equal(duplicateTrip.reason, 'ALREADY_RECORDED');
assert.equal(state.cumulativeSeconds.get('grp-a'), 1200);

const partialOverlap = evaluateAndRecordQualifiedTrip(mkTrip('trip-overlap-partial', 'cap-a', 'rider-a2', '2026-11-24T10:10:00Z', '2026-11-24T10:30:00Z'), state);
assert.equal(partialOverlap.credited, true);
assert.equal(partialOverlap.qualifiedSeconds, 600);
assert.equal(state.cumulativeSeconds.get('grp-a'), 1800);

const fullOverlap = evaluateAndRecordQualifiedTrip(mkTrip('trip-overlap-full', 'cap-a', 'rider-a2', '2026-11-24T10:05:00Z', '2026-11-24T10:15:00Z'), state);
assert.equal(fullOverlap.credited, false);
assert.equal(fullOverlap.reason, 'OVERLAPPING_TIME_ALREADY_CREDITED');
assert.equal(state.cumulativeSeconds.get('grp-a'), 1800);

const nextMemberships = new Map(state.memberships);
nextMemberships.set('cap-a', 'grp-b');
state.memberships = nextMemberships;

const crossGroupOverlap = evaluateAndRecordQualifiedTrip(mkTrip('trip-cross-overlap', 'cap-a', 'rider-b1', '2026-11-24T10:15:00Z', '2026-11-24T10:25:00Z'), state);
assert.equal(crossGroupOverlap.credited, false);
assert.equal(state.cumulativeSeconds.get('grp-a'), 1800);
assert.equal(state.cumulativeSeconds.get('grp-b') ?? 0, 0);

const nextMonthTrip = evaluateAndRecordQualifiedTrip(mkTrip('trip-dec', 'cap-a', 'rider-b1', '2026-12-01T08:00:00Z', '2026-12-01T08:15:00Z'), state);
assert.equal(nextMonthTrip.credited, true);
assert.equal(nextMonthTrip.periodMonth, '2026-12');
assert.equal(nextMonthTrip.qualifiedSeconds, 900);
assert.equal(state.cumulativeSeconds.get('grp-a'), 1800);
assert.equal(state.monthlySeconds.get('grp-b:2026-12'), 900);

// 240-min cap (14400s), Package B started_at fallback & restricted-leader guard
assert.equal(computeNonOverlappingSeconds(Date.parse('2026-11-24T00:00:00Z'), Date.parse('2026-11-24T10:00:00Z'), []), 14400);
const fallbackTrip = evaluateAndRecordQualifiedTrip(
  { tripId: 'trip-fb', status: 'COMPLETED', captainId: 'cap-a', riderId: 'rider-b1', startedAt: null, arrivedAt: '2026-12-02T09:00:00Z', completedAt: '2026-12-02T09:10:00Z' },
  state,
);
assert.equal(fallbackTrip.credited, true);
assert.equal(fallbackTrip.qualifiedSeconds, 600);
assert.equal(
  evaluateAndRecordQualifiedTrip({ tripId: 'trip-no-ts', status: 'COMPLETED', captainId: 'cap-a', riderId: 'rider-b1', startedAt: null, completedAt: '2026-12-02T09:30:00Z' }, state).reason,
  'INVALID_TRIP_WINDOW',
);
assert.equal(
  evaluateAndRecordQualifiedTrip(
    mkTrip('trip-banned-leader', 'cap-a', 'rider-b1', '2026-12-03T10:00:00Z', '2026-12-03T10:10:00Z'),
    { ...state, inactiveLeaderGroupIds: new Set(['grp-b']) },
  ).reason,
  'GROUP_INACTIVE',
);
// Independent Article Clause 1: Captain exit stops subsequent crediting while preserving prior minutes
const postExitMemberships = new Map(state.memberships);
postExitMemberships.delete('cap-a');
const postExitTrip = evaluateAndRecordQualifiedTrip(
  mkTrip('trip-post-exit', 'cap-a', 'rider-b1', '2026-12-04T10:00:00Z', '2026-12-04T10:20:00Z'),
  { ...state, memberships: postExitMemberships },
);
assert.equal(postExitTrip.credited, false);
assert.equal(postExitTrip.reason, 'MEMBERSHIP_MISSING');
assert.equal(state.cumulativeSeconds.get('grp-a'), 1800);
assert.equal(state.monthlySeconds.get('grp-b:2026-12'), 1500);

// -----------------------------------------------------------------------------
// Gate 3: Leader Minutes Read-Only RPC Wrapper
// -----------------------------------------------------------------------------
async function runRpcChecks() {
  const nonLeaderClient: RpcLikeClient = {
    async rpc(fn) {
      assert.equal(fn, 'get_my_whatsapp_group_leader_minutes');
      return { data: { is_group_leader: false, period_month: '2026-11' }, error: null };
    },
  };
  const nonLeaderRes = await getMyWhatsAppGroupLeaderMinutes(nonLeaderClient);
  assert.equal(nonLeaderRes.isGroupLeader, false);
  assert.equal(nonLeaderRes.currentMonthMinutes, 0);

  const leaderClient: RpcLikeClient = {
    async rpc(fn) {
      assert.equal(fn, 'get_my_whatsapp_group_leader_minutes');
      return {
        data: {
          is_group_leader: true, period_month: '2026-11',
          current_month_seconds: 1850, current_month_minutes: 30,
          total_qualified_seconds: 5400, total_qualified_minutes: 90,
        },
        error: null,
      };
    },
  };
  const leaderRes = await getMyWhatsAppGroupLeaderMinutes(leaderClient);
  assert.equal(leaderRes.isGroupLeader, true);
  assert.equal(leaderRes.currentMonthMinutes, 30);
  assert.equal(leaderRes.totalQualifiedMinutes, 90);
  assert.equal(mapLeaderMinutesPayload(null).isGroupLeader, false);

  // Independent Article Clause 3: multi-link owner keeps strictly separate per-link counters
  const multiMapped = mapLeaderMinutesPayload({
    is_group_leader: true, period_month: '2026-11', current_month_seconds: 1200, total_qualified_seconds: 3600,
    links: [
      { group_id: 'g-1', group_code: 'WA_1', group_name: 'Group One', status: 'ACTIVE', current_month_seconds: 1200, total_qualified_seconds: 3600 },
      { group_id: 'g-2', group_code: 'WA_2', group_name: 'Group Two', status: 'ACTIVE', current_month_seconds: 600, total_qualified_seconds: 1800 },
    ],
  });
  assert.equal(multiMapped.links?.length, 2);
  assert.equal(multiMapped.links?.[0].currentMonthMinutes, 20);
  assert.equal(multiMapped.links?.[1].currentMonthMinutes, 10);
  assert.notEqual(multiMapped.links?.[0].totalQualifiedSeconds, multiMapped.links?.[1].totalQualifiedSeconds);
}

// -----------------------------------------------------------------------------
// Gate 4: SQL Security, Financial Purity, Exact History Placement & Profile Lock
// -----------------------------------------------------------------------------
const sqlSrc = fs.readFileSync(path.resolve('supabase/migrations/20261124010000_whatsapp_group_qualified_minutes.sql'), 'utf8');
assert.ok(sqlSrc.split('\n').length <= 350, 'Stage 4 SQL migration must be <= 350 lines');
assertNoForbiddenFinancialTerms(sqlSrc, 'Stage 4 SQL migration');
assert.match(sqlSrc, /SECURITY DEFINER SET search_path = public, pg_temp/);
assert.match(sqlSrc, /pg_advisory_xact_lock/);
assert.match(sqlSrc, /ON CONFLICT \(trip_id\) DO NOTHING/);
assert.match(sqlSrc, /AFTER UPDATE OF status ON public\.ride_requests/);
assert.match(sqlSrc, /REVOKE ALL ON FUNCTION public\.record_whatsapp_group_completed_trip\(uuid\) FROM PUBLIC, anon, authenticated/);
assert.match(sqlSrc, /REVOKE ALL ON FUNCTION public\.get_my_whatsapp_group_leader_minutes\(\) FROM PUBLIC, anon/);
assert.equal(/consume_captain_radar_minutes|charge_wallet_for_trip_time/.test(sqlSrc), false);

const stage4Files = {
  service: path.resolve('src/features/whatsapp-groups/services/whatsapp-group-qualified-minutes.ts'),
  hook: path.resolve('src/features/whatsapp-groups/hooks/use-whatsapp-group-leader-minutes.ts'),
  row: path.resolve('src/features/whatsapp-groups/components/history-group-minutes-row.tsx'),
};
for (const [label, filePath] of Object.entries(stage4Files)) {
  const src = fs.readFileSync(filePath, 'utf8');
  assertNoForbiddenFinancialTerms(src, `Stage 4 ${label}`);
  assert.ok(src.split('\n').length <= 250, `Stage 4 ${label} must be <= 250 lines`);
}
const rowSrc = fs.readFileSync(stage4Files.row, 'utf8');
assert.match(rowSrc, /const styles = \{[\s\S]*\} as const;/);
assert.equal(/className="[^"]+"/.test(rowSrc), false, 'HistoryGroupMinutesRow must not use inline className strings');
assert.match(rowSrc, /periodMonth/);
assert.match(rowSrc, /totalQualifiedFormatted/);
assert.match(rowSrc, /confirmLeave/);

const arJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/ar.json'), 'utf8'));
const enJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/en.json'), 'utf8'));
assertNoForbiddenFinancialTerms(JSON.stringify(arJson.whatsappGroupHistory || {}), 'ar.json whatsappGroupHistory');
assertNoForbiddenFinancialTerms(JSON.stringify(enJson.whatsappGroupHistory || {}), 'en.json whatsappGroupHistory');
assert.deepEqual(Object.keys(arJson.whatsappGroupHistory || {}).sort(), Object.keys(enJson.whatsappGroupHistory || {}).sort());
assert.ok(arJson.whatsappGroupHistory?.periodLabel?.includes('{period}') && enJson.whatsappGroupHistory?.periodLabel?.includes('{period}'));
const functionsPkgPath = path.resolve('functions/package.json');
if (fs.existsSync(functionsPkgPath)) assert.equal(/whatsapp-groups|stage4/i.test(fs.readFileSync(functionsPkgPath, 'utf8')), false, 'functions/package.json untouched');

assert.match(fs.readFileSync(stage4Files.hook, 'utf8'), /onAuthStateChange/);
const historyCapSrc = fs.readFileSync(path.resolve('src/features/account/components/history-tab/history-captain-view.tsx'), 'utf8');
const historyRiderSrc = fs.readFileSync(path.resolve('src/features/account/components/history-tab/history-passenger-view.tsx'), 'utf8');
assert.match(historyCapSrc, /<HistoryGroupMinutesRow[^>]*isCaptain=\{(?:isCaptain|true)\}[^>]*userId=\{user\?\.uid\}/);
assert.match(historyRiderSrc, /<HistoryGroupMinutesRow[^>]*isCaptain=\{false\}[^>]*userId=\{user\?\.uid\}/);
const minutesIdx = historyCapSrc.lastIndexOf('<HistoryGroupMinutesRow');
const favoritesIdx = historyCapSrc.indexOf('<HistoryFavoriteRiders');
assert.ok(minutesIdx > 0 && favoritesIdx > minutesIdx, 'HistoryGroupMinutesRow must appear directly above HistoryFavoriteRiders');

const profileFiles = [
  path.resolve('src/features/captain/components/driver-profile-tab.tsx'),
  path.resolve('src/features/account/components/profile-tab.tsx'),
  ...readTsFilesRecursive(path.resolve('src/features/account/components/profile-tab')),
  ...readTsFilesRecursive(path.resolve('src/features/captain/components/profile')),
];
for (const filePath of profileFiles) assert.equal(/HistoryGroupMinutesRow|whatsappGroupHistory|get_my_whatsapp_group_leader_minutes/.test(fs.readFileSync(filePath, 'utf8')), false);

runRpcChecks()
  .then(() => console.log('CMD-STAGE-04 qualified minutes, overlap clipping, purity & HistoryTab placement gates passed'))
  .catch((err) => { console.error(err); process.exit(1); });

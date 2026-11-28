import './whatsapp-groups-test-env';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateAndRecordQualifiedTrip,
  type QualifiedTripLedgerState,
} from './whatsapp-group-qualified-minutes';
import {
  assertNoForbiddenFinancialTerms,
  readTsFilesRecursive,
} from './whatsapp-groups-test-helpers';

// -----------------------------------------------------------------------------
// Gate 1: 72-Hour Purge Survival & Post-Purge Reprocessing Lock (Art. 21-22)
// -----------------------------------------------------------------------------
const migrationsDir = path.resolve('supabase/migrations');
const stage1Sql = fs.readFileSync(path.join(migrationsDir, '20261124000000_whatsapp_group_referral_foundation.sql'), 'utf8');
const stage4Sql = fs.readFileSync(path.join(migrationsDir, '20261124010000_whatsapp_group_qualified_minutes.sql'), 'utf8');
const pkgBSql = fs.readFileSync(path.join(migrationsDir, '20261126000000_whatsapp_group_package_b_hardening.sql'), 'utf8');
const unlinkSql = fs.readFileSync(path.join(migrationsDir, '20261126010000_whatsapp_group_unlink_and_multi_link.sql'), 'utf8');

const purgeMigrationFiles = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql') && !f.includes('whatsapp_group'))
  .filter((f) => {
    const content = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    return /purge_expired_72h|trips_72h_ledger|72 hours/i.test(content);
  });

assert.ok(purgeMigrationFiles.length > 0, 'Expected existing 72h purge migrations to be verified');
for (const file of purgeMigrationFiles) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
  assert.equal(
    /whatsapp_group_/i.test(sql),
    false,
    `72h purge migration "${file}" must never reference or delete whatsapp_group_* tables`,
  );
}

for (const [label, sql] of [['Stage 1 SQL', stage1Sql], ['Stage 4 SQL', stage4Sql], ['Package B SQL', pkgBSql], ['Unlink/Multi SQL', unlinkSql]] as const) {
  assert.ok(sql.split('\n').length <= 350, `${label} must stay <= 350 lines`);
  assert.equal(/REFERENCES\s+public\.ride_requests/i.test(sql), false, `${label} must not FK ride_requests`);
  assert.equal(/REFERENCES\s+public\.trips_72h_ledger/i.test(sql), false, `${label} must not FK trips_72h_ledger`);
}
assert.match(pkgBSql, /is_whatsapp_group_leader_eligible/);
assert.match(pkgBSql, /coalesce\(v_trip\.started_at,\s*v_trip\.arrived_at,\s*v_trip\.accepted_at\)/);
assert.match(unlinkSql, /REVOKE ALL ON FUNCTION public\.admin_unlink_whatsapp_group_owner\(uuid\) FROM PUBLIC, anon, authenticated/);
assert.match(unlinkSql, /owner_unlinked_at IS NULL/);

// End-to-end 72h purge simulation: volatile trip tables wiped while counters & dedup persist
const rideRequestsTable = new Map<string, { id: string; status: string; completedAt: string }>();
const trips72hLedger = new Map<string, { requestId: string; purgeAt: string }>();
const ledgerState: QualifiedTripLedgerState = {
  activeGroupIds: new Set(['grp-amman']),
  memberships: new Map([
    ['cap-1', 'grp-amman'],
    ['rider-1', 'grp-amman'],
    ['rider-2', 'grp-amman'],
  ]),
  recordedTripIds: new Set(),
  captainIntervals: new Map(),
  cumulativeSeconds: new Map(),
  monthlySeconds: new Map(),
};

rideRequestsTable.set('trip-nov-1', { id: 'trip-nov-1', status: 'COMPLETED', completedAt: '2026-11-20T09:15:00Z' });
trips72hLedger.set('trip-nov-1', { requestId: 'trip-nov-1', purgeAt: '2026-11-23T09:15:00Z' });
const r1 = evaluateAndRecordQualifiedTrip(
  {
    tripId: 'trip-nov-1', status: 'COMPLETED', captainId: 'cap-1', riderId: 'rider-1',
    startedAt: '2026-11-20T09:00:00Z', completedAt: '2026-11-20T09:15:00Z',
  },
  ledgerState,
);
assert.equal(r1.credited, true);
assert.equal(r1.qualifiedSeconds, 900);

rideRequestsTable.set('trip-dec-1', { id: 'trip-dec-1', status: 'COMPLETED', completedAt: '2026-12-02T10:30:00Z' });
trips72hLedger.set('trip-dec-1', { requestId: 'trip-dec-1', purgeAt: '2026-12-05T10:30:00Z' });
const r2 = evaluateAndRecordQualifiedTrip(
  {
    tripId: 'trip-dec-1', status: 'COMPLETED', captainId: 'cap-1', riderId: 'rider-2',
    startedAt: '2026-12-02T10:00:00Z', completedAt: '2026-12-02T10:30:00Z',
  },
  ledgerState,
);
assert.equal(r2.credited, true);
assert.equal(r2.qualifiedSeconds, 1800);

// Execute 72h purge cycle: all expired volatile trip rows removed
rideRequestsTable.clear();
trips72hLedger.clear();
assert.equal(rideRequestsTable.size, 0);
assert.equal(trips72hLedger.size, 0);

// Counters & dedup MUST survive intact with zero reset
assert.equal(ledgerState.cumulativeSeconds.get('grp-amman'), 2700);
assert.equal(ledgerState.monthlySeconds.get('grp-amman:2026-11'), 900);
assert.equal(ledgerState.monthlySeconds.get('grp-amman:2026-12'), 1800);
assert.equal(ledgerState.recordedTripIds.has('trip-nov-1'), true);

// Re-processing a purged trip must NOT double-credit
const reprocessed = evaluateAndRecordQualifiedTrip(
  {
    tripId: 'trip-nov-1', status: 'COMPLETED', captainId: 'cap-1', riderId: 'rider-1',
    startedAt: '2026-11-20T09:00:00Z', completedAt: '2026-11-20T09:15:00Z',
  },
  ledgerState,
);
assert.equal(reprocessed.credited, false);
assert.equal(reprocessed.reason, 'ALREADY_RECORDED');
assert.equal(ledgerState.cumulativeSeconds.get('grp-amman'), 2700);

// New post-purge trip increments cleanly without losing prior cumulative total
const r3 = evaluateAndRecordQualifiedTrip(
  {
    tripId: 'trip-dec-2', status: 'COMPLETED', captainId: 'cap-1', riderId: 'rider-1',
    startedAt: '2026-12-06T12:00:00Z', completedAt: '2026-12-06T12:10:00Z',
  },
  ledgerState,
);
assert.equal(r3.credited, true);
assert.equal(ledgerState.cumulativeSeconds.get('grp-amman'), 3300);
assert.equal(ledgerState.monthlySeconds.get('grp-amman:2026-12'), 2400);

// -----------------------------------------------------------------------------
// Gate 2: Full Cross-System Non-Interference & UI Scope Audit (Art. 4, 23, 25)
// -----------------------------------------------------------------------------
const forbiddenCoreMutations: ReadonlyArray<RegExp> = [
  /captain_rider_referrals/i,
  /rider_favorite_captains/i,
  /captain_favorite_riders/i,
  /wallet_accounts/i,
  /wallet_transactions/i,
  /consume_captain_radar_minutes/i,
  /charge_wallet_for_trip_time/i,
  /\bdelegates\b/i,
  /captain_ads/i,
  /UPDATE\s+public\.profiles/i,
];

const sqlStripped = `${stage1Sql}\n${stage4Sql}\n${pkgBSql}\n${unlinkSql}`.replace(/--.*$/gm, '');
for (const pattern of forbiddenCoreMutations) {
  assert.equal(pattern.test(sqlStripped), false, `WhatsApp group SQL must not touch core system: ${pattern}`);
}

const whatsappFeatureFiles = readTsFilesRecursive(path.resolve('src/features/whatsapp-groups'));
const adminFeatureFiles = [
  path.resolve('src/app/api/admin/whatsapp-groups/route.ts'),
  path.resolve('src/features/admin/lib/whatsapp-groups-admin-api.ts'),
  path.resolve('src/features/admin/hooks/use-admin-whatsapp-groups.ts'),
  path.resolve('src/features/admin/hooks/use-admin-whatsapp-group-create.ts'),
  path.resolve('src/features/admin/components/admin/panels/whatsapp-groups-panel.tsx'),
  path.resolve('src/features/admin/components/admin/panels/whatsapp-group-card.tsx'),
  path.resolve('src/features/admin/components/admin/panels/whatsapp-group-create-modal.tsx'),
];

const allNonTestCodeFiles = [...whatsappFeatureFiles, ...adminFeatureFiles].filter(
  (f) => !f.endsWith('.test.ts') && !f.endsWith('whatsapp-groups-test-helpers.ts'),
);

for (const filePath of allNonTestCodeFiles) {
  const src = fs.readFileSync(filePath, 'utf8');
  for (const pattern of forbiddenCoreMutations) {
    assert.equal(pattern.test(src), false, `File "${path.basename(filePath)}" must not touch core system: ${pattern}`);
  }
}

// Verify Package B consolidated HistoryGroupMinutesRow directly above HistoryFavoriteRiders & clean Profiles
const minutesRowSrc = fs.readFileSync(path.resolve('src/features/whatsapp-groups/components/history-group-minutes-row.tsx'), 'utf8');
assert.match(minutesRowSrc, /periodMonth/);
assert.match(minutesRowSrc, /confirmLeave/);

const historyCapSrc = fs.readFileSync(path.resolve('src/features/account/components/history-tab/history-captain-view.tsx'), 'utf8');
const rowIdx = historyCapSrc.lastIndexOf('<HistoryGroupMinutesRow');
const favIdx = historyCapSrc.indexOf('<HistoryFavoriteRiders');
assert.ok(rowIdx > 0 && favIdx > rowIdx, 'HistoryGroupMinutesRow must render directly above HistoryFavoriteRiders');

const profileFiles = [
  path.resolve('src/features/captain/components/driver-profile-tab.tsx'),
  path.resolve('src/features/account/components/profile-tab.tsx'),
  ...readTsFilesRecursive(path.resolve('src/features/account/components/profile-tab')),
  ...readTsFilesRecursive(path.resolve('src/features/captain/components/profile')),
];
for (const filePath of profileFiles) {
  const src = fs.readFileSync(filePath, 'utf8');
  assert.equal(
    /whatsapp-groups|whatsappGroup|WhatsAppGroup|HistoryGroupMinutesRow|join_whatsapp_group|leave_whatsapp_group/i.test(src),
    false,
    `Profile file "${filePath}" must contain zero WhatsApp group UI or logic`,
  );
}

// Confirm functions/package.json (Firebase) was never touched
const functionsPkgPath = path.resolve('functions/package.json');
if (fs.existsSync(functionsPkgPath)) assert.equal(/whatsapp-groups|stage[1-5]/i.test(fs.readFileSync(functionsPkgPath, 'utf8')), false, 'functions/package.json must stay untouched');

// -----------------------------------------------------------------------------
// Gate 3: Global Financial Purity & Protocol 16 Line-Ceiling Sweep (Stages 1-5)
// -----------------------------------------------------------------------------
assertNoForbiddenFinancialTerms(stage1Sql.replace(/--.*$/gm, ''), 'Stage 1 SQL');
assertNoForbiddenFinancialTerms(stage4Sql, 'Stage 4 SQL');
assertNoForbiddenFinancialTerms(pkgBSql.replace(/--.*$/gm, ''), 'Package B SQL');
assertNoForbiddenFinancialTerms(unlinkSql.replace(/--.*$/gm, ''), 'Unlink/Multi SQL');

const allAuditedTsFiles = [...whatsappFeatureFiles, ...adminFeatureFiles].filter(
  (f) => !f.endsWith('whatsapp-groups-test-helpers.ts'),
);
for (const filePath of allAuditedTsFiles) {
  const src = fs.readFileSync(filePath, 'utf8');
  const rel = path.relative(process.cwd(), filePath);
  if (!filePath.endsWith('.test.ts')) {
    assertNoForbiddenFinancialTerms(src, rel);
  }
  const lineCount = src.split('\n').length;
  assert.ok(lineCount <= 250, `Protocol 16 ceiling violated in "${rel}" (${lineCount} > 250 lines)`);
}

const arJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/ar.json'), 'utf8'));
const enJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/en.json'), 'utf8'));
for (const ns of ['adminWhatsappGroups', 'whatsappGroupFlow', 'whatsappGroupHistory'] as const) {
  assert.ok(arJson[ns], `Missing ar.json namespace: ${ns}`);
  assert.ok(enJson[ns], `Missing en.json namespace: ${ns}`);
  assertNoForbiddenFinancialTerms(JSON.stringify(arJson[ns]), `ar.json ${ns}`);
  assertNoForbiddenFinancialTerms(JSON.stringify(enJson[ns]), `en.json ${ns}`);
}

// Gate 4: Phase 2 PWA, Offline Fallback, Manifest & App Router Error Boundary Guards
const swSrc = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
assert.equal(/workbox-|R4hB0Fo-cLp85RJIru-4U/.test(swSrc), false, 'public/sw.js must not reference retired Workbox or dead build hashes');
assert.match(swSrc, /\/offline\.html/);
assert.match(swSrc, /\/api\//);
const offlineHtml = fs.readFileSync(path.resolve('public/offline.html'), 'utf8');
assert.match(offlineHtml, /radar_pending_whatsapp_group_code/);
const manifestJson = JSON.parse(fs.readFileSync(path.resolve('public/manifest.json'), 'utf8'));
assert.equal(manifestJson.id, '/');
assert.equal(manifestJson.scope, '/');
assert.equal(
  (manifestJson.icons || []).some((icon: { purpose?: string }) => icon.purpose === 'any maskable'),
  false,
  'manifest.json icons must separate any and maskable purposes',
);
assert.equal(fs.existsSync(path.resolve('src/app/error.tsx')), true);
assert.equal(fs.existsSync(path.resolve('src/app/global-error.tsx')), true);

console.log('CMD-STAGE-05 72h purge survival, full cross-system regression, purity & Protocol 16 gates passed');

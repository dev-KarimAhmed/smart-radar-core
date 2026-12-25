import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DEXIE_SERVICE_PATH = path.join(
  ROOT,
  'src/features/account/components/history-tab/hooks/history-trips-dexie-service.ts',
);
const SERVER_PURGE_PATH = path.join(ROOT, 'src/server/cron/purge-72h-ledger.ts');
const MIGRATION_V28_PATH = path.join(
  ROOT,
  'supabase/migrations/20261217160000_restructuring_ad_credibility_3way_bridge.sql',
);
const MIGRATION_V210_PATH = path.join(
  ROOT,
  'supabase/migrations/20261218040000_restructuring_vehicle_isolation_and_activity_counters.sql',
);

test('1. Client 72h Dexie purge deletes expired trips by unique index (requestId/tripId) and keeps <= 250 lines', () => {
  const src = fs.readFileSync(DEXIE_SERVICE_PATH, 'utf8');
  const lines = src.split('\n').length;
  assert.ok(lines <= 250, `Expected <= 250 lines, got ${lines}`);

  assert.match(src, /dexieDb\.captainLedger\.where\('requestId'\)\.equals\(e\.requestId\)\.delete\(\)/);
  assert.match(src, /dexieDb\.riderTripLedger\.where\('tripId'\)\.equals\(e\.tripId\)\.delete\(\)/);
  assert.doesNotMatch(src, /dexieDb\.captainLedger\.delete\(e\.requestId\)/);
  assert.doesNotMatch(src, /dexieDb\.riderTripLedger\.delete\(e\.tripId\)/);
  assert.doesNotMatch(src, /favoriteCaptainIds|radar_preferred_captain_/);
});

test('2. Server 72h purge never deletes ratings, favorites, or cumulative captain tables', () => {
  const purgeSrc = fs.readFileSync(SERVER_PURGE_PATH, 'utf8');
  assert.doesNotMatch(purgeSrc, /\.from\(['"]reviews['"]\)/);
  assert.doesNotMatch(purgeSrc, /\.from\(['"]ad_credibility_ratings['"]\)/);
  assert.doesNotMatch(purgeSrc, /\.from\(['"]rider_favorite_captains['"]\)/);
  assert.doesNotMatch(purgeSrc, /\.from\(['"]captain_activity_period_counters['"]\)/);
  assert.doesNotMatch(purgeSrc, /\.from\(['"]captain_temporal_part_snapshots['"]\)/);

  const m28 = fs.readFileSync(MIGRATION_V28_PATH, 'utf8');
  assert.match(m28, /REVOKE ALL ON FUNCTION public\.purge_expired_72h_trips\(\) FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(m28, /REFERENCES\s+public\.ride_requests/i);

  const m210 = fs.readFileSync(MIGRATION_V210_PATH, 'utf8');
  assert.match(m210, /CREATE TABLE IF NOT EXISTS public\.captain_activity_period_counters/i);
  assert.doesNotMatch(m210, /REFERENCES\s+public\.ride_requests/i);
});

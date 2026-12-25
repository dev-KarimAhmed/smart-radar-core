import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from './coride-sovereign-doctrine';

const ROOT = process.cwd();
const CHECKLIST_PATH = path.join(ROOT, 'docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md');
const VERIFY_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_migration.sql');
const VERIFY_B10_B11_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b10_b11.sql');
const VERIFY_B12_B13_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b12_b13.sql');
const VERIFY_B14_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b14.sql');
const VERIFY_B15_SPATIAL_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b15_spatial.sql');
const VERIFY_B16_MANUAL_JOIN_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b16_manual_join.sql');
const VERIFY_B17_PRICING_BOARDING_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b17_pricing_boarding.sql');
const VERIFY_B18_STATE_SCHEDULE_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b18_state_schedule.sql');
const VERIFY_B19_B20_FORENSIC_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b19_b20_forensic.sql');
const VERIFY_B21_ARTERIAL_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b21_arterial.sql');
const VERIFY_B22_OVERLAP_SQL_PATH = path.join(ROOT, 'docs/coride-sync/verify_coride_sync_b22_overlap_independence.sql');
const ENV_EXAMPLE_PATH = path.join(ROOT, '.env.example');

const EXPECTED_MIGRATIONS = [
  'supabase/migrations/20261203050000_coride_sync_init.sql',
  'supabase/migrations/20261203060000_coride_sync_hardening_b15.sql',
  'supabase/migrations/20261203070000_coride_sync_hardening_b3.sql',
  'supabase/migrations/20261203080000_coride_sync_hardening_b4.sql',
  'supabase/migrations/20261203090000_coride_sync_hardening_b5.sql',
  'supabase/migrations/20261203100000_coride_sync_hardening_b6.sql',
  'supabase/migrations/20261203110000_coride_sync_hardening_b7.sql',
  'supabase/migrations/20261206120000_coride_sync_hardening_b8.sql',
  'supabase/migrations/20261206130000_coride_sync_hardening_b9.sql',
  'supabase/migrations/20261206140000_coride_sync_hardening_b10.sql',
  'supabase/migrations/20261206150000_coride_sync_hardening_b11.sql',
  'supabase/migrations/20261207100000_coride_sync_hardening_b12.sql',
  'supabase/migrations/20261207110000_coride_sync_hardening_b13.sql',
  'supabase/migrations/20261208100000_coride_sync_hardening_b14.sql',
  'supabase/migrations/20261208110000_coride_sync_hardening_b15_spatial.sql',
  'supabase/migrations/20261208120000_coride_sync_hardening_b16_manual_join.sql',
  'supabase/migrations/20261208130000_coride_sync_hardening_b17_pricing_boarding.sql',
  'supabase/migrations/20261208140000_coride_sync_hardening_b18_state_schedule.sql',
  'supabase/migrations/20261209100000_coride_sync_hardening_b19_sql_integrity.sql',
  'supabase/migrations/20261209110000_coride_sync_hardening_b20_spatial_purge_owner.sql',
  'supabase/migrations/20261212100000_coride_sync_hardening_b21_arterial_fixes.sql',
  'supabase/migrations/20261212110000_coride_sync_hardening_b22_overlap_independence.sql',
] as const;

const EXPECTED_API_ROUTES = [
  'src/app/api/coride-sync/health/route.ts',
  'src/app/api/coride-sync/reservations/route.ts',
  'src/app/api/coride-sync/reservations/release/route.ts',
  'src/app/api/coride-sync/match/candidates/route.ts',
  'src/app/api/coride-sync/manual-join/route.ts',
  'src/app/api/coride-sync/scheduled-pool/route.ts',
  'src/app/api/coride-sync/statement/route.ts',
  'src/app/api/coride-sync/osrm/verify/route.ts',
  'src/app/api/coride-sync/captain-state/route.ts',
  'src/app/api/coride-sync/trips/route.ts',
  'src/app/api/coride-sync/boarding/route.ts',
] as const;

const BROWSER_SAFE_FILES = [
  'src/features/coride-sync/contract.ts',
  'src/features/coride-sync/services/coride-api-client.ts',
  'src/features/coride-sync/services/coride-statement-engine.ts',
  'src/features/coride-sync/services/coride-overlap-route-engine.ts',
  'src/features/coride-sync/services/coride-boarding-helpers.ts',
  'src/features/coride-sync/components/TripModeSelectorModal.tsx',
  'src/features/coride-sync/components/BoardingSequenceController.tsx',
  'src/features/coride-sync/components/CaptainPricingFreezeCard.tsx',
  'src/features/coride-sync/components/CaptainVehicleStateAndTimerCard.tsx',
  'src/features/coride-sync/components/ManualShortTripJoinButton.tsx',
  'src/features/coride-sync/components/ScheduledSyncWindowCard.tsx',
  'src/features/coride-sync/components/SharedRideDiscountAccordion.tsx',
  'src/features/coride-sync/components/CorideSovereignStatementCard.tsx',
  'src/features/coride-sync/components/ActiveSessionOpportunitiesCard.tsx',
] as const;

function parseManifestFiles(): string[] {
  const checklist = fs.readFileSync(CHECKLIST_PATH, 'utf8');
  const matches = [...checklist.matchAll(/^(\d+)\.\s+`([^`]+)`/gm)];
  assert.equal(matches.length, 130, `Expected 130 manifest files, found ${matches.length}`);
  matches.forEach((m, idx) => {
    assert.equal(Number(m[1]), idx + 1, `Manifest numbering mismatch at index ${idx + 1}`);
  });
  return matches.map((m) => m[2]);
}

function countLines(filePath: string): number {
  const content = fs.readFileSync(filePath, 'utf8');
  return content.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

test('Phase3 Audit 1: All 130 isolated Co-Ride Sync files exist on disk and comply with <= 350 line cap', () => {
  const manifestFiles = parseManifestFiles();
  for (const rel of manifestFiles) {
    const abs = path.join(ROOT, rel);
    assert.equal(fs.existsSync(abs), true, `Missing manifest file on disk: ${rel}`);
    const lineCount = countLines(abs);
    assert.ok(lineCount <= 350, `Protocol 14 line cap exceeded (${lineCount} > 350): ${rel}`);
  }
});

test('Phase3 Audit 2: Dual Fail-Closed flags in .env.example and all 11 App Router routes enforce 403 gate', () => {
  const envExample = fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8');
  assert.match(envExample, /^CORIDE_SYNC_ENABLED="false"$/m);
  assert.match(envExample, /^NEXT_PUBLIC_CORIDE_SYNC_ENABLED="false"$/m);

  for (const rel of EXPECTED_API_ROUTES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /isCorideSyncEnabledFromEnv\(process\.env\)/, `Missing Fail-Closed flag gate in ${rel}`);
    assert.match(src, /status:\s*403/, `Missing HTTP 403 disabled response in ${rel}`);
    assert.match(src, /CORIDE_SYNC_DISABLED/, `Missing CORIDE_SYNC_DISABLED reason in ${rel}`);
  }
});

test('Phase3 Audit 3: Constitutional purge & 0% neutrality hold across production code, docs, and b8/b9 SQL', () => {
  const manifestFiles = parseManifestFiles();
  const prodFiles = manifestFiles.filter(
    (rel) => (rel.startsWith('src/features/coride-sync/') || rel.startsWith('src/app/api/coride-sync/')) && !rel.endsWith('.test.ts'),
  );
  const forbiddenInProd = [
    /buildIllustrativeSharedDiscountMatrix/,
    /illustrativeGuidanceOnly/,
    /noShowOrCancelRuleNote/,
    /isolatedFrom72hPurge/,
    /CORIDE_SCHEDULED_MAX_HOURS\s*=\s*160/,
    /6[–-]160/,
  ];

  for (const rel of prodFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const pattern of forbiddenInProd) {
      assert.doesNotMatch(src, pattern, `Forbidden constitutional artifact ${pattern} found in ${rel}`);
    }
  }

  for (const rel of manifestFiles.filter((f) => f.startsWith('docs/coride-sync/'))) {
    const doc = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(doc, /6[–-]160/, `Legacy 6-160h window found in ${rel}`);
    assert.doesNotMatch(doc, /buildIllustrativeSharedDiscountMatrix/, `Legacy illustrative matrix reference found in ${rel}`);
    assert.doesNotMatch(doc, /\[10,\s*20,\s*30,\s*40\]%/, `Legacy non-zero illustrative percentages found in ${rel}`);
  }

  const b8 = fs.readFileSync(path.join(ROOT, EXPECTED_MIGRATIONS[7]), 'utf8');
  const b9 = fs.readFileSync(path.join(ROOT, EXPECTED_MIGRATIONS[8]), 'utf8');
  assert.match(b8, /coride_pool_lead_window_6_72h/);
  assert.match(b8, /OUTSIDE_SCHEDULED_WINDOW_6_72H/);
  assert.match(b8, /subject_to_72h_purge/);
  assert.doesNotMatch(b8, /160 hours/i);
  assert.match(b9, /coride_jsonb_has_forbidden_pricing_key/);
  assert.match(b9, /MISSING_PASSENGER_ID/);
  assert.match(b9, /IDEMPOTENCY_KEY_CONFLICT/);
});

test('Phase3 Audit 4: All 22 flat SQL migrations exist in order & Staging verify harnesses stay outside migrations with ROLLBACK', () => {
  for (const rel of EXPECTED_MIGRATIONS) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Missing migration: ${rel}`);
  }
  const verifySql = fs.readFileSync(VERIFY_SQL_PATH, 'utf8');
  assert.match(verifySql, /^\s*begin;/im);
  assert.match(verifySql, /^\s*rollback;\s*$/im);
  assert.match(verifySql, /b9 migrations in order/);

  const verifyB10B11 = fs.readFileSync(VERIFY_B10_B11_SQL_PATH, 'utf8');
  assert.match(verifyB10B11, /^\s*begin;/im);
  assert.match(verifyB10B11, /^\s*rollback;\s*$/im);
  assert.match(verifyB10B11, /coride_purge_expired_72h_records/);

  const verifyB12B13 = fs.readFileSync(VERIFY_B12_B13_SQL_PATH, 'utf8');
  assert.match(verifyB12B13, /^\s*begin;/im);
  assert.match(verifyB12B13, /^\s*rollback;\s*$/im);
  assert.match(verifyB12B13, /idx_coride_res_single_active_passenger/);

  const verifyB14 = fs.readFileSync(VERIFY_B14_SQL_PATH, 'utf8');
  assert.match(verifyB14, /^\s*begin;/im);
  assert.match(verifyB14, /^\s*rollback;\s*$/im);
  assert.match(verifyB14, /coride_get_participant_statement_atomic/);

  const verifyB15Spatial = fs.readFileSync(VERIFY_B15_SPATIAL_SQL_PATH, 'utf8');
  assert.match(verifyB15Spatial, /^\s*begin;/im);
  assert.match(verifyB15Spatial, /^\s*rollback;\s*$/im);
  assert.match(verifyB15Spatial, /coride_match_candidates_h3_atomic/);

  const verifyB16ManualJoin = fs.readFileSync(VERIFY_B16_MANUAL_JOIN_SQL_PATH, 'utf8');
  assert.match(verifyB16ManualJoin, /^\s*begin;/im);
  assert.match(verifyB16ManualJoin, /^\s*rollback;\s*$/im);
  assert.match(verifyB16ManualJoin, /coride_manual_join_with_location_atomic/);

  const verifyB17Pricing = fs.readFileSync(VERIFY_B17_PRICING_BOARDING_SQL_PATH, 'utf8');
  assert.match(verifyB17Pricing, /^\s*begin;/im);
  assert.match(verifyB17Pricing, /^\s*rollback;\s*$/im);
  assert.match(verifyB17Pricing, /coride_board_passenger_atomic/);
  assert.match(verifyB17Pricing, /coride_dropoff_passenger_atomic/);

  const verifyB18StateSchedule = fs.readFileSync(VERIFY_B18_STATE_SCHEDULE_SQL_PATH, 'utf8');
  assert.match(verifyB18StateSchedule, /^\s*begin;/im);
  assert.match(verifyB18StateSchedule, /^\s*rollback;\s*$/im);
  assert.match(verifyB18StateSchedule, /coride_advance_scheduled_reminder_window_atomic/);
  assert.match(verifyB18StateSchedule, /coride_record_trip_end_timer_audit_atomic/);

  const verifyB19B20 = fs.readFileSync(VERIFY_B19_B20_FORENSIC_SQL_PATH, 'utf8');
  assert.match(verifyB19B20, /^\s*begin;/im);
  assert.match(verifyB19B20, /^\s*rollback;\s*$/im);
  assert.match(verifyB19B20, /CORRIDOR_ENDPOINT_MISMATCH/);
  assert.match(verifyB19B20, /available_passenger_seats/);
  assert.match(verifyB19B20, /UNAUTHORIZED_CAPTAIN/);

  const verifyB21Arterial = fs.readFileSync(VERIFY_B21_ARTERIAL_SQL_PATH, 'utf8');
  assert.match(verifyB21Arterial, /^\s*begin;/im);
  assert.match(verifyB21Arterial, /^\s*rollback;\s*$/im);
  assert.match(verifyB21Arterial, /USE_DROPOFF_FOR_COMPLETION/);
  assert.match(verifyB21Arterial, /shared_discount_matrix/);
  assert.match(verifyB21Arterial, /coride_lock_scheduled_captain_atomic/);

  const verifyB22Overlap = fs.readFileSync(VERIFY_B22_OVERLAP_SQL_PATH, 'utf8');
  assert.match(verifyB22Overlap, /^\s*begin;/im);
  assert.match(verifyB22Overlap, /^\s*rollback;\s*$/im);
  assert.match(verifyB22Overlap, /coride_compute_overlap_segments_fare_minor/);
  assert.match(verifyB22Overlap, /proposedPrice/);

  const migDir = path.join(ROOT, 'supabase/migrations');
  const corideMigs = fs.readdirSync(migDir).filter((f) => f.includes('coride_sync')).sort();
  assert.deepEqual(
    corideMigs,
    EXPECTED_MIGRATIONS.map((m) => path.basename(m)),
  );
});

test('Phase3 Audit 5: Zero LLM, zero node:* in browser-safe surfaces, and 0% sovereign doctrine frozen', () => {
  assert.equal(Object.isFrozen(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE), true);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.platformCommissionPercent, 0);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.imposesPrices, false);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.intervenesInDisputes, false);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.penalizesUsers, false);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.suppressesOrShadowbansUsers, false);
  assert.equal(CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.forcesUserCommitment, false);

  for (const rel of BROWSER_SAFE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]node:/, `Node built-in import leaked into browser-safe file ${rel}`);
    assert.doesNotMatch(src, /\bBuffer\b/, `Node Buffer leaked into browser-safe file ${rel}`);
    assert.doesNotMatch(src, /@google\/genai|openai|anthropic/i, `LLM SDK import leaked into ${rel}`);
  }

  const contractSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/contract.ts'), 'utf8');
  assert.doesNotMatch(contractSrc, /coride-api-handlers/, 'Server route handlers leaked into browser-safe contract.ts');
});

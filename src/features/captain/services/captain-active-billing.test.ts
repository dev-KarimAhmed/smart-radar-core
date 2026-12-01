import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const sqlSrc = fs.readFileSync(
  path.resolve('supabase/migrations/20261129233000_continuous_active_minute_billing.sql'),
  'utf8',
);

// 1. Verify set_captain_status rejects 0-minute wallets and stamps tick anchor
assert.match(sqlSrc, /raise exception 'captain_time_bundle_required'/);
assert.match(sqlSrc, /set last_minute_tick_at = clock_timestamp\(\)/);

// 2. Verify consume_captain_radar_minutes deducts both bonus, paid minutes & cash balance
assert.match(sqlSrc, /v_bonus_used\s*:=/);
assert.match(sqlSrc, /v_paid_used\s*:=/);
assert.match(sqlSrc, /balance\s*=\s*greatest\(0,\s*round\(coalesce\(balance,\s*0\)\s*-\s*v_cash_cost,\s*2\)\)/);

// 3. Verify auto-deactivation when balance hits 0 outside an active trip
assert.match(sqlSrc, /if v_remaining <= 0 and not v_on_active_trip/);

// 4. Verify trip-end trigger no longer double-charges
assert.match(sqlSrc, /set wallet_minutes_charged = 0/);

// 5. Verify frontend ticks for waiting ('active') AND trip ('busy'/'rating')
const hookSrc = fs.readFileSync(
  path.resolve('src/features/captain/hooks/use-captain-radar-minute-consumption.ts'),
  'utf8',
);
assert.match(hookSrc, /driverStatus === 'active' \|\| driverStatus === 'busy' \|\| driverStatus === 'rating'/);

// 6. Verify /api/captain/set-status enforces captain_time_bundle_required on active & honors active Launch Package free month
const routeSrc = fs.readFileSync(
  path.resolve('src/app/api/captain/set-status/route.ts'),
  'utf8',
);
assert.match(routeSrc, /captain_time_bundle_required/);
assert.match(routeSrc, /hasActiveFreeTrial/);
assert.match(routeSrc, /ad_package_active/);

// 7. Verify SQL honors active 30-day Launch Package free month with zero wallet deduction
assert.match(sqlSrc, /add column if not exists ad_package_active/);
assert.match(sqlSrc, /has_free_month/);
assert.match(sqlSrc, /if v_has_free_month then/);
assert.match(sqlSrc, /'free_trial_active',\s*true/);

// 8. Verify /api/captain/contract/activate persists ad_package_active on profiles/auth metadata
const contractActivateSrc = fs.readFileSync(
  path.resolve('src/app/api/captain/contract/activate/route.ts'),
  'utf8',
);
assert.match(contractActivateSrc, /ad_package_active/);
assert.match(contractActivateSrc, /ad_package_expires_at/);

// 9. Verify radar requests queue shows active free-month status when Launch Package is active
const queueSrc = fs.readFileSync(
  path.resolve('src/features/captain/components/radar/radar-requests-queue.tsx'),
  'utf8',
);
assert.match(queueSrc, /الشهر المجاني نشط/);

console.log('captain-active-billing.test.ts passed');

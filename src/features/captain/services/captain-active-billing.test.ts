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

// 6. Verify /api/captain/set-status enforces captain_time_bundle_required on active
const routeSrc = fs.readFileSync(
  path.resolve('src/app/api/captain/set-status/route.ts'),
  'utf8',
);
assert.match(routeSrc, /captain_time_bundle_required/);

console.log('captain-active-billing.test.ts passed');

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });
process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://example.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'dummy';

// Mock localStorage for Node test runner
const mockStorage: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (key: string) => mockStorage[key] || null,
  setItem: (key: string, value: string) => { mockStorage[key] = value; },
  removeItem: (key: string) => { delete mockStorage[key]; },
  clear: () => { Object.keys(mockStorage).forEach(k => delete mockStorage[k]); }
};

const {
  buildCaptainReferralLink,
  storePendingCaptainReferral,
  getPendingCaptainReferral,
  clearPendingCaptainReferral,
  claimCaptainReferral,
} = await import('./captain-referral');
const {
  checkCaptainInactiveRiders,
  simulateReferralInactivity,
} = await import('./referral-activity');

// 1. URL Building
assert.equal(buildCaptainReferralLink('C-1002'), '/register/rider?ref=C-1002');
assert.equal(buildCaptainReferralLink('K-777'), '/register/rider?ref=K-777');
assert.equal(buildCaptainReferralLink('550e8400-e29b-41d4-a716-446655440000'), '/register/rider?ref=550e8400-e29b-41d4-a716-446655440000');

// 2. Storage cycle
clearPendingCaptainReferral();
assert.equal(getPendingCaptainReferral(), null);

storePendingCaptainReferral('C-1002');
assert.equal(getPendingCaptainReferral(), 'C-1002');

storePendingCaptainReferral('  C-9999  ');
assert.equal(getPendingCaptainReferral(), 'C-9999');

clearPendingCaptainReferral();
assert.equal(getPendingCaptainReferral(), null);

// 3. Validation
const emptyClaim = await claimCaptainReferral('   ');
assert.equal(emptyClaim.success, false);
assert.equal(emptyClaim.error, 'missing_referral_ref');

// 4. Verify referral supports both riders and captains across contract & migration
const contractSrc = fs.readFileSync(path.resolve('src/features/referral/contract.ts'), 'utf8');
assert.match(contractSrc, /targetRole !== 'rider' && targetRole !== 'driver'/);
const sqlRefSrc = fs.readFileSync(path.resolve('supabase/migrations/20261130020000_referral_allow_captains.sql'), 'utf8');
assert.match(sqlRefSrc, /v_caller_role = 'RIDER'/);
assert.match(sqlRefSrc, /'referred_role'/);
assert.match(sqlRefSrc, /'is_active'/);
assert.match(sqlRefSrc, /'days_inactive'/);
assert.match(sqlRefSrc, /REVOKE ALL ON FUNCTION public\.simulate_referral_inactivity\(uuid, integer\) FROM PUBLIC, anon, authenticated/);
assert.match(sqlRefSrc, /REVOKE INSERT, UPDATE, DELETE ON public\.captain_rider_referrals FROM anon, authenticated/);
assert.match(sqlRefSrc, /WHERE rider_id = NEW\.accepted_captain_id/);

// 5. Verify client inactivity & simulation RPCs are blocked from browser
const clientInactCheck = await checkCaptainInactiveRiders();
assert.equal(clientInactCheck.success, false);
assert.equal(clientInactCheck.error, 'server_admin_only');
const clientSimCheck = await simulateReferralInactivity('00000000-0000-0000-0000-000000000001', 11);
assert.equal(clientSimCheck.success, false);
assert.equal(clientSimCheck.error, 'server_admin_only');

// 6. Verify authoritative favorite reconciliation & pruning
const favSrc = fs.readFileSync(path.resolve('src/features/account/services/favorite-captains.ts'), 'utf8');
assert.match(favSrc, /pruneStaleFavoriteCache\(remoteIds\)/);
assert.match(favSrc, /removePreferredCaptainKey\(captainId\)/);

console.log('captain referral unit checks passed');

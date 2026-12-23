import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const readRel = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('1. /api/rating/ad-credibility enforces dual-write bridge, SSOT eligibility, and anti-abuse guards', () => {
  const src = readRel('src/app/api/rating/ad-credibility/route.ts');
  const typesSrc = readRel('src/components/dashboard/shared/rating/rating-types.ts');
  assert.match(typesSrc, /ELIGIBLE_RATING_TRIP_STATUSES[\s\S]*STARTED[\s\S]*TRIP_ACTIVE[\s\S]*IN_PROGRESS[\s\S]*COMPLETED/);
  assert.match(src, /ELIGIBLE_RATING_TRIP_STATUSES/);
  assert.match(src, /self_rating_forbidden/);
  assert.match(src, /empty_rating_submission/);
  assert.match(src, /silent_3way_dual_write/);
  assert.match(src, /writeLegacyMirrorIfAbsent/);
  assert.match(src, /syncFavoriteAtomically/);
  assert.ok(src.split('\n').length <= 250, 'ad-credibility route must stay <= 250 lines');
});

test('2. Captain-to-rider feedback enforces SRP hook split, <= 250 lines, useCallback, and zero direct reviews insert', () => {
  const apiSrc = readRel('src/app/api/rating/rider-feedback/route.ts');
  const modalSrc = readRel('src/features/captain/components/driver-rating-modal.tsx');
  const hookSrc = readRel('src/features/captain/components/rating/use-driver-rating-modal.ts');
  const riderModalSrc = readRel('src/components/dashboard/shared/rating-modal.tsx');
  assert.match(apiSrc, /getVerifiedUser/);
  assert.match(apiSrc, /consumeRateLimit/);
  assert.match(apiSrc, /ELIGIBLE_RATING_TRIP_STATUSES/);
  assert.match(apiSrc, /forbidden_trip_ownership/);
  assert.match(apiSrc, /duplicate_rating_submission/);
  assert.ok(apiSrc.split('\n').length <= 250, 'rider-feedback route must stay <= 250 lines');
  assert.match(modalSrc, /useDriverRatingModal/);
  assert.equal(/supabase\.from\(['"]reviews['"]\)\.insert/.test(modalSrc), false);
  assert.ok(modalSrc.split('\n').length <= 250, 'driver-rating-modal must stay <= 250 lines after Protocol 16 SRP');
  assert.match(hookSrc, /fetch\('\/api\/rating\/rider-feedback'/);
  assert.match(hookSrc, /useCallback/);
  assert.equal(/supabase\.from\(['"]reviews['"]\)\.insert/.test(hookSrc), false);
  assert.ok(hookSrc.split('\n').length <= 250, 'use-driver-rating-modal must stay <= 250 lines');
  assert.match(riderModalSrc, /onToggleFavorite=\{handleToggleFavorite\}/);
});

test('3. SQL migration 20261218030000 is non-destructive, closes direct reviews INSERT, and links block/favorite/trip rules', () => {
  const sql = readRel('supabase/migrations/20261218030000_restructuring_cross_link_security_and_zip_bridge.sql');
  assert.match(sql, /\bBEGIN;/);
  assert.match(sql, /\bCOMMIT;/);
  assert.match(sql, /INSTANT ROLLBACK/);
  assert.match(sql, /REVOKE INSERT ON public\.reviews FROM anon, authenticated;/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'MANUAL'/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS is_trip_verified boolean NOT NULL DEFAULT false/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.favorite_captain_events/);
  assert.match(sql, /trg_cleanup_ref_fav_on_block/);
  assert.match(sql, /trg_verify_fav_ref_on_trip_exec/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql), false);
  assert.equal(/^\s*ALTER\s+TABLE[\s\S]*DROP\s+COLUMN/im.test(sql), false);
  assert.ok(sql.split('\n').length <= 250, 'SQL bridge migration must stay <= 250 lines');
});

test('4. PWA cache version, referral serialization, and bilingual rating error keys are synced for soft-click .zip update', () => {
  const sw = readRel('public/sw.js');
  const listener = readRel('src/features/referral/hooks/use-referral-listener.ts');
  const ar = JSON.parse(readRel('src/messages/ar.json'));
  const en = JSON.parse(readRel('src/messages/en.json'));

  assert.match(sw, /CACHE_VERSION\s*=\s*'bynkcom-pwa-v4'/);
  assert.match(listener, /runReferralClaimSequence/);

  const requiredKeys = [
    'ratingModal_errorDuplicate',
    'ratingModal_errorTripNotEligible',
    'ratingModal_errorEmptySubmission',
    'ratingModal_errorSelfRating',
  ];
  for (const key of requiredKeys) {
    assert.equal(typeof ar.auto?.[key], 'string', `Missing ar.auto.${key}`);
    assert.equal(typeof en.auto?.[key], 'string', `Missing en.auto.${key}`);
    assert.ok(ar.auto[key].trim().length > 0);
    assert.ok(en.auto[key].trim().length > 0);
  }
});

test('5. Pillars (4) & (5): vehicle firewall, binary thumbs UI, cooperation criterion, SQL 20261218040000, and deploy notice', () => {
  const riderApi = readRel('src/app/api/rating/rider-feedback/route.ts');
  const adApi = readRel('src/app/api/rating/ad-credibility/route.ts');
  const sectionUi = readRel('src/components/dashboard/shared/rating/rating-captain-section.tsx');
  const sql2 = readRel('supabase/migrations/20261218040000_restructuring_vehicle_isolation_and_activity_counters.sql');
  const ar = JSON.parse(readRel('src/messages/ar.json'));
  const en = JSON.parse(readRel('src/messages/en.json'));

  assert.match(riderApi, /'cooperation'/);
  assert.match(adApi, /const adCredibilityVerdict:[^=]+=\s*serviceVerdict;/);
  assert.match(sectionUi, /ThumbsUp/);
  assert.match(sectionUi, /ThumbsDown/);
  assert.equal(/StarRating/.test(sectionUi), false);

  assert.match(sql2, /\bBEGIN;/);
  assert.match(sql2, /\bCOMMIT;/);
  assert.match(sql2, /INSTANT ROLLBACK/);
  assert.match(sql2, /v_composite\s*:=\s*v_behaviour;/);
  assert.match(sql2, /captain_activity_period_counters/);
  assert.match(sql2, /vehicle_captain_assignments/);
  assert.match(sql2, /is_verified_negative/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql2), false);
  assert.equal(/^\s*ALTER\s+TABLE[\s\S]*DROP\s+COLUMN/im.test(sql2), false);
  assert.ok(sql2.split('\n').length <= 250, 'SQL 20261218040000 must stay <= 250 lines');

  assert.equal(typeof ar.auto?.ratingModal_thumbPositive, 'string');
  assert.equal(typeof ar.auto?.ratingModal_thumbNegative, 'string');
  assert.equal(typeof en.auto?.ratingModal_thumbPositive, 'string');
  assert.equal(typeof en.auto?.ratingModal_thumbNegative, 'string');
});

test('6. Pillar (9) temporal reports: V2.11 FLAG OFF, SQL 20261218050000, IDOR-safe API, real weekly-digest, SRP card & i18n parity', () => {
  const engine = readRel('src/core/logic/driver-tier/rank-v2-temporal-reports.ts');
  const api = readRel('src/app/api/captain/reports/temporal/route.ts');
  const cron = readRel('src/app/api/cron/weekly-digest/route.ts');
  const hook = readRel('src/features/captain/hooks/use-captain-temporal-report.ts');
  const card = readRel('src/features/captain/components/captain-temporal-report-card.tsx');
  const sql3 = readRel('supabase/migrations/20261218050000_restructuring_temporal_report_snapshots.sql');
  const ar = JSON.parse(readRel('src/messages/ar.json'));
  const en = JSON.parse(readRel('src/messages/en.json'));

  for (const [name, src] of [
    ['rank-v2-temporal-reports.ts', engine],
    ['temporal/route.ts', api],
    ['weekly-digest/route.ts', cron],
    ['use-captain-temporal-report.ts', hook],
    ['captain-temporal-report-card.tsx', card],
    ['sql-20261218050000', sql3],
  ] as const) {
    assert.ok(src.split('\n').length <= 250, `${name} must stay <= 250 lines`);
  }

  assert.match(api, /getVerifiedUser/);
  assert.match(api, /consumeRateLimit/);
  assert.match(api, /NEXT_PUBLIC_ENABLE_CAPTAIN_TEMPORAL_REPORTS/);
  assert.match(api, /isAdmin && requestedCaptainId \? requestedCaptainId : caller\.id/);
  assert.match(cron, /captain_temporal_part_snapshots/);
  assert.match(hook, /useCallback/);
  assert.match(card, /if \(!isFeatureEnabled\) return null;/);

  assert.match(sql3, /\bBEGIN;/);
  assert.match(sql3, /\bCOMMIT;/);
  assert.match(sql3, /INSTANT ROLLBACK/);
  assert.match(sql3, /captain_temporal_part_snapshots/);
  assert.match(sql3, /get_captain_temporal_report/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql3), false);
  assert.equal(/^\s*ALTER\s+TABLE[\s\S]*DROP\s+COLUMN/im.test(sql3), false);

  const arKeys = Object.keys(ar.captainTemporalReport || {}).sort();
  const enKeys = Object.keys(en.captainTemporalReport || {}).sort();
  assert.ok(arKeys.length >= 15, 'captainTemporalReport must define full bilingual copy');
  assert.deepEqual(arKeys, enKeys, 'ar.json and en.json captainTemporalReport keys must match 100%');
});

test('7. Ad Wallet + (V2.12): continuous ring wave, FLAG OFF, SQL 20261218060000, IDOR-safe API, SRP card & i18n parity', () => {
  const engine = readRel('src/core/logic/driver-tier/rank-v2-ad-wallet-wave-allocator.ts');
  const api = readRel('src/app/api/captain/ad-wallet/route.ts');
  const hook = readRel('src/features/captain/hooks/use-captain-ad-wallet.ts');
  const card = readRel('src/features/captain/components/captain-ad-wallet-card.tsx');
  const walletTab = readRel('src/features/captain/components/driver-wallet-tab.tsx');
  const sql4 = readRel('supabase/migrations/20261218060000_restructuring_ad_wallet_wave_allocations.sql');
  const sql5 = readRel('supabase/migrations/20261218070000_restructuring_ad_wallet_zero_trapping_recycling.sql');
  const ar = JSON.parse(readRel('src/messages/ar.json'));
  const en = JSON.parse(readRel('src/messages/en.json'));

  for (const [name, src] of [
    ['rank-v2-ad-wallet-wave-allocator.ts', engine],
    ['ad-wallet/route.ts', api],
    ['use-captain-ad-wallet.ts', hook],
    ['captain-ad-wallet-card.tsx', card],
    ['driver-wallet-tab.tsx', walletTab],
    ['sql-20261218060000', sql4],
    ['sql-20261218070000', sql5],
  ] as const) {
    assert.ok(src.split('\n').length <= 250, `${name} must stay <= 250 lines`);
  }

  assert.match(engine, /AD_WALLET_DESCENDING_RANK_RING/);
  assert.match(engine, /allowsDuplicateCampaignInSameWallet:\s*false/);
  assert.match(engine, /consumptionLogicEliminated:\s*true/);
  assert.equal(/penalizesUnconsumedWallet|consumptionRequiredForPromotion|noPromotionPenaltyBadge/.test(engine + card), false);
  assert.match(engine, /riderTripDeliveryMode:\s*'UNIFORM_ALL_RIDERS'/);
  assert.match(engine, /ringRotationMode:\s*'OPTION_A_PURE_RING_STALE_RECYCLE'/);
  assert.match(engine, /adTrappingStrictlyForbidden:\s*true/);
  assert.match(engine, /exclusiveImpressionLocking:\s*false/);

  assert.match(api, /getVerifiedUser/);
  assert.match(api, /consumeRateLimit/);
  assert.match(api, /NEXT_PUBLIC_ENABLE_CAPTAIN_AD_WALLET/);
  assert.match(api, /isAdmin && requestedCaptainId \? requestedCaptainId : caller\.id/);
  assert.match(api, /forbidden_trip_ownership/);
  assert.match(hook, /useCallback/);
  assert.match(card, /if \(!isFeatureEnabled\) return null;/);

  for (const sql of [sql4, sql5]) {
    assert.match(sql, /\bBEGIN;/);
    assert.match(sql, /\bCOMMIT;/);
    assert.match(sql, /INSTANT ROLLBACK/);
    assert.equal(/^\s*DROP\s+TABLE/im.test(sql), false);
    assert.equal(/^\s*ALTER\s+TABLE[\s\S]*DROP\s+COLUMN/im.test(sql), false);
  }
  assert.match(sql4, /uq_captain_ad_wallet_active_campaign/);
  assert.match(sql4, /WHERE status = 'ACTIVE'/);
  assert.match(sql4, /captain_ad_wallet_allocations/);
  assert.match(sql4, /get_captain_ad_wallet_snapshot/);
  assert.match(sql4, /get_trip_captain_wallet_ads/);
  assert.match(sql4, /rr\.accepted_captain_id = p_captain_id/);
  assert.match(sql5, /verified_impressions_count/);
  assert.match(sql5, /captain_ad_wallet_verified_impressions/);
  assert.match(sql5, /ON CONFLICT \(trip_id, campaign_id\) DO NOTHING/);
  assert.match(sql5, /record_verified_trip_ad_impression/);
  assert.match(sql5, /recycle_stale_unviewed_wallet_slots/);
  assert.match(api, /parsed\.protocol === 'https:' \?/);
  assert.match(api, /captain-ad-wallet-user:/);
  assert.match(api, /\[Captain Ad Wallet Trip RPC Error\]:/);

  const arKeys = Object.keys(ar.captainAdWallet || {}).sort();
  const enKeys = Object.keys(en.captainAdWallet || {}).sort();
  assert.ok(arKeys.length >= 19, 'captainAdWallet must define full bilingual copy');
  assert.deepEqual(arKeys, enKeys, 'ar.json and en.json captainAdWallet keys must match 100%');
});

test('8. Invite Link V2.13 bridge: atomic withdrawal, once-lock, zero Ad Nucleus, accepted_captain_id fix, SSOT & engineer notice', () => {
  const sql6 = readRel('supabase/migrations/20261218060000_restructuring_ad_wallet_wave_allocations.sql');
  const sql7 = readRel('supabase/migrations/20261218070000_restructuring_ad_wallet_zero_trapping_recycling.sql');
  const sql8 = readRel('supabase/migrations/20261218080000_restructuring_invite_link_withdrawal_and_once_lock.sql');
  const card = readRel('src/features/referral/components/driver-referral-card.tsx');
  const shim = readRel('src/features/referral/services/captain-favorite-riders.ts');
  const ar = JSON.parse(readRel('src/messages/ar.json'));
  const en = JSON.parse(readRel('src/messages/en.json'));

  assert.equal(/rr\.driver_id/.test(sql6 + sql7), false);
  assert.match(sql6, /rr\.accepted_captain_id/);
  assert.match(sql7, /rr\.accepted_captain_id/);
  assert.ok(sql8.split('\n').length <= 250, 'sql-20261218080000 must stay <= 250 lines');
  assert.match(sql8, /invite_withdrawals_count/);
  assert.match(sql8, /invite_link_already_used/);
  assert.match(sql8, /DELETE FROM public\.rider_favorite_captains/);
  assert.match(sql8, /DELETE FROM public\.captain_favorite_riders/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql8), false);
  assert.equal(/window\.open\(/.test(card), false);
  assert.equal(/رابط المعلن/.test(card), false);
  assert.match(shim, /@\/features\/account\/contract/);
  assert.equal(ar.referral.driverCard.title, 'رابط الدعوة');
  assert.equal(en.referral.driverCard.title, 'Invite Link');
  assert.ok(ar.captainTemporalReport.inviteWithdrawalsSummary && en.captainTemporalReport.inviteWithdrawalsSummary);
});

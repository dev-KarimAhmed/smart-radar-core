import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildTemporalReportSummaryV211 } from './rank-v2-temporal-reports';

const readRel = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('Bridge R-1: Migration #18 revokes PUBLIC/anon, closes reviews reviewee leak, and replaces role=RIDER hack', () => {
  const sql18 = readRel('supabase/migrations/20261222050000_restructuring_rank_security_and_atomic_admin_tier.sql');
  const adminActions = readRel('src/app/api/admin/users/services/users-status-actions.ts');
  const adApi = readRel('src/app/api/rating/ad-credibility/route.ts');
  const riderApi = readRel('src/app/api/rating/rider-feedback/route.ts');
  const ratingHook = readRel('src/components/dashboard/shared/rating/use-rating-modal.ts');
  const ar = JSON.parse(readRel('src/messages/ar.json'));
  const en = JSON.parse(readRel('src/messages/en.json'));

  assert.match(sql18, /\bBEGIN;/);
  assert.match(sql18, /\bCOMMIT;/);
  assert.match(sql18, /INSTANT ROLLBACK/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql18), false);
  assert.equal(/^\s*ALTER\s+TABLE[\s\S]*DROP\s+COLUMN/im.test(sql18), false);
  assert.match(sql18, /REVOKE ALL ON FUNCTION public\.resync_all_captain_ranks\(\) FROM PUBLIC, anon;/);
  assert.match(sql18, /REVOKE ALL ON FUNCTION public\.generate_weekly_report\(uuid\) FROM PUBLIC, anon;/);
  assert.match(sql18, /REVOKE ALL ON FUNCTION public\.record_captain_penalty\(uuid, text\) FROM PUBLIC, anon;/);
  assert.match(sql18, /Enable select for reviewer or admin only/);
  assert.match(sql18, /admin_set_captain_tier_atomic/);
  assert.match(sql18, /radar\.rank_admin_override/);

  assert.match(adminActions, /admin_set_captain_tier_atomic/);
  assert.equal(/role:\s*'RIDER'/.test(adminActions), false, 'Dangerous role=RIDER flip hack must be eliminated');
  assert.match(adminActions, /DIAMOND:/);

  assert.match(adApi, /ad-credibility-rating-user:/);
  assert.match(adApi, /isRatingWindowExpired\(trip\.updated_at\)/);
  assert.match(adApi, /rating_window_expired/);
  assert.match(adApi, /favoriteSynced/);
  assert.match(riderApi, /rider-feedback-rating-user:/);
  assert.match(riderApi, /isRatingWindowExpired\(trip\.updated_at\)/);
  assert.match(ratingHook, /okPayload\?\.favoriteSynced !== true/);
  assert.match(ratingHook, /ratingModal_errorWindowExpired/);
  assert.ok(ar.auto.ratingModal_errorWindowExpired && en.auto.ratingModal_errorWindowExpired);
});

test('Bridge R-2: Migration #19 ledgers, verified unique favorites anti-inflation, human reviews API, weekly dispatch & 5/10/20/25/50 UI', () => {
  const sql19 = readRel('supabase/migrations/20261222060000_restructuring_rank_stage_b_ledgers_and_reviews.sql');
  const reviewApi = readRel('src/app/api/admin/rank-reviews/route.ts');
  const temporalApi = readRel('src/app/api/captain/reports/temporal/route.ts');
  const weeklyCron = readRel('src/app/api/cron/weekly-digest/route.ts');
  const ranksUi = readRel('src/features/account/components/history-tab/ranks/history-ranks-types.ts');
  const adsModal = readRel('src/features/captain/components/ads-seats/captain-ads-manager-modal.tsx');

  assert.match(sql19, /\bBEGIN;/);
  assert.match(sql19, /\bCOMMIT;/);
  assert.match(sql19, /INSTANT ROLLBACK/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql19), false);
  assert.match(sql19, /CREATE TABLE IF NOT EXISTS public\.captain_monthly_closed_summaries/);
  assert.match(sql19, /CREATE TABLE IF NOT EXISTS public\.captain_rank_eligibility_reviews/);
  assert.match(sql19, /CREATE TABLE IF NOT EXISTS public\.captain_verified_favorite_credits/);
  assert.match(sql19, /trg_credit_verified_unique_favorite/);
  assert.match(sql19, /verifiedUniqueFavoritesCount/);
  assert.match(sql19, /previousCumulativeGrowthPoints/);

  // Runtime check: verifiedUniqueFavoritesCount overrides inflated raw favoritesAddedCount
  const report = buildTemporalReportSummaryV211(
    {
      captainId: 'C-1001',
      year: 2026,
      month: 12,
      currentRank: 'SILVER',
      previousCumulativeGrowthPoints: 420,
      partSnapshots: [
        {
          partNumber: 1,
          executedTripsCount: 0,
          favoritesAddedCount: 10, // raw toggled hearts (would inflate to 56-96 pts)
          verifiedUniqueFavoritesCount: 0, // zero verified unique riders
          favoritesRemovedCount: 9,
          captainPositiveCount: 0,
          captainNegativeCount: 0,
          vehiclePositiveCount: 0,
          vehicleNegativeCount: 0,
        },
      ],
    },
    { featureEnabled: true },
  );
  assert.equal(report.parts[0].partScore, 0, 'Inflated unverified heart toggles must yield 0 points when verifiedUniqueFavoritesCount is 0');
  assert.equal(report.indicators.rankTrajectory.cumulativeGrowthPoints, 420);

  assert.match(reviewApi, /verifyAdminCaller/);
  assert.match(reviewApi, /CONFIRM_ONE_STEP_DEMOTE/);
  assert.match(reviewApi, /admin_set_captain_tier_atomic/);
  assert.match(temporalApi, /previousCumulativeGrowthPoints/);
  assert.match(temporalApi, /captain_monthly_closed_summaries/);
  assert.match(weeklyCron, /NEXT_PUBLIC_ENABLE_WEEKLY_DIGEST_DISPATCH/);
  assert.match(weeklyCron, /weekly_digest_/);
  assert.match(ranksUi, /50 إعلاناً/);
  assert.match(ranksUi, /25 إعلاناً/);
  assert.match(ranksUi, /20 إعلاناً/);
  assert.match(ranksUi, /10 إعلانات/);
  assert.match(ranksUi, /5 إعلانات/);
  assert.match(adsModal, /RANK_V2_APPROVED_TIER_MATRIX/);
});

test('Bridge R-3: Migration #20 monotonic offer band, V2.26 price-burning gate, TAXI exemption, and Strangler shadow route', () => {
  const sql20 = readRel('supabase/migrations/20261222070000_restructuring_price_burning_gate_and_shadow_bridge.sql')
    + readRel('supabase/optional/client_offer_rules.sql');
  const offerBand = readRel('src/features/captain/services/offer-band.ts');
  const evalProposal = readRel('src/features/captain/hooks/bidding-proposal/bidding-proposal-eval.ts');
  const evalRoute = readRel('src/app/api/captain/rank/evaluate/route.ts');

  assert.match(sql20, /\bBEGIN;/);
  assert.match(sql20, /\bCOMMIT;/);
  assert.match(sql20, /INSTANT ROLLBACK/);
  assert.equal(/^\s*DROP\s+TABLE/im.test(sql20), false);
  assert.match(sql20, /'SILVER'\s+THEN[\s\S]*'rankIncreaseFactor',\s*0\.10/);
  assert.match(sql20, /'GOLD'\s+THEN[\s\S]*'rankIncreaseFactor',\s*0\.15/);
  assert.match(sql20, /'rankIncreaseFactor',\s*0\.00/);
  assert.match(sql20, /captain_price_burning_events/);
  assert.match(sql20, /get_captain_price_burning_month_summary/);
  assert.match(sql20, /captain_rank_shadow_audit_logs/);
  assert.match(sql20, /offer_below_market_floor_crimson_block/);
  assert.match(sql20, /IF v_pricing_mode <> 'TAXI'/);

  assert.match(offerBand, /20261222070000_restructuring_price_burning_gate_and_shadow_bridge\.sql/);
  assert.equal(/20261211120000/.test(offerBand), false, 'offer-band.ts must not reference banned migration 20261211120000');
  assert.match(evalProposal, /const isTaxiMode = pricingMode === 'TAXI';/);
  assert.match(evalRoute, /evaluateCaptainRankWithStranglerBridge/);
  assert.match(evalRoute, /captain_rank_shadow_audit_logs/);
  assert.match(evalRoute, /captain_rank_eligibility_reviews/);
});

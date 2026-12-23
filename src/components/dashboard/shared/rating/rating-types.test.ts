import assert from 'node:assert/strict';
import { buildDetailedStarsPayload } from './rating-types';

async function runTests() {
  // Test 1: Full compliant ad rating with binary thumbs and favorite (zero behavioral keys)
  const payload1 = buildDetailedStarsPayload({
    captain: {
      adCompliance: 'compliant',
    },
    vehicle: {
      interior: 'up',
      exterior: 'up',
      comfort: 'up',
    },
    isFavorite: true,
  });

  assert.deepEqual(payload1.captain, {
    ad_compliance: 1,
  });
  assert.equal('communication' in payload1.captain, false);
  assert.equal('communication_stars' in payload1.raw_scores, false);
  assert.deepEqual(payload1.vehicle, {
    interior: 1,
    exterior: 1,
    comfort: 1,
  });
  assert.equal(payload1.raw_scores.is_favorite, true);
  assert.equal(payload1.raw_scores.ad_compliance, 'compliant');
  assert.equal(payload1.raw_scores.interior_verdict, 'up');

  // Test 2: Non-compliant ad with mixed binary vehicle reality-match thumbs
  const payload2 = buildDetailedStarsPayload({
    captain: {
      adCompliance: 'non_compliant',
    },
    vehicle: {
      interior: 'down',
      exterior: 'up',
      comfort: 'down',
    },
    isFavorite: false,
  });

  assert.deepEqual(payload2.captain, {
    ad_compliance: 0,
  });
  assert.deepEqual(payload2.vehicle, {
    interior: 0,
    exterior: 1,
    comfort: 0,
  });
  assert.equal(payload2.raw_scores.ad_compliance, 'non_compliant');
  assert.equal(payload2.raw_scores.interior_verdict, 'down');

  // Test 3: Unrated items are omitted from payload so they do not count against captain
  const payload3 = buildDetailedStarsPayload({
    captain: {
      adCompliance: null,
    },
    vehicle: {
      interior: 'up',
      exterior: null,
      comfort: null,
    },
    isFavorite: false,
  });

  assert.deepEqual(payload3.captain, {});
  assert.deepEqual(payload3.vehicle, {
    interior: 1,
  });

  // Test 4: Sovereign 72-Hour Rating Memory Window
  const now = 1700000000000;
  const recentTripTime = now - (24 * 60 * 60 * 1000);
  const expiredTripTime = now - (73 * 60 * 60 * 1000);

  const { isRatingWindowExpired, RATING_MEMORY_WINDOW_HOURS } = await import('./rating-types');
  assert.equal(RATING_MEMORY_WINDOW_HOURS, 72);
  assert.equal(isRatingWindowExpired(recentTripTime, now), false, '24h trip should be within active rating window');
  assert.equal(isRatingWindowExpired(expiredTripTime, now), true, '73h trip should be flagged as expired window');
  assert.equal(isRatingWindowExpired(null, now), false, 'Missing timestamp should not throw');

  console.log('All Captain Ad Rating payload unit tests passed successfully (zero behavioral keys)!');
}

void runTests();

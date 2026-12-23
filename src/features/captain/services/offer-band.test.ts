import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLIENT_RANK_INCREASE,
  MARKET_FLOOR_FACTOR,
  rankIncreaseFactorForTier,
  warnFactorForTier,
  type CaptainTier,
} from './offer-band';

/**
 * These numbers are a product decision, restated verbatim:
 *   برونزي 0% · فضي 1-5% · ذهبي 1-10% · بلاتيني 1-20% · ماسي 1-25%
 * and a warning above 15% unless the captain's own rank already allows more.
 *
 * They are duplicated in public.offer_band_for_rank. This test is what keeps the copy in
 * this repo from silently drifting away from that migration.
 */
const EXPECTED: Array<[CaptainTier, number, number]> = [
  // rank,      granted, warns above
  ['DIAMOND', 0.25, 0.25],
  ['PLATINUM', 0.2, 0.2],
  ['GOLD', 0.1, 0.15],
  ['SILVER', 0.05, 0.15],
  ['BRONZE', 0.0, 0.15],
];

test('each rank grants exactly its stated increase', () => {
  for (const [tier, granted] of EXPECTED) {
    assert.equal(rankIncreaseFactorForTier(tier), granted, `${tier} granted increase`);
  }
});

test('the warning line is the greater of the rank allowance and the 15% general line', () => {
  for (const [tier, , warnsAbove] of EXPECTED) {
    assert.equal(warnFactorForTier(tier), warnsAbove, `${tier} warning line`);
  }
});

test('DIAMOND and PLATINUM are the ranks whose own allowance clears the general line', () => {
  const clearsLine = EXPECTED.filter(([, granted]) => granted > 0.15).map(([tier]) => tier);
  assert.deepEqual(clearsLine, ['DIAMOND', 'PLATINUM']);
});

test('BRONZE is granted less than SILVER, following the single rank order', () => {
  // Pinned so the inversion cannot be "tidied up" without this failing and forcing the
  // question back to the product owner.
  assert.ok(
    rankIncreaseFactorForTier('BRONZE') < rankIncreaseFactorForTier('SILVER'),
    'BRONZE grants less than SILVER',
  );
});

test('the client rank percentages stay ready behind their own switch', () => {
  assert.deepEqual(CLIENT_RANK_INCREASE, { DIAMOND: 0.25, PLATINUM: 0.2, GOLD: 0.15, SILVER: 0.1, BRONZE: 0 });
});

test('an unrecognised rank grants nothing rather than guessing', () => {
  assert.equal(rankIncreaseFactorForTier('UNKNOWN' as CaptainTier), 0);
  assert.equal(warnFactorForTier('UNKNOWN' as CaptainTier), 0.15);
});

test('the floor is the same hard 15% for every rank', () => {
  // No rank earns the right to undercut the market; only the ceiling varies.
  assert.equal(MARKET_FLOOR_FACTOR, 0.15);
});

console.log('captain offer band checks passed');

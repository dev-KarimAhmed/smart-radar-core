import assert from 'node:assert/strict';
import { sectorDigestText, summariseWeek, weekKey } from './sector-digest';

const row = (captain_id: string, day: string, favorites: number | null, pos = 0, neg = 0) => ({
  captain_id, day, favorites, reviews_positive: pos, reviews_negative: neg,
});

const digests = summariseWeek([
  row('a', '2026-12-20', 7, 2, 0),
  row('a', '2026-12-17', 9, 1, 1),
  row('a', '2026-12-18', null, 0, 1),
  row('quiet', '2026-12-17', 3),
  row('quiet', '2026-12-20', 3),
]);
assert.deepEqual(digests, [{ captainId: 'a', favoritesDelta: -2, positive: 3, negative: 2 }]);
assert.equal(sectorDigestText(digests[0]).bodyAr, 'إحصائيات الأسبوع: المفضلة -2 | تقييم إيجابي 3 | تقييم سلبي 2');
assert.equal(weekKey(new Date('2026-12-23T10:00:00Z')), '2026-12-21');
assert.equal(weekKey(new Date('2026-12-27T23:00:00Z')), '2026-12-21');
console.log('sector weekly digest OK');

import assert from 'node:assert/strict';
import { computeRewardDue, consumedMinutesToHours, parseRewardHourRate, resolveZoneHourRate } from '../reward-math';
import type { ZoneHourRateTables } from '../types';

// Karim's example: 120 minutes = 2 hours x 12 piasters (0.12) = 24 piasters (0.24)
assert.equal(consumedMinutesToHours(120), 2);
assert.equal(computeRewardDue(120, 0.12), 0.24);
assert.equal(computeRewardDue(200, 0.12), 0.4);
assert.equal(computeRewardDue(0, 5), 0);
assert.equal(computeRewardDue(90, -1), 0);
assert.equal(computeRewardDue(Number.NaN, 1), 0);

assert.equal(parseRewardHourRate('0.12'), 0.12);
assert.equal(parseRewardHourRate('٠٫١٢'), 0.12);
assert.equal(parseRewardHourRate('12'), 12);
assert.equal(parseRewardHourRate('0,5'), 0.5);
assert.equal(parseRewardHourRate(''), null);
assert.equal(parseRewardHourRate('-1'), null);
assert.equal(parseRewardHourRate('abc'), null);
assert.equal(parseRewardHourRate('100001'), null);

const tables: ZoneHourRateTables = {
  districts: new Map([[10, 0.5], [11, 0]]),
  governorates: new Map([[1, { rate: 0.8, countryId: 1 }], [2, { rate: null, countryId: 1 }]]),
  countries: new Map([[1, { rate: 1, currencyAr: 'د.أ', currencyEn: 'JOD' }]]),
};
assert.deepEqual(resolveZoneHourRate({ district_id: 10, governorate_id: 1 }, tables), { hourRate: 0.5, currencyAr: 'د.أ', currencyEn: 'JOD' });
assert.equal(resolveZoneHourRate({ district_id: 11, governorate_id: 1 }, tables).hourRate, 0.8, 'zero district price falls back to governorate');
assert.equal(resolveZoneHourRate({ governorate_id: 2 }, tables).hourRate, 1, 'falls back to country');
assert.equal(resolveZoneHourRate({ country_id: 1 }, tables).currencyEn, 'JOD');
assert.equal(resolveZoneHourRate(null, tables).hourRate, 0);

console.log('group-rewards reward-math tests passed');

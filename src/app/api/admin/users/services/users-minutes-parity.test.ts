import assert from 'node:assert/strict';
import { computeCaptainMinutes, parseHourlyRatesMatrix, resolvePricingCountryId, resolveRadarHourPrice } from '@/shared/services/captain-minutes';
import { mapEnrichedUser } from './users-get-mapper';

const matrix = parseHourlyRatesMatrix('{"governorates":{"3":0.35},"districts":{"9":0.12}}');

// Price precedence: district, governorate, country, default.
assert.equal(resolveRadarHourPrice({ countryId: 1, governorateId: 3, districtId: 9, countryPrice: 1, matrix }), 0.12);
assert.equal(resolveRadarHourPrice({ countryId: 1, governorateId: '3', districtId: 99, countryPrice: 1, matrix }), 0.35);
assert.equal(resolveRadarHourPrice({ countryId: 2, governorateId: 15, districtId: 23, countryPrice: 300, matrix }), 300);
assert.equal(resolveRadarHourPrice({ phone: '+201000000000' }), 300);
assert.equal(resolveRadarHourPrice({ countryId: 1 }), 1);
assert.equal(resolvePricingCountryId(null, '+201000000000'), 2);
assert.equal(resolvePricingCountryId(null, null), 1);
assert.equal(parseHourlyRatesMatrix('not json'), null);

// Cash counts toward the total, so a cash top-up moves the number.
assert.deepEqual(computeCaptainMinutes({ paidMinutes: 1144, bonusMinutes: 0, balance: 848, hourPrice: 300 }), {
  cashEquivalentMinutes: 169,
  totalMinutes: 1313,
});

// The admin API reports that same total for the captain.
const adminUser = (wallet: Record<string, unknown>) =>
  mapEnrichedUser({
    p: { id: 'cap-1', role: 'CAPTAIN', country_id: 2, governorate_id: 15, district_id: 23, phone: '+201000000000' },
    walletMap: new Map([['cap-1', wallet]]),
    captainProfilesMap: new Map(),
    govMap: new Map(),
    distMap: new Map(),
    countriesMap: new Map([[2, { id: 2, radar_hour_price: 300 }]]),
    completedTripsMap: new Map(),
    activeRequestsMap: new Map(),
    consecutiveCancellationsMap: new Map(),
    referralMap: new Map(),
    ratesMatrix: matrix,
  }).wallet;

const before = adminUser({ balance: '848.00', paid_minutes_remaining: 1144, bonus_minutes_remaining: 0 });
assert.equal(before.total_minutes, 1313);
assert.equal(before.cash_equivalent_minutes, 169);
assert.equal(adminUser({ balance: '1148.00', paid_minutes_remaining: 1144, bonus_minutes_remaining: 0 }).total_minutes, 1373);

console.log('users-minutes-parity tests passed');

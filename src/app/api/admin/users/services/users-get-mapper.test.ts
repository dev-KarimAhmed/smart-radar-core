import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEnrichedUser } from './users-get-mapper';

describe('mapEnrichedUser license number', () => {
  const mapWith = (captainProfile?: Record<string, unknown>) => mapEnrichedUser({
    p: { id: 'captain-1', role: 'CAPTAIN' },
    walletMap: new Map(),
    captainProfilesMap: new Map(captainProfile ? [['captain-1', captainProfile]] : []),
    govMap: new Map(),
    distMap: new Map(),
    countriesMap: new Map(),
    completedTripsMap: new Map(),
    activeRequestsMap: new Map(),
    consecutiveCancellationsMap: new Map(),
    referralMap: new Map(),
  });

  test('returns the number the captain typed at registration', () => {
    assert.equal(mapWith({ license_number: ' AB123456 ' }).license_number, 'AB123456');
  });

  test('returns null when there is no number', () => {
    assert.equal(mapWith({ license_number: '' }).license_number, null);
    assert.equal(mapWith().license_number, null);
  });
});

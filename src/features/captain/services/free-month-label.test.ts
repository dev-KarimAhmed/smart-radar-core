import assert from 'node:assert/strict';
import { formatFreeMonthEnd } from './free-month-label';

const now = Date.parse('2026-12-22T18:00:00Z');
const active = { status: 'ACTIVE' as const, expiresAt: '2027-01-21T12:00:00Z' };

assert.equal(formatFreeMonthEnd(active, 'en', now), '21 January');
assert.match(formatFreeMonthEnd(active, 'ar', now) ?? '', /^21 يناير$/);
assert.equal(formatFreeMonthEnd({ ...active, expiresAt: '2026-12-22T17:59:59Z' }, 'ar', now), null);
assert.equal(formatFreeMonthEnd({ ...active, status: 'EXPIRED' }, 'ar', now), null);
assert.equal(formatFreeMonthEnd({ status: 'ACTIVE', expiresAt: undefined }, 'ar', now), null);
assert.equal(formatFreeMonthEnd(undefined, 'ar', now), null);

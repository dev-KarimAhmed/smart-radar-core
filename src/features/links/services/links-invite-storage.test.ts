import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildLinksInviteUrl, isValidLinksInviteToken } from './links-invite-storage';

const token = 'a'.repeat(64);

// 1. Only 64-char lowercase hex tokens are accepted (no serials, no uuids, no injection).
assert.equal(isValidLinksInviteToken(token), true);
assert.equal(isValidLinksInviteToken('C-1002'), false);
assert.equal(isValidLinksInviteToken('550e8400-e29b-41d4-a716-446655440000'), false);
assert.equal(isValidLinksInviteToken(`${token}x`), false);
assert.equal(isValidLinksInviteToken(null), false);

// 2. Rider links open rider sign-up, captain links open captain sign-up.
assert.equal(buildLinksInviteUrl(token, 'RIDER'), `/register/rider?invite=${token}`);
assert.equal(buildLinksInviteUrl(token, 'CAPTAIN'), `/register/driver?invite=${token}`);

// 3. Business rules held by the migration.
const sql = fs.readFileSync(path.resolve('supabase/migrations/20261221090000_links_phase3_invites_groups.sql'), 'utf8');
assert.match(sql, /VALUES \('links_sector_v1', false,/, 'flag ships disabled');
assert.doesNotMatch(sql, /INSERT INTO public\.(rider_favorite_captains|captain_favorite_riders|captain_rider_referrals)/, 'invites never write favorites or old referrals');
assert.doesNotMatch(sql, /DELETE FROM public\.links_direct_invitations/, 'invitations are archived, never deleted');
assert.doesNotMatch(sql, /'phone'|p\.phone/, 'no phone numbers returned');

// 4. Register API validates the token the same way.
const validation = fs.readFileSync(path.resolve('src/app/api/auth/register/register-validation.ts'), 'utf8');
assert.match(validation, /\/\^\[a-f0-9\]\{64\}\$\//);

console.log('links invite storage checks passed');

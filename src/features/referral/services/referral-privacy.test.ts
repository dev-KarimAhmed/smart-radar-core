import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// RC-07 & Conflict Modal & Contract Boundary checks (Batch A-1)
const referredModalSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/features/referral/components/referred-riders-modal.tsx'),
  'utf8',
);
assert.equal(/rider_phone|formatTelUri/.test(referredModalSrc), false, 'ReferredRidersModal must not expose rider_phone');

const listenerSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/features/referral/hooks/use-referral-listener.ts'),
  'utf8',
);
assert.match(listenerSrc, /already_linked_to_other_captain/);
assert.match(listenerSrc, /setConflictModalInfo\(\{/);

const homePageSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/app/page.tsx'),
  'utf8',
);
assert.match(homePageSrc, /from '@\/features\/referral\/contract'/);

// RC-09: Logout cache cleanup covers referral & Dexie keys
const cacheFile = fs.readFileSync(
  path.resolve(process.cwd(), 'src/hooks/auth/auth-types-cache.ts'),
  'utf8',
);
assert.match(cacheFile, /radar_pending_captain_ref/);
assert.match(cacheFile, /radar_captain_favorite_riders_/);
assert.match(cacheFile, /dexieDb\.favoriteCaptains\.clear\(\)/);
assert.match(cacheFile, /dexieDb\.favoriteCaptainIds\.clear\(\)/);

// SR-AUDIT-REF-20261201-01 (Client Layer): CONF-02 authoritative server reconciliation & localStorage cleanup
const favCaptainsSrc =
  fs.readFileSync(path.resolve(process.cwd(), 'src/features/account/services/favorite-captains.ts'), 'utf8') +
  '\n' +
  fs.readFileSync(path.resolve(process.cwd(), 'src/features/account/services/favorite-captains-cache.ts'), 'utf8');
assert.match(favCaptainsSrc, /const remoteIds = new Set(?:<string>)?\(/);
assert.match(favCaptainsSrc, /await (?:writeCache|writeFavoriteIdsCache)\((?:remoteIds|authoritativeIds)\)/);
assert.match(favCaptainsSrc, /radar_favorites_legacy_migrated_/);
assert.match(favCaptainsSrc, /window\.localStorage\.removeItem\(`\$\{PREFERRED_CAPTAIN_PREFIX\}\$\{captainId\}`\)|window\.localStorage\.removeItem\(`radar_preferred_captain_\$\{captainId\}`\)/);

// SR-AUDIT-REF-20261201-01 (Client Layer): CRIT-01 no direct browser RPC for simulation/inactivity
const refActivitySrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/features/referral/services/referral-activity.ts'),
  'utf8',
);
assert.equal(/supabase\.rpc\(['"]simulate_referral_inactivity['"]/.test(refActivitySrc), false);
assert.equal(/supabase\.rpc\(['"]check_captain_inactive_riders['"]/.test(refActivitySrc), false);

// SR-AUDIT-REF-20261201-01 (Client Layer): LinkedCaptainCard clears transient referral keys on unlink
const linkedCardSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/features/referral/components/linked-captain-card.tsx'),
  'utf8',
);
assert.match(linkedCardSrc, /clearPendingCaptainReferral\(\)/);
assert.match(linkedCardSrc, /radar_just_linked_captain_name/);
assert.match(linkedCardSrc, /radar_rider_last_activity_sync/);

// SR-AUDIT-REF-20261201-01 (Non-DB): CONF-01 truthful copy in ar.json & en.json (no false rank-upgrade promise)
const arMessages = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/messages/ar.json'), 'utf8'));
const enMessages = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/messages/en.json'), 'utf8'));
assert.equal(/ترقيه رتبتك|ترقية رتبتك|اجماع النقاط/.test(arMessages.referral.driverCard.description), false);
assert.equal(/upgrade your rank|collect points/i.test(enMessages.referral.driverCard.description), false);
assert.equal(/كسب نقاط ومكافآت/.test(arMessages.cqm.captainReferralCard.summary), false);
assert.equal(/earn rewards/i.test(enMessages.cqm.captainReferralCard.summary), false);

// SR-AUDIT-REF-20261201-01 (Non-DB): DriverReferralCard SSR fallback & safe anchor share
const driverCardSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/features/referral/components/driver-referral-card.tsx'),
  'utf8',
);
assert.match(driverCardSrc, /\/register\/rider\?ref=/);
assert.equal(/window\.open\(/.test(driverCardSrc), false);
assert.match(driverCardSrc, /noopener noreferrer/);

// SR-AUDIT-REF-20261201-01 (Non-DB): Captain favorite check reconciles online before offline cache fallback
const capFavSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/features/account/services/captain-favorite-riders.ts'),
  'utf8',
);
const isFavBody = capFavSrc.slice(capFavSrc.indexOf('export async function isCaptainFavoriteRider'));
assert.ok(isFavBody.indexOf("from('captain_favorite_riders')") < isFavBody.indexOf('// Offline fallback below'));

console.log('referral privacy and conflict checks passed');

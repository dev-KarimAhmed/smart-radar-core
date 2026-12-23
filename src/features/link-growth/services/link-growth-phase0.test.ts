import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LINK_GROWTH_FEATURE_FLAG_ENV,
  LG_TABLES,
  LG_DEFERRED_POLICY_KEYS,
  isLinkGrowthSectorEnabled,
  resolveLinkGrowthDestination,
  resolveLinkGrowthEdgeType,
  createDeferredPolicySnapshot,
  createPendingAttributionRecord,
  evaluatePendingAttributionTransition,
} from '../contract';

// 1. Feature flag fails closed by default
assert.equal(LINK_GROWTH_FEATURE_FLAG_ENV, 'NEXT_PUBLIC_LINK_GROWTH_ENABLED');
assert.equal(isLinkGrowthSectorEnabled({}), false);
assert.equal(isLinkGrowthSectorEnabled({ NEXT_PUBLIC_LINK_GROWTH_ENABLED: 'false' }), false);
assert.equal(isLinkGrowthSectorEnabled({ NEXT_PUBLIC_LINK_GROWTH_ENABLED: '1' }), false);
assert.equal(isLinkGrowthSectorEnabled({ NEXT_PUBLIC_LINK_GROWTH_ENABLED: 'true' }), true);

const disabledResolution = resolveLinkGrowthDestination({
  rawCode: 'C-2001',
  targetRole: 'CAPTAIN',
  enabled: false,
});
assert.equal(disabledResolution.active, false);
assert.equal(disabledResolution.reason, 'feature_flag_disabled');

// 2. Role-aware routing supports CAPTAIN -> CAPTAIN without forced /register/rider redirect
assert.equal(resolveLinkGrowthEdgeType('CAPTAIN', 'CAPTAIN'), 'CAPTAIN_TO_CAPTAIN');
assert.equal(resolveLinkGrowthEdgeType('CAPTAIN', 'RIDER'), 'CAPTAIN_TO_RIDER');

const captainTarget = resolveLinkGrowthDestination({
  rawCode: 'C-2001',
  targetRole: 'CAPTAIN',
  enabled: true,
});
assert.equal(captainTarget.active, true);
assert.equal(captainTarget.destinationPath, '/register/captain?lg=C-2001');

const riderTarget = resolveLinkGrowthDestination({
  rawCode: 'C-2001',
  targetRole: 'RIDER',
  enabled: true,
});
assert.equal(riderTarget.active, true);
assert.equal(riderTarget.destinationPath, '/register/rider?lg=C-2001');

// 3. Explicit pending attribution state machine (PENDING_VERIFICATION -> CONFIRMED | CONFLICT | EXPIRED)
const pending = createPendingAttributionRecord({
  id: 'attr-1',
  rawLinkCode: 'C-2001',
  inviterUserId: 'cap-inviter',
  inviterRole: 'CAPTAIN',
  inviteeUserId: 'cap-invitee',
  inviteeRole: 'CAPTAIN',
  createdAtIso: '2026-12-01T10:00:00.000Z',
  expiresAtIso: '2026-12-02T10:00:00.000Z',
});
assert.ok(pending);
assert.equal(pending.edgeType, 'CAPTAIN_TO_CAPTAIN');
assert.equal(pending.status, 'PENDING_VERIFICATION');

// Self-invitation rejected
assert.equal(
  createPendingAttributionRecord({
    id: 'attr-self',
    rawLinkCode: 'C-2001',
    inviterUserId: 'cap-1',
    inviterRole: 'CAPTAIN',
    inviteeUserId: 'cap-1',
    inviteeRole: 'CAPTAIN',
    createdAtIso: '2026-12-01T10:00:00.000Z',
    expiresAtIso: '2026-12-02T10:00:00.000Z',
  }),
  null,
);

const confirmed = evaluatePendingAttributionTransition({
  record: pending,
  existingInviterUserId: null,
  nowIso: '2026-12-01T12:00:00.000Z',
});
assert.equal(confirmed.status, 'CONFIRMED');
assert.equal(confirmed.conflictInviterUserId, null);

const conflict = evaluatePendingAttributionTransition({
  record: pending,
  existingInviterUserId: 'cap-other',
  nowIso: '2026-12-01T12:00:00.000Z',
});
assert.equal(conflict.status, 'CONFLICT');
assert.equal(conflict.conflictInviterUserId, 'cap-other');

const expired = evaluatePendingAttributionTransition({
  record: pending,
  existingInviterUserId: null,
  nowIso: '2026-12-02T10:00:01.000Z',
});
assert.equal(expired.status, 'EXPIRED');

// Terminal immutability
assert.equal(
  evaluatePendingAttributionTransition({
    record: conflict,
    existingInviterUserId: null,
    nowIso: '2026-12-01T13:00:00.000Z',
  }).status,
  'CONFLICT',
);

// 4. All 10 remaining Article 8 open decisions remain deferred with null values (Ad Nucleus permanently eliminated)
assert.equal(LG_DEFERRED_POLICY_KEYS.length, 10);
assert.equal(Object.values(LG_TABLES).some((t) => /nucle/i.test(t)), false);
assert.equal(LG_DEFERRED_POLICY_KEYS.some((k) => /nucle/i.test(k)), false);
const snapshot = createDeferredPolicySnapshot();
assert.equal(snapshot.length, 10);
for (const slot of snapshot) {
  assert.equal(slot.status, 'DEFERRED_CONFIG');
  assert.equal(slot.value, null);
}

// 5. Isolation guarantee: all lg_* tables use lg_ prefix and never touch legacy or WhatsApp tables
for (const tableName of Object.values(LG_TABLES)) {
  assert.ok(tableName.startsWith('lg_'), `Table ${tableName} must use lg_ prefix`);
}

const sectorDir = path.resolve(process.cwd(), 'src/features/link-growth');
for (const rel of [
  'constants.ts',
  'types.ts',
  'contract.ts',
  'services/link-gateway.ts',
  'services/pending-attribution.ts',
]) {
  const src = fs.readFileSync(path.join(sectorDir, rel), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.equal(/whatsapp_group_/i.test(src), false, `${rel} must never reference whatsapp_group_*`);
  assert.equal(/captain_rider_referrals/i.test(src), false, `${rel} must never reference captain_rider_referrals`);
  assert.equal(/rider_favorite_captains/i.test(src), false, `${rel} must never reference rider_favorite_captains`);
}

console.log('link-growth Phase 0 isolated sector tests passed');

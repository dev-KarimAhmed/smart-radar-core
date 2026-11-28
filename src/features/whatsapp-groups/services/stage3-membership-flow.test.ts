import './whatsapp-groups-test-env';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PENDING_WHATSAPP_GROUP_CODE_KEY,
  capturePendingWhatsAppGroupFromUrl,
  clearPendingWhatsAppGroupCode,
  getPendingWhatsAppGroupCode,
  isValidWhatsAppGroupCodeFormat,
  readQueryWhatsAppGroupCode,
  removeWhatsAppGroupParamFromUrl,
  storePendingWhatsAppGroupCode,
} from './whatsapp-group-storage';
import {
  confirmWhatsAppGroupSwitch,
  joinWhatsAppGroupByCode,
} from './whatsapp-group-membership';
import {
  assertNoForbiddenFinancialTerms,
  createMockMembershipEnv,
  readTsFilesRecursive,
} from './whatsapp-groups-test-helpers';

// -----------------------------------------------------------------------------
// Gate 1: Isolated ?wg= URL Capture, Format Validation & ?ref= Coexistence
// -----------------------------------------------------------------------------
assert.equal(isValidWhatsAppGroupCodeFormat('WA_AMMAN_01'), true);
assert.equal(isValidWhatsAppGroupCodeFormat('grp-north_2026'), true);
assert.equal(isValidWhatsAppGroupCodeFormat('abc'), false);
assert.equal(isValidWhatsAppGroupCodeFormat('bad code'), false);
assert.equal(isValidWhatsAppGroupCodeFormat('bad$code'), false);

const mockStorage = new Map<string, string>([
  ['radar_pending_captain_ref', 'CAPTAIN_INDIVIDUAL_99'],
]);
let mockHref = 'https://bynkcom.app/?wg=WA_AMMAN_01&ref=CAPTAIN_77#top';
const globalAny = globalThis as unknown as { window?: Record<string, unknown> };
const originalWindow = globalAny.window;

try {
  globalAny.window = {
    location: {
      get href() { return mockHref; },
      get search() { return new URL(mockHref).search; },
      get pathname() { return new URL(mockHref).pathname; },
      get hash() { return new URL(mockHref).hash; },
    },
    localStorage: {
      getItem: (k: string) => mockStorage.get(k) ?? null,
      setItem: (k: string, v: string) => { mockStorage.set(k, v); },
      removeItem: (k: string) => { mockStorage.delete(k); },
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) => {
        mockHref = new URL(url, 'https://bynkcom.app').toString();
      },
    },
  };

  assert.equal(readQueryWhatsAppGroupCode(), 'WA_AMMAN_01');
  assert.equal(capturePendingWhatsAppGroupFromUrl(), 'WA_AMMAN_01');
  assert.equal(mockStorage.get(PENDING_WHATSAPP_GROUP_CODE_KEY), 'WA_AMMAN_01');
  assert.equal(mockStorage.get('radar_pending_captain_ref'), 'CAPTAIN_INDIVIDUAL_99');

  removeWhatsAppGroupParamFromUrl();
  assert.equal(new URL(mockHref).searchParams.has('wg'), false);
  assert.equal(new URL(mockHref).searchParams.get('ref'), 'CAPTAIN_77');
  assert.equal(getPendingWhatsAppGroupCode(), 'WA_AMMAN_01');

  clearPendingWhatsAppGroupCode();
  assert.equal(getPendingWhatsAppGroupCode(), null);
  assert.equal(mockStorage.get('radar_pending_captain_ref'), 'CAPTAIN_INDIVIDUAL_99');
  assert.equal(storePendingWhatsAppGroupCode('WA_IRBID_02'), true);
  assert.equal(getPendingWhatsAppGroupCode(), 'WA_IRBID_02');
} finally {
  if (originalWindow === undefined) delete globalAny.window;
  else globalAny.window = originalWindow;
}

// -----------------------------------------------------------------------------
// Gate 2: Captain & Rider RPC Join, Anti-Auto-Switch, Two-Choice Confirm & Leave
// -----------------------------------------------------------------------------
async function runMembershipScenarios() {
  const { groups, memberships, userProfiles, makeClientFor } = createMockMembershipEnv();
  const riderClient = makeClientFor('rider-1');
  const captainClient = makeClientFor('captain-1');

  const riderJoin = await joinWhatsAppGroupByCode('WA_AMMAN_01', riderClient);
  assert.equal(riderJoin.success, true);
  assert.equal(riderJoin.status, 'JOINED');
  assert.equal(riderJoin.userRole, 'RIDER');

  const captainJoin = await joinWhatsAppGroupByCode('WA_AMMAN_01', captainClient);
  assert.equal(captainJoin.success, true);
  assert.equal(captainJoin.status, 'JOINED');
  assert.equal(captainJoin.userRole, 'CAPTAIN');
  assert.equal(userProfiles.get('captain-1')?.rank, 'DIAMOND');

  const alreadyRes = await joinWhatsAppGroupByCode('WA_AMMAN_01', captainClient);
  assert.equal(alreadyRes.status, 'ALREADY_MEMBER');

  const conflictRes = await joinWhatsAppGroupByCode('WA_ZARQA_02', captainClient);
  assert.equal(conflictRes.success, false);
  assert.equal(conflictRes.status, 'SWITCH_CONFIRMATION_REQUIRED');
  assert.equal(conflictRes.currentGroupCode, 'WA_AMMAN_01');
  assert.equal(conflictRes.targetGroupCode, 'WA_ZARQA_02');
  assert.equal(memberships.get('captain-1')?.groupId, 'grp-a');

  const keepRes = await confirmWhatsAppGroupSwitch('WA_ZARQA_02', false, captainClient);
  assert.equal(keepRes.status, 'KEPT_CURRENT_GROUP');
  assert.equal(memberships.get('captain-1')?.groupId, 'grp-a');

  const switchRes = await confirmWhatsAppGroupSwitch('WA_ZARQA_02', true, captainClient);
  assert.equal(switchRes.status, 'SWITCHED_GROUP');
  assert.equal(switchRes.previousGroupId, 'grp-a');
  assert.equal(switchRes.groupCode, 'WA_ZARQA_02');
  assert.equal(memberships.get('captain-1')?.groupId, 'grp-b');
  assert.equal(groups.get('grp-a')?.seconds, 900);
  assert.equal(groups.get('grp-b')?.seconds, 120);

  assert.equal((await joinWhatsAppGroupByCode('WA_PAUSED_03', riderClient)).status, 'GROUP_NOT_FOUND');
  assert.equal((await joinWhatsAppGroupByCode('bad format!!', riderClient)).status, 'GROUP_NOT_FOUND');
}

// -----------------------------------------------------------------------------
// Gate 3: Wiring, Strict Profile/History Isolation, Financial Purity & UI Discipline
// -----------------------------------------------------------------------------
const stage3Paths = {
  constants: path.resolve('src/features/whatsapp-groups/constants.ts'),
  storage: path.resolve('src/features/whatsapp-groups/services/whatsapp-group-storage.ts'),
  membership: path.resolve('src/features/whatsapp-groups/services/whatsapp-group-membership.ts'),
  listener: path.resolve('src/features/whatsapp-groups/hooks/use-whatsapp-group-listener.ts'),
  modal: path.resolve('src/features/whatsapp-groups/components/whatsapp-group-switch-modal.tsx'),
  coordinator: path.resolve('src/features/whatsapp-groups/components/whatsapp-group-coordinator.tsx'),
  regField: path.resolve('src/features/whatsapp-groups/components/whatsapp-group-registration-field.tsx'),
  regFieldHook: path.resolve('src/features/whatsapp-groups/hooks/use-whatsapp-group-registration-field.ts'),
  contract: path.resolve('src/features/whatsapp-groups/contract.ts'),
};

const sources = Object.fromEntries(
  Object.entries(stage3Paths).map(([k, p]) => [k, fs.readFileSync(p, 'utf8')]),
);
const arJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/ar.json'), 'utf8'));
const enJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/en.json'), 'utf8'));

for (const [name, src] of Object.entries(sources)) {
  assertNoForbiddenFinancialTerms(src, `Stage 3 ${name}`);
  const lines = src.split('\n').length;
  assert.ok(lines <= 250, `Stage 3 file "${name}" must be <= 250 lines (got ${lines})`);
}
assertNoForbiddenFinancialTerms(JSON.stringify(arJson.whatsappGroupFlow || {}), 'ar.json whatsappGroupFlow');
assertNoForbiddenFinancialTerms(JSON.stringify(enJson.whatsappGroupFlow || {}), 'en.json whatsappGroupFlow');

for (const key of ['modal', 'coordinator', 'regField'] as const) {
  assert.match(sources[key], /const styles = \{[\s\S]*\} as const;/);
  assert.equal(/className="[^"]+"/.test(sources[key]), false, `Stage 3 component ${key} must not use inline className strings`);
}

assert.equal(arJson.whatsappGroupFlow?.confirmSwitchButton, 'الانتقال إلى المجموعة الجديدة');
assert.equal(arJson.whatsappGroupFlow?.keepCurrentButton, 'البقاء في المجموعة الحالية');
assert.ok(enJson.whatsappGroupFlow?.confirmSwitchButton);
assert.ok(enJson.whatsappGroupFlow?.keepCurrentButton);

const homePageSrc = fs.readFileSync(path.resolve('src/app/page.tsx'), 'utf8');
const regHookSrc = fs.readFileSync(path.resolve('src/features/auth/hooks/use-registration.tsx'), 'utf8');
const capOnboardingSrc = fs.readFileSync(path.resolve('src/features/captain/components/onboarding/captain-onboarding.tsx'), 'utf8');
const riderFormSrc = fs.readFileSync(path.resolve('src/features/auth/components/steps/personal-auth-form.tsx'), 'utf8');
const capPersonalSrc = fs.readFileSync(path.resolve('src/features/captain/components/onboarding/personal-step/personal-security-fields.tsx'), 'utf8');
const capRouteSrc = fs.readFileSync(path.resolve('src/features/captain/components/captain-route.tsx'), 'utf8');
const riderRouteSrc = fs.readFileSync(path.resolve('src/features/rider/components/rider-route.tsx'), 'utf8');

assert.match(homePageSrc, /capturePendingWhatsAppGroupFromUrl\(\)/);
assert.match(regHookSrc, /capturePendingWhatsAppGroupFromUrl\(\)/);
assert.equal(/clearPendingWhatsAppGroupCode/.test(regHookSrc), false, 'use-registration must NOT clear pending group code in login mode');
assert.match(capOnboardingSrc, /capturePendingWhatsAppGroupFromUrl\(\)/);
assert.match(riderFormSrc, /<WhatsAppGroupRegistrationField \/>/);
assert.match(capPersonalSrc, /<WhatsAppGroupRegistrationField \/>/);
assert.match(capRouteSrc, /<WhatsAppGroupCoordinator \/>/);
assert.match(riderRouteSrc, /<WhatsAppGroupCoordinator \/>/);
assert.match(sources.listener, /readQueryWhatsAppGroupCode\(\)\s*\|\|\s*getPendingWhatsAppGroupCode\(\)/);
assert.match(sources.listener, /addEventListener\('visibilitychange'/);
assert.match(sources.listener, /addEventListener\('popstate'/);
assert.match(homePageSrc, /window\.location\.search/);
const authCleanupSrc = fs.readFileSync(path.resolve('src/hooks/auth/auth-types-cache.ts'), 'utf8');
assert.match(authCleanupSrc, /radar_pending_whatsapp_group_code/);
assert.match(sources.regFieldHook, /if\s*\(isValidWhatsAppGroupCodeFormat\(clean\)\)\s*\{\s*storePendingWhatsAppGroupCode\(clean\);\s*\}\s*else\s*\{\s*clearPendingWhatsAppGroupCode\(\);\s*\}/);

const protectedProfileFiles = [
  path.resolve('src/features/captain/components/driver-profile-tab.tsx'),
  path.resolve('src/features/account/components/profile-tab.tsx'),
  ...readTsFilesRecursive(path.resolve('src/features/account/components/profile-tab')),
  ...readTsFilesRecursive(path.resolve('src/features/captain/components/profile')),
];

for (const filePath of protectedProfileFiles) {
  const fileSrc = fs.readFileSync(filePath, 'utf8');
  assert.equal(
    /whatsapp-groups|whatsappGroup|WhatsAppGroup|join_whatsapp_group|leave_whatsapp_group/i.test(fileSrc),
    false,
    `Protected Profile file "${filePath}" must NOT contain WhatsApp group UI or logic`,
  );
}

runMembershipScenarios()
  .then(() => {
    console.log('CMD-STAGE-03 unified join, switch modal, ?wg= capture & isolation gates passed');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

import './whatsapp-groups-test-env';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_SECTORS, getAdminAllowedSectors, hasAdminSectorAccess } from '@/features/admin/contract';
import { filterAndSortWhatsAppGroupZones, formatOperationalDuration, type AdminWhatsAppGroupLinkItem } from '@/features/whatsapp-groups/contract';
import { assertNoForbiddenFinancialTerms } from './whatsapp-groups-test-helpers';

const paths = {
  route: path.resolve('src/app/api/admin/whatsapp-groups/route.ts'),
  serverService: path.resolve('src/features/whatsapp-groups/services/admin-whatsapp-groups.server.ts'),
  serverUnlink: path.resolve('src/features/whatsapp-groups/services/admin-whatsapp-groups-unlink.server.ts'),
  serverValidation: path.resolve('src/features/whatsapp-groups/services/admin-whatsapp-groups-validation.server.ts'),
  serverAnalytics: path.resolve('src/features/whatsapp-groups/services/admin-whatsapp-groups-analytics.server.ts'),
  zoneSorting: path.resolve('src/features/whatsapp-groups/services/whatsapp-group-zone-sorting.ts'),
  adminApiClient: path.resolve('src/features/admin/lib/whatsapp-groups-admin-api.ts'),
  panel: path.resolve('src/features/admin/components/admin/panels/whatsapp-groups-panel.tsx'),
  card: path.resolve('src/features/admin/components/admin/panels/whatsapp-group-card.tsx'),
  modal: path.resolve('src/features/admin/components/admin/panels/whatsapp-group-create-modal.tsx'),
  contract: path.resolve('src/features/whatsapp-groups/contract.ts'),
  constants: path.resolve('src/features/whatsapp-groups/constants.ts'),
  formatting: path.resolve('src/features/whatsapp-groups/services/whatsapp-group-formatting.ts'),
  adminView: path.resolve('src/features/admin/components/admin-view.tsx'),
};

const sources = Object.fromEntries(
  Object.entries(paths).map(([k, p]) => [k, fs.readFileSync(p, 'utf8')]),
);
const arJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/ar.json'), 'utf8'));
const enJson = JSON.parse(fs.readFileSync(path.resolve('src/messages/en.json'), 'utf8'));

// -----------------------------------------------------------------------------
// Gate 1: Independent Non-Financial Admin Sector & RBAC Isolation
// -----------------------------------------------------------------------------
const sectorIds = ADMIN_SECTORS.map((s) => s.id);
assert.ok(sectorIds.includes('whatsapp_groups'), 'ADMIN_SECTORS must include whatsapp_groups');
assert.ok(sectorIds.includes('delegates'), 'delegates sector must remain intact');
assert.ok(sectorIds.includes('wallet'), 'wallet sector must remain intact');

const delegatesAssistant = { id: 'assistant-delegates-only', role: 'ADMIN', admin_rank: 'ASSISTANT_ADMIN', allowed_sectors: ['delegates', 'wallet'] };
assert.equal(hasAdminSectorAccess(delegatesAssistant, 'delegates'), true);
assert.equal(hasAdminSectorAccess(delegatesAssistant, 'whatsapp_groups'), false);
const waAssistant = { id: 'assistant-wa-only', role: 'ADMIN', admin_rank: 'ASSISTANT_ADMIN', allowed_sectors: ['whatsapp_groups'] };
assert.deepEqual(getAdminAllowedSectors(waAssistant), ['whatsapp_groups']);
assert.equal(hasAdminSectorAccess(waAssistant, 'whatsapp_groups'), true);
assert.equal(hasAdminSectorAccess(waAssistant, 'wallet'), false);
assert.equal(hasAdminSectorAccess(waAssistant, 'delegates'), false);
assert.equal(hasAdminSectorAccess({ id: 'general-1', role: 'ADMIN', admin_rank: 'GENERAL_ADMIN' }, 'whatsapp_groups'), true);

// -----------------------------------------------------------------------------
// Gate 2: Financial Purity Audit across Stage 2 API, Panel, Contract & i18n
// -----------------------------------------------------------------------------
for (const key of ['route', 'serverService', 'serverUnlink', 'serverValidation', 'serverAnalytics', 'zoneSorting', 'adminApiClient', 'panel', 'card', 'modal', 'contract', 'constants', 'formatting'] as const) {
  assertNoForbiddenFinancialTerms(sources[key], `Stage 2 ${key}`);
}
assertNoForbiddenFinancialTerms(JSON.stringify(arJson.adminWhatsappGroups || {}), 'ar.json adminWhatsappGroups');
assertNoForbiddenFinancialTerms(JSON.stringify(enJson.adminWhatsappGroups || {}), 'en.json adminWhatsappGroups');

// -----------------------------------------------------------------------------
// Gate 3: API Security, No-Delete Rule, Active Captain Verification & Isolation
// -----------------------------------------------------------------------------
assert.match(sources.route, /export async function GET\(/);
assert.match(sources.route, /export async function POST\(/);
assert.match(sources.route, /export async function PATCH\(/);
assert.equal(/export async function DELETE\(/i.test(sources.route), false, 'DELETE handler is strictly prohibited');
assert.match(sources.serverValidation, /verifyAdminCaller\(req\)/);
assert.match(sources.serverValidation, /hasAdminSectorAccess\(admin,\s*'whatsapp_groups'\)/);
assert.match(sources.serverValidation, /jsonError\([^)]+,\s*401\)/);
assert.match(sources.serverValidation, /jsonError\([^)]+,\s*403\)/);
assert.match(sources.serverValidation, /ACCOUNT_SUSPENDED/);
assert.match(sources.serverValidation, /BANNED/);
assert.match(sources.serverValidation, /SUSPENDED/);
assert.match(sources.serverValidation, /\.eq\('role',\s*'CAPTAIN'\)/);
assert.equal(/\.in\('role'/.test(sources.serverValidation), false, 'profiles.role enum query must not pass invalid literals');
assert.match(sources.serverValidation, /'Cache-Control':\s*'no-store, private'/);
assert.match(sources.serverService, /ADMIN_NO_STORE_HEADERS/);
assert.equal(/catch\s*\(\s*err:\s*any\s*\)/.test(sources.serverService), false, 'SEC-02: server service must use catch (err: unknown)');
assert.equal(/jsonError\(\s*err\?\.message/.test(sources.serverService), false, 'SEC-02: server service must never return raw err?.message');
const missingTable503Matches = sources.serverService.match(/isMissingWhatsAppGroupTableError\((?:dupErr|insertErr|fetchErr|updateErr)\)/g) || [];
assert.equal(missingTable503Matches.length, 4, 'SEC-02: POST and PATCH must handle missing-table errors with 503');

const untouchedTables = [
  /wallet_accounts/i, /wallet_transactions/i, /captain_rider_referrals/i,
  /rider_favorite_captains/i, /captain_favorite_riders/i,
  /\.from\('profiles'\)\s*\.\s*(?:insert|update|upsert|delete)/i,
  /\.from\('whatsapp_group_time_counters'\)\s*\.\s*(?:insert|update|upsert|delete)/i,
  /\.from\('whatsapp_group_links'\)\s*\.\s*delete/i,
];
for (const pattern of untouchedTables) {
  assert.equal(pattern.test(sources.serverService), false, `Server service must never touch: ${pattern}`);
  assert.equal(pattern.test(sources.serverUnlink), false, `Server unlink must never touch: ${pattern}`);
  assert.equal(pattern.test(sources.serverValidation), false, `Server validation must never touch: ${pattern}`);
}

for (const key of ['serverService', 'serverUnlink', 'serverValidation', 'serverAnalytics', 'zoneSorting', 'adminApiClient', 'panel', 'card', 'modal', 'constants', 'formatting'] as const) {
  const lines = sources[key].split('\n').length;
  assert.ok(lines <= 250, `Stage 2 file "${key}" must remain <= 250 lines (got ${lines})`);
}

for (const key of ['panel', 'card', 'modal'] as const) {
  assert.match(sources[key], /const styles = \{[\s\S]*\} as const;/);
  assert.match(sources[key], /@\/features\/whatsapp-groups\/contract/);
  assert.equal(/className="[^"]+"/.test(sources[key]), false, `${key} must not use inline className strings`);
}

assert.match(sources.adminView, /canAccessSector\('whatsapp_groups'\)/);
assert.match(sources.adminView, /<WhatsappGroupsPanel \/>/);
assert.ok(arJson.adminTabs?.whatsappGroups, 'ar.json adminTabs.whatsappGroups missing');
assert.ok(enJson.adminTabs?.whatsappGroups, 'en.json adminTabs.whatsappGroups missing');
assert.ok(arJson.adminWhatsappGroups?.createLink, 'ar.json adminWhatsappGroups keys missing');
assert.ok(enJson.adminWhatsappGroups?.createLink, 'en.json adminWhatsappGroups keys missing');

// Gate 5: Geographic Zone Filtering & Low-Activity Sorting (Aggregate Counts Only)
const sampleZones: AdminWhatsAppGroupLinkItem[] = [
  {
    id: 'z-1', groupCode: 'WA_AMMAN_1', groupName: 'North Amman', status: 'ACTIVE',
    leaderCaptainId: 'c-1', leaderFullName: 'Leader A', leaderPhone: '0791', leaderRole: 'CAPTAIN', leaderStatus: 'ACTIVE',
    governorateId: 1, governorateName: 'عمّان', districtId: 10, districtName: 'وادي السير',
    activeMembersCount: 25, captainsCount: 10, ridersCount: 15, activeCaptainsCount: 6, activeRidersCount: 9,
    totalQualifiedSeconds: 7200, currentMonthQualifiedSeconds: 3600, qualifiedTripsCount: 12,
    createdAt: '2026-11-20T00:00:00Z', updatedAt: '2026-11-20T00:00:00Z',
  },
  {
    id: 'z-2', groupCode: 'WA_AMMAN_2', groupName: 'East Amman', status: 'ACTIVE',
    leaderCaptainId: 'c-2', leaderFullName: 'Leader B', leaderPhone: '0792', leaderRole: 'CAPTAIN', leaderStatus: 'ACTIVE',
    governorateId: 1, governorateName: 'عمّان', districtId: 11, districtName: 'ماركا',
    activeMembersCount: 4, captainsCount: 3, ridersCount: 1, activeCaptainsCount: 0, activeRidersCount: 0,
    totalQualifiedSeconds: 0, currentMonthQualifiedSeconds: 0, qualifiedTripsCount: 0,
    createdAt: '2026-11-22T00:00:00Z', updatedAt: '2026-11-22T00:00:00Z',
  },
  {
    id: 'z-3', groupCode: 'WA_IRBID_1', groupName: 'Irbid Center', status: 'ACTIVE',
    leaderCaptainId: 'c-3', leaderFullName: 'Leader C', leaderPhone: '0793', leaderRole: 'CAPTAIN', leaderStatus: 'ACTIVE',
    governorateId: 2, governorateName: 'إربد', districtId: 20, districtName: 'القصبة',
    activeMembersCount: 10, captainsCount: 4, ridersCount: 6, activeCaptainsCount: 2, activeRidersCount: 1,
    totalQualifiedSeconds: 1800, currentMonthQualifiedSeconds: 600, qualifiedTripsCount: 3,
    createdAt: '2026-11-21T00:00:00Z', updatedAt: '2026-11-21T00:00:00Z',
  },
];
const byLeastOps = filterAndSortWhatsAppGroupZones(sampleZones, {
  searchTerm: '', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL',
  activityFilter: 'ALL', sortMode: 'least_captain_ops',
});
assert.deepEqual(byLeastOps.items.map((x) => x.id), ['z-2', 'z-3', 'z-1']);
assert.equal(byLeastOps.summary.totalCaptains, 17);
assert.equal(byLeastOps.summary.totalRiders, 22);

const ammanOnly = filterAndSortWhatsAppGroupZones(sampleZones, {
  searchTerm: '', statusFilter: 'ALL', governorateFilter: '1', districtFilter: 'ALL',
  activityFilter: 'ZERO_MINUTES', sortMode: 'least_spread',
});
assert.deepEqual(ammanOnly.items.map((x) => x.id), ['z-2']);
assert.equal(ammanOnly.districtOptions.length, 2);
assert.equal(/captainNames|riderNames/i.test(sources.serverAnalytics), false, 'Never expose individual member names');
assert.match(sources.serverValidation, /fetchAllGroupLinks/);
assert.match(sources.serverValidation, /fetchAllTimeCounters/);
assert.match(sources.serverAnalytics, /fetchMonthlyCounterSeconds/);
assert.match(sources.serverAnalytics, /resolveLeaderZoneNames/);
assert.match(sources.serverService, /schemaReady/);

// Gate 6: Active Links Hardening (DEF-AL-01..07)
const patchBlock = sources.serverService.slice(sources.serverService.indexOf('export async function handlePatchAdminWhatsAppGroups'));
assert.match(patchBlock, /nextStatus === 'ACTIVE'\) return postError\([^)]*LINK_DISABLED_PERMANENTLY/, 'Disabling is permanent: PATCH must reject INACTIVE -> ACTIVE');
assert.match(patchBlock, /unchanged:\s*true/, 'DEF-AL-06: PATCH must skip redundant status writes');
assert.match(patchBlock, /status_changed:/, 'DEF-AL-06: PATCH must log admin audit trail');
assert.match(sources.serverValidation, /rank_audit_log, governorate_id, district_id/, 'DEF-AL-01: resolveLeaderMap must select rank_audit_log');
assert.match(sources.serverAnalytics, /toUpperCase\(\)\s*===\s*'ACTIVE'\s*\?\s*'ACTIVE'\s*:\s*'INACTIVE'/, 'DEF-AL-07: status normalization must fail closed');
assert.match(sources.card, /disabled=\{item\.status !== 'ACTIVE'\}/, 'DEF-AL-04: inactive links must disable copy buttons');
assert.match(sources.card, /isConfirmingDeactivate/, 'DEF-AL-03: card must support two-step pause confirmation');

const withInactive: AdminWhatsAppGroupLinkItem[] = [
  ...sampleZones,
  { ...sampleZones[1], id: 'z-paused', groupCode: 'WA_PAUSED_1', groupName: 'Paused Zone', status: 'INACTIVE', totalQualifiedSeconds: 0, activeCaptainsCount: 0, activeRidersCount: 0, activeMembersCount: 0 },
];
const activeFirst = filterAndSortWhatsAppGroupZones(withInactive, { searchTerm: '', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL', activityFilter: 'ALL', sortMode: 'least_captain_ops' });
assert.deepEqual(activeFirst.items.map((x) => x.id), ['z-2', 'z-3', 'z-1', 'z-paused'], 'DEF-AL-05: ACTIVE links must rank before INACTIVE in low-activity sort');
assert.equal(activeFirst.summary.activeGroups, 3);
assert.equal(activeFirst.summary.inactiveGroups, 1);
assert.equal(activeFirst.summary.productiveActiveGroups, 2, 'DEF-AL-02: productiveActiveGroups counts ACTIVE links with >0 qualified seconds');

// Gate 7: Qualified Time Hardening (DEF-QT-01..08)
const arUnits = { hoursUnit: 'ساعة', minutesUnit: 'دقيقة', secondsUnit: 'ثانية' };
assert.equal(formatOperationalDuration(0, arUnits), '0 دقيقة 0 ثانية');
assert.equal(formatOperationalDuration(Number.NaN, arUnits), '0 دقيقة 0 ثانية');
assert.equal(formatOperationalDuration(3665, arUnits), '1 ساعة 1 دقيقة 5 ثانية');
const withMonthOnly: AdminWhatsAppGroupLinkItem[] = [
  { ...sampleZones[0], currentMonthQualifiedSeconds: 3600, currentMonthQualifiedTrips: 5 },
  { ...sampleZones[2], totalQualifiedSeconds: 1800, currentMonthQualifiedSeconds: 0, currentMonthQualifiedTrips: 0 },
];
const monthCheck = filterAndSortWhatsAppGroupZones(withMonthOnly, { searchTerm: '', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL', activityFilter: 'ZERO_MONTH_MINUTES', sortMode: 'least_captain_ops' });
assert.deepEqual(monthCheck.items.map((x) => x.id), ['z-3'], 'DEF-QT-07: ZERO_MONTH_MINUTES isolates monthly-idle links');
const allMonthSummary = filterAndSortWhatsAppGroupZones(withMonthOnly, { searchTerm: '', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL', activityFilter: 'ALL', sortMode: 'most_minutes' }).summary;
assert.equal(allMonthSummary.currentMonthQualifiedSeconds, 3600);
assert.equal(allMonthSummary.currentMonthQualifiedTrips, 5);
for (const rx of [/monthlySchemaReady/, /activityTruncated/]) assert.match(sources.serverService, rx);
for (const rx of [/kpiMonthQualifiedSummary/, /kpiQualifiedOfTotal/, /monthlySchemaNotReady/, /ZERO_MONTH_MINUTES/]) assert.match(sources.panel, rx);

// Gate 8: Active Members Hardening (DEF-AM-01..06, Zero-Cost SC55)
const missingPairSamples: AdminWhatsAppGroupLinkItem[] = [
  sampleZones[0],
  { ...sampleZones[1], id: 'z-no-riders', captainsCount: 2, ridersCount: 0, activeMembersCount: 2 },
  { ...sampleZones[2], id: 'z-no-captains', captainsCount: 0, ridersCount: 5, activeMembersCount: 5 },
];
const missingPairView = filterAndSortWhatsAppGroupZones(missingPairSamples, { searchTerm: '', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL', activityFilter: 'MISSING_PAIR', sortMode: 'least_spread' });
assert.deepEqual(missingPairView.items.map((x) => x.id), ['z-no-riders', 'z-no-captains'], 'DEF-AM-06: MISSING_PAIR isolates groups lacking captains or riders');
assert.match(sources.serverValidation, /missingTable:\s*false,\s*truncated:/);
assert.match(sources.serverAnalytics, /uniqueActiveCaptains/);
assert.match(sources.serverAnalytics, /uniqueActiveRiders/);
assert.match(sources.serverAnalytics, /else if \(role === 'RIDER'\)/);
assert.match(sources.serverService, /!membershipsRes\.missingTable/);
assert.match(sources.serverService, /membersTruncated/);
for (const rx of [/kpiMembersOfTotal/, /kpiMembersActiveOps/, /MISSING_PAIR/]) assert.match(sources.panel, rx);

// Gate 9: Special Link Creation Hardening (DEF-CR-01..07, Zero-Cost SC55)
const createHookSrc = fs.readFileSync(path.resolve('src/features/admin/hooks/use-admin-whatsapp-group-create.ts'), 'utf8');
assert.match(sources.panel, /disabled=\{!schemaReady\}/, 'DEF-CR-02: create button must disable when schemaReady is false');
assert.match(sources.modal, /maxLength=\{120\}/, 'DEF-CR-01: groupName enforces 120-char ceiling');
assert.match(sources.modal, /maxLength=\{64\}/, 'DEF-CR-01: groupCode enforces 64-char ceiling');
assert.match(sources.modal, /onOpenChange=\{handleOpenChange\}/, 'DEF-CR-03: modal guards close during submit & resets draft');
assert.match(sources.modal, /captainHasExistingLinksWarn/, 'DEF-CR-05: modal shows non-blocking warning for captains with existing links');
assert.match(createHookSrc, /isValidWhatsAppGroupCodeFormat/, 'DEF-CR-01: create hook validates custom groupCode on client edge');
assert.match(createHookSrc, /if \(!nextOpen && submittingRef\.current\) return;/, 'DEF-CR-03: create hook blocks dismissal while submitting');
assert.match(createHookSrc, /DUPLICATE_CODE/, 'DEF-CR-06: create hook localizes structured POST errorCode');
assert.match(sources.serverService, /crypto\.randomBytes\(5\)/, 'DEF-CR-06: auto-generated code uses 40-bit entropy');
assert.match(sources.serverService, /if \(rawCode\)/, 'DEF-CR-04: skip pre-insert duplicate query on auto-generated codes');
assert.match(sources.serverAnalytics, /resolveLeaderZoneNames[\s\S]*?try \{[\s\S]*?\} catch \{/, 'DEF-CR-04: resolveLeaderZoneNames is fail-safe after INSERT');

// Gate 10: Toolbar, Arabic Search, Unassigned Zone & Card Hardening (DEF-ZB-01..06, Zero-Cost SC55)
const arabicSearchView = filterAndSortWhatsAppGroupZones(sampleZones, { searchTerm: 'عمان', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL', activityFilter: 'ALL', sortMode: 'newest' });
assert.deepEqual(arabicSearchView.items.map((x) => x.id), ['z-2', 'z-1'], 'DEF-ZB-02: Arabic search matches عمّان without diacritics');
const hamzaSearchView = filterAndSortWhatsAppGroupZones(sampleZones, { searchTerm: 'اربد', statusFilter: 'ALL', governorateFilter: 'ALL', districtFilter: 'ALL', activityFilter: 'ALL', sortMode: 'newest' });
assert.deepEqual(hamzaSearchView.items.map((x) => x.id), ['z-3'], 'DEF-ZB-02: Arabic search normalizes أ/إ/آ');
const unassignedSamples: AdminWhatsAppGroupLinkItem[] = [
  ...sampleZones,
  { ...sampleZones[1], id: 'z-unassigned', groupCode: 'WA_UNASSIGNED', governorateId: null, governorateName: '', districtId: null, districtName: '', createdAt: 'invalid-date' },
];
const unassignedView = filterAndSortWhatsAppGroupZones(unassignedSamples, { searchTerm: '', statusFilter: 'ALL', governorateFilter: 'UNASSIGNED', districtFilter: 'ALL', activityFilter: 'ALL', sortMode: 'newest' }, 'زون غير محدد');
assert.deepEqual(unassignedView.items.map((x) => x.id), ['z-unassigned'], 'DEF-ZB-01: UNASSIGNED governorate filter isolates unassigned zones');
assert.ok(unassignedView.governorateOptions.some((o) => o.id === 'UNASSIGNED'), 'DEF-ZB-01: UNASSIGNED option exposed');
assert.match(sources.card, /dir="ltr"/, 'DEF-ZB-04: sharePath and code render LTR inside RTL cards');
assert.match(sources.card, /disabledPermanentNote/, 'Disabled links show a permanent-disable note and no re-enable button');
assert.equal(/t\('activateBtn'\)/.test(sources.card), false, 'Card must not offer re-enabling a disabled link');
assert.match(sources.panel, /disabled=\{!canResetFilters\}/, 'DEF-ZB-05: reset button disables when no filter or non-default sort is active');
assert.match(sources.panel, /emptyFilteredDesc/, 'DEF-ZB-05: filtered empty state distinguishes filter mismatch from zero groups');
assert.match(sources.serverService, /UNLINK_OWNER/); assert.match(sources.serverService, /OWNER_UNLINKED/);
assert.match(sources.serverUnlink, /admin_unlink_whatsapp_group_owner/); assert.match(sources.serverUnlink, /from\('user_notifications'\)/);
assert.equal(/onUnlinkOwner|unlinkOwnerBtn|codeLabel/.test(sources.card), false, 'Card must not show the unlink button or the group code (token)');
assert.deepEqual(Object.keys(arJson.adminWhatsappGroups || {}).sort(), Object.keys(enJson.adminWhatsappGroups || {}).sort());
console.log('CMD-STAGE-02 admin sector, RBAC, purity, no-delete, unlink, zone-analytics & UI contract gates passed');

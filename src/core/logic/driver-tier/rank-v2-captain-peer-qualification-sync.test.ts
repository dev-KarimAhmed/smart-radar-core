import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isCaptainPeerLinkingUiEnabled,
  isCaptainGroupConsentActionType,
  mapCaptainConsentRecordsToLegalDeclarations,
  mergeLegalDeclarationsWithCloudConsents,
} from '@/features/account/services/captain-consent-log-adapter';
import type { CaptainLegalConsentRecord } from '@/features/referral/contract';
import type { LegalDeclarationRecord } from '@/features/account/services/legal-log-service';

const ROOT = process.cwd();

test('V2.41 Test 1: Feature flag is strictly OFF by default & cloud consent mapper/merger work cleanly', () => {
  assert.equal(isCaptainPeerLinkingUiEnabled(undefined), false);
  assert.equal(isCaptainPeerLinkingUiEnabled(''), false);
  assert.equal(isCaptainPeerLinkingUiEnabled('false'), false);
  assert.equal(isCaptainPeerLinkingUiEnabled('true'), true);
  assert.equal(isCaptainPeerLinkingUiEnabled(' TRUE '), true);

  assert.equal(isCaptainGroupConsentActionType('CAPTAIN_GROUP_JOIN_CONSENT_GRANTED'), true);
  assert.equal(isCaptainGroupConsentActionType('CAPTAIN_GROUP_LEFT_OR_SWITCHED'), true);
  assert.equal(isCaptainGroupConsentActionType('NEW_ACCOUNT'), false);

  const cloudRows: CaptainLegalConsentRecord[] = [
    {
      id: 'uuid-1',
      deed_id: 'DEC-C2C-20261221-AB12CD',
      captain_id: 'cap-1',
      captain_serial_id: 'C-1001',
      consent_type: 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED',
      consent_version: 'V1.0',
      parent_captain_id: 'cap-parent',
      declaration_text_ar: 'نص عربي للموافقة',
      declaration_text_en: 'English join consent text',
      verification_method: 'EXPLICIT_IN_APP_CONSENT',
      recorded_at: '2026-12-21T10:00:00.000Z',
    },
    {
      id: 'uuid-2',
      deed_id: 'DEC-C2C-20261221-EF34GH',
      captain_id: 'cap-1',
      captain_serial_id: 'C-1001',
      consent_type: 'CAPTAIN_GROUP_LEFT_OR_SWITCHED',
      consent_version: 'V1.0',
      parent_captain_id: null,
      declaration_text_ar: 'نص عربي للانسحاب',
      declaration_text_en: 'English withdrawal text',
      verification_method: 'EXPLICIT_IN_APP_CONSENT',
      recorded_at: '2026-12-21T12:00:00.000Z',
    },
  ];

  const mappedAr = mapCaptainConsentRecordsToLegalDeclarations(cloudRows, true);
  assert.equal(mappedAr.length, 2);
  assert.equal(mappedAr[0]?.id, 'DEC-C2C-20261221-AB12CD');
  assert.equal(mappedAr[0]?.declarationText, 'نص عربي للموافقة');
  assert.equal(mappedAr[0]?.actionLabel, 'موافقة انضمام لمجموعة كباتن إعلانية');
  assert.equal(mappedAr[1]?.actionLabel, 'إقرار انسحاب أو انتقال من مجموعة كباتن إعلانية');

  const mappedEn = mapCaptainConsentRecordsToLegalDeclarations(cloudRows, false);
  assert.equal(mappedEn[0]?.declarationText, 'English join consent text');
  assert.equal(mappedEn[0]?.actionLabel, 'Captain Advertising Group Join Consent');
  assert.equal(mappedEn[1]?.actionLabel, 'Captain Advertising Group Leave / Switch Deed');

  const helpersSrc = fs.readFileSync(
    path.join(ROOT, 'src/features/account/components/history-tab/legal/legal-declarations-helpers.ts'),
    'utf8',
  );
  assert.match(helpersSrc, /CAPTAIN_GROUP_JOIN_CONSENT_GRANTED/);
  assert.match(helpersSrc, /CAPTAIN_GROUP_LEFT_OR_SWITCHED/);

  const localItems: LegalDeclarationRecord[] = [
    {
      id: 'DEC-20261220-1001',
      userId: 'cap-1',
      userSerialId: 'C-1001',
      actionType: 'NEW_ACCOUNT',
      actionLabel: 'تسجيل حساب جديد',
      declarationText: 'local',
      timestamp: Date.parse('2026-12-20T08:00:00.000Z'),
      preciseTime: '08:00:00.000 — 2026/12/20',
      status: 'VERIFIED',
    },
    // Duplicate ID with cloud deed — cloud record must win
    {
      id: 'DEC-C2C-20261221-AB12CD',
      userId: 'cap-1',
      userSerialId: 'C-1001',
      actionType: 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED',
      actionLabel: 'stale-local',
      declarationText: 'stale',
      timestamp: 1,
      preciseTime: 'stale',
      status: 'CONFIRMED',
    },
  ];

  const merged = mergeLegalDeclarationsWithCloudConsents(localItems, mappedAr);
  assert.equal(merged.length, 3);
  assert.equal(merged[0]?.id, 'DEC-C2C-20261221-EF34GH');
  assert.equal(merged[1]?.id, 'DEC-C2C-20261221-AB12CD');
  assert.equal(merged[1]?.declarationText, 'نص عربي للموافقة');
  assert.equal(merged[2]?.id, 'DEC-20261220-1001');
});

test('V2.41 Test 2: Migration #13 enforces monotonic qualification sync with zero ride_requests trigger & strict security', () => {
  const migPath = path.join(ROOT, 'supabase/migrations/20261221050000_restructuring_captain_peer_qualification_rpc.sql');
  const sql = fs.readFileSync(migPath, 'utf8');
  const lines = sql.split('\n').length;
  assert.ok(lines <= 250, `Migration #13 exceeds 250 lines (${lines})`);
  assert.doesNotMatch(sql, /\bDROP\s+(TABLE|COLUMN)\b/i);
  assert.doesNotMatch(sql, /\bCREATE\s+TRIGGER\b/i, 'Migration #13 MUST NOT create any trigger on ride_requests or elsewhere');
  assert.doesNotMatch(sql, /firebase|firestore/i);
  assert.doesNotMatch(sql, /ad_nucleus|ad-core|نواة إعلانية/i);

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.sync_captain_peer_qualification_stage\(/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.sync_captain_peer_qualification_stage\(uuid\) FROM PUBLIC, anon;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.sync_captain_peer_qualification_stage\(uuid\) TO authenticated, service_role;/);
  assert.match(sql, /unauthorized_captain_target/);
  assert.match(sql, /captain_activity_period_counters/);
  assert.match(sql, /captain_ad_fingerprints/);
  assert.match(sql, /captain_rider_referrals/);
  assert.match(sql, /\(v_pos_ratings \+ 2\.4\) \/ \(v_total_ratings \+ 3\.0\)/);
  assert.match(sql, /v_bayesian >= 0\.65/);
  assert.match(sql, /'BRONZE_QUALIFIED'/);
  assert.match(sql, /'ACTIVE'/);
  assert.match(sql, /'affects_inviter_rank',\s*false/);
  assert.match(sql, /'penalty_applied',\s*0/);
});

test('V2.41 Test 3: Feature boundary hygiene, Protocol 14 line caps (<=250), & index.ts barrel isolation (3 lines)', () => {
  const historyDecl = fs.readFileSync(
    path.join(ROOT, 'src/features/account/components/history-tab/history-legal-declarations.tsx'),
    'utf8',
  );
  assert.match(historyDecl, /from '@\/features\/referral\/contract'/);
  assert.doesNotMatch(historyDecl, /from '@\/features\/referral\/services\//);
  assert.match(historyDecl, /isCaptainPeerLinkingUiEnabled\(\)/);

  const boundedFiles = [
    'src/features/account/services/captain-consent-log-adapter.ts',
    'src/features/account/components/history-tab/history-legal-declarations.tsx',
    'src/features/account/components/history-tab/legal/legal-declarations-helpers.ts',
    'src/features/account/components/history-tab/legal/legal-declaration-card.tsx',
    'src/features/referral/services/captain-peer-linking.ts',
    'src/features/referral/contract.ts',
    'src/core/logic/driver-tier/rank-v2-captain-peer-qualification-sync.test.ts',
  ];
  for (const rel of boundedFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const count = content.split('\n').length;
    assert.ok(count <= 250, `${rel} exceeds 250 lines (${count})`);
    if (!rel.endsWith('.test.ts')) {
      assert.doesNotMatch(content, /from\s+['"]firebase|firebase\/|@firebase|firestore/i);
    }
  }

  const barrelLines = fs.readFileSync(path.join(ROOT, 'src/core/logic/driver-tier/index.ts'), 'utf8').trim().split('\n').length;
  assert.equal(barrelLines, 3);
});

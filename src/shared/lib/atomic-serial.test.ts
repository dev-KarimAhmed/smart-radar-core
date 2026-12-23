import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  OFFICIAL_ATOMIC_SERIAL_PREFIXES,
  buildSafeFallbackSerial,
  resolveInviteCaptainIdentifier,
  resolveOfficialSerialPrefix,
} from './atomic-serial';

test('1. Official atomic serial prefixes strictly match backend migration 20261215120000', () => {
  assert.equal(OFFICIAL_ATOMIC_SERIAL_PREFIXES.CAPTAIN, 'C-');
  assert.equal(OFFICIAL_ATOMIC_SERIAL_PREFIXES.DRIVER, 'C-');
  assert.equal(OFFICIAL_ATOMIC_SERIAL_PREFIXES.RIDER, 'R-');
  assert.equal(OFFICIAL_ATOMIC_SERIAL_PREFIXES.ADVERTISER, 'A-');
  assert.equal(OFFICIAL_ATOMIC_SERIAL_PREFIXES.DELEGATE, 'D-');
  assert.equal(OFFICIAL_ATOMIC_SERIAL_PREFIXES.ADMIN, 'S-');

  assert.equal(resolveOfficialSerialPrefix('driver'), 'C-');
  assert.equal(resolveOfficialSerialPrefix('CAPTAIN'), 'C-');
  assert.equal(resolveOfficialSerialPrefix('delegate'), 'D-');
  assert.equal(resolveOfficialSerialPrefix('advertiser'), 'A-');
  assert.equal(resolveOfficialSerialPrefix('admin'), 'S-');
  assert.equal(resolveOfficialSerialPrefix('rider'), 'R-');
  assert.equal(resolveOfficialSerialPrefix('unknown'), 'R-');
});

test('2. buildSafeFallbackSerial uses non-colliding official role prefixes (no D- for captain, no U-)', () => {
  assert.equal(buildSafeFallbackSerial('driver', 'ab12cd34-5678'), 'C-AB12CD');
  assert.equal(buildSafeFallbackSerial('CAPTAIN', '99ff0011'), 'C-99FF00');
  assert.equal(buildSafeFallbackSerial('delegate', 'de45ef67'), 'D-DE45EF');
  assert.equal(buildSafeFallbackSerial('rider', '12345678'), 'R-123456');
  assert.equal(buildSafeFallbackSerial('advertiser', 'aa11bb22'), 'A-AA11BB');
});

test('3. resolveInviteCaptainIdentifier blocks broken ?ref=CAPTAIN links and prefers serial_id', () => {
  assert.equal(resolveInviteCaptainIdentifier('C-1042', 'uuid-1234'), 'C-1042');
  assert.equal(resolveInviteCaptainIdentifier('  ', 'uuid-1234'), 'uuid-1234');
  assert.equal(resolveInviteCaptainIdentifier('CAPTAIN', 'uuid-1234'), 'uuid-1234');
  assert.equal(resolveInviteCaptainIdentifier('CAPTAIN', null), null);
  assert.equal(resolveInviteCaptainIdentifier(undefined, ''), null);
});

test('4. Protocol 14 line limit (<= 120) and zero demo prefix drift check', () => {
  const selfPath = path.resolve(process.cwd(), 'src/shared/lib/atomic-serial.ts');
  const lines = fs.readFileSync(selfPath, 'utf8').trimEnd().split('\n').length;
  assert.ok(lines <= 120, `atomic-serial.ts must stay <= 120 lines (actual: ${lines})`);

  const demoPath = path.resolve(process.cwd(), 'src/features/auth/components/steps/role-step-demo-users.ts');
  const demoSrc = fs.readFileSync(demoPath, 'utf8');
  assert.equal(demoSrc.includes("serial_id: 'P-1001'"), false);
  assert.equal(demoSrc.includes("serial_id: 'M-1001'"), false);
  assert.ok(demoSrc.includes("serial_id: 'R-1001'"));
  assert.ok(demoSrc.includes("serial_id: 'C-1001'"));
  assert.ok(demoSrc.includes("serial_id: 'D-1001'"));
});

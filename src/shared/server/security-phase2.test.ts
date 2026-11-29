import assert from 'node:assert/strict';
import { validatePasswordStrength } from '../utils/password-policy';
import {
  mapSupabaseAuthError,
  validatePhoneAndPassword,
} from '../../features/auth/services/supabase-auth-logic';
import { validateRegistrationInput } from '../../app/api/auth/register/register-validation';
import { resolveAppOrigin } from '../../server/api/password-reset/password-reset-config';
import { handleTestResend } from '../../server/api/password-reset/password-reset-complete-handlers';
import { handlePasswordResetRequest } from '../../server/api/password-reset/password-reset-request-handler';
import { POST as translatePost } from '../../app/api/translate/route';
import { GET as purgeCronGet } from '../../app/api/cron/purge-72h/route';
import { GET as weeklyDigestGet } from '../../app/api/cron/weekly-digest/route';
import { GET as captainAdsGet } from '../../app/api/captain/ads/route';
import { POST as packageActivatePost } from '../../app/api/captain/package/activate/route';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function run() {
  // 1. F-009 / F-002: Password strength enforcement
  assert.equal(validatePasswordStrength('123456').ok, false);
  assert.equal(validatePasswordStrength('12345678').ok, false);
  assert.equal(validatePasswordStrength('password').ok, false);
  assert.equal(validatePasswordStrength('bynkcom123').ok, false);
  assert.equal(validatePasswordStrength('aaaaaaaa').ok, false);
  assert.equal(validatePasswordStrength('abcdefgh').ok, false);
  assert.equal(validatePasswordStrength('BynkRider@26').ok, true);
  assert.equal(validatePasswordStrength('safe long passphrase').ok, true);

  assert.equal(validatePasswordStrength('AdminBynk#2026!!', { isAdmin: true }).ok, true);
  assert.equal(validatePasswordStrength('BynkRider@26', { isAdmin: true }).ok, false);
  assert.equal(validatePasswordStrength('Short1!ab', { isAdmin: true }).ok, false);
  assert.equal(validatePasswordStrength('onlylettersadminpass', { isAdmin: true }).ok, false);

  // 2. Login compatibility vs sign-up strength
  assert.equal(validatePhoneAndPassword('+962790000000', '123456').ok, true);
  assert.equal(
    validatePhoneAndPassword('+962790000000', '123456', { enforceStrongPassword: true }).ok,
    false
  );
  assert.equal(
    validatePhoneAndPassword('+962790000000', 'BynkRider@26', { enforceStrongPassword: true }).ok,
    true
  );

  // 3. F-032: Strict public registration role allowlist & strong password
  for (const forbiddenRole of ['ADMIN', 'OWNER', 'DELEGATE', 'SUPERVISOR']) {
    const out = validateRegistrationInput({
      phone: '+962791112233',
      password: 'BynkRider@26',
      fullName: 'أحمد محمود السالم',
      email: 'user@example.com',
      role: forbiddenRole,
    });
    assert.ok(out.error, `Role ${forbiddenRole} must be rejected during registration`);
  }

  const weakReg = validateRegistrationInput({
    phone: '+962791112233',
    password: 'password',
    fullName: 'أحمد محمود السالم',
    email: 'user@example.com',
    role: 'RIDER',
  });
  assert.ok(weakReg.error, 'Weak password must be rejected during registration');

  const validReg = validateRegistrationInput({
    phone: '+962791112233',
    password: 'BynkRider@26',
    fullName: 'أحمد محمود السالم',
    email: 'user@example.com',
    role: 'RIDER',
  });
  assert.equal(validReg.error, undefined);
  assert.equal(validReg.input?.role, 'RIDER');

  // 4. F-005 / F-008: Zero internal role disclosure on role_mismatch
  const adminMismatchMsg = mapSupabaseAuthError({ message: 'role_mismatch:ADMIN:RIDER' });
  assert.equal(adminMismatchMsg, 'رقم الهاتف أو كلمة المرور غير صحيحة.');
  assert.equal(adminMismatchMsg.includes('/admin'), false);

  // 5. F-012: Host / Origin poisoning blocked in password-reset link generation
  const spoofedOrigin = resolveAppOrigin({
    headers: {
      origin: 'https://evil-attacker.test',
      'x-forwarded-host': 'evil-attacker.test',
      host: 'evil-attacker.test',
    },
  } as any);
  assert.equal(spoofedOrigin.includes('evil-attacker.test'), false);

  const trustedOrigin = resolveAppOrigin({
    headers: {
      origin: 'https://bynkcom.com',
      host: 'bynkcom.com',
    },
  } as any);
  assert.equal(trustedOrigin, 'https://bynkcom.com');

  // 6. F-012: Unauthenticated POST /api/password-reset/test-resend rejected
  const unauthResendRes = createMockRes();
  await handleTestResend(
    { headers: {}, body: { to: 'victim@example.com' } } as any,
    unauthResendRes
  );
  assert.ok([401, 503].includes(unauthResendRes.statusCode));

  // 7. F-012: Password reset request cooldown triggers 429 cleanly
  const envUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const envKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = envUrl || 'https://dummy.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = envKey || 'dummy-service-key';
  try {
    const reqArgs = {
      headers: { 'x-real-ip': '203.0.113.77' },
      socket: { remoteAddress: '203.0.113.77' },
      body: { phone: '+962799998877', email: 'test-phase2@example.com' },
    } as any;
    const firstResetRes = createMockRes();
    await handlePasswordResetRequest(reqArgs, firstResetRes);
    const secondResetRes = createMockRes();
    await handlePasswordResetRequest(reqArgs, secondResetRes);
    assert.equal(secondResetRes.statusCode, 429);
    assert.ok(secondResetRes.headers['retry-after']);
  } finally {
    process.env.NEXT_PUBLIC_SUPABASE_URL = envUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = envKey;
  }

  // 8. F-029: Translation bounds and rate limits
  const longRes = await translatePost(
    new Request('http://127.0.0.1:3000/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-real-ip': '203.0.113.91' },
      body: JSON.stringify({ text: 'a'.repeat(501), targetLang: 'en' }),
    })
  );
  assert.equal(longRes.status, 400);

  const bigBatchRes = await translatePost(
    new Request('http://127.0.0.1:3000/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-real-ip': '203.0.113.92' },
      body: JSON.stringify({ texts: Array.from({ length: 16 }, (_, i) => `msg ${i}`), targetLang: 'en' }),
    })
  );
  assert.equal(bigBatchRes.status, 400);

  // 9. F-013 / F-033 / F-022: Unauthenticated cron & captain ads & package activate rejected
  const purgeUnauth = await purgeCronGet(new Request('http://127.0.0.1:3000/api/cron/purge-72h') as any);
  assert.equal(purgeUnauth.status, 401);

  const digestUnauth = await weeklyDigestGet(new Request('http://127.0.0.1:3000/api/cron/weekly-digest') as any);
  assert.equal(digestUnauth.status, 401);

  const adsUnauth = await captainAdsGet(
    new Request('http://127.0.0.1:3000/api/captain/ads?captainId=70b4a26f-10ac-4888-8df6-c3a5ad824b8a')
  );
  assert.equal(adsUnauth.status, 401);

  const pkgUnauth = await packageActivatePost(
    new Request('http://127.0.0.1:3000/api/captain/package/activate', { method: 'POST' })
  );
  assert.equal(pkgUnauth.status, 401);

  console.log('security-phase2.test.ts passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

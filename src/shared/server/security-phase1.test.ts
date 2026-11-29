import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://example.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'service-role-key';

async function runTests() {
  const { POST: heartbeatPost } = await import('@/app/api/auth/session/heartbeat/route');
  const { POST: logoutPost } = await import('@/app/api/auth/logout/route');
  const { POST: activateContractPost } = await import('@/app/api/captain/contract/activate/route');
  const { validateRoleAndStatus } = await import('@/app/api/auth/login/login-profile-checks');
  const { verifyAdminCaller } = await import('@/lib/admin-auth-verifier');

  // 1. Heartbeat & Logout must reject unauthenticated callers (F-027, F-028)
  const hbUnauthRes = await heartbeatPost(
    new Request('http://localhost:3000/api/auth/session/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '00000000-0000-4000-8000-000000000001', deviceId: 'dev-1' }),
    }),
  );
  assert.equal(hbUnauthRes.status, 401);

  const logoutUnauthRes = await logoutPost(
    new Request('http://localhost:3000/api/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '00000000-0000-4000-8000-000000000001', deviceId: 'dev-1' }),
    }),
  );
  assert.equal(logoutUnauthRes.status, 401);

  // 2. Captain contract activation must require auth & CAPTAIN/DRIVER role (F-024)
  const contractUnauthRes = await activateContractPost(
    new Request('http://localhost:3000/api/captain/contract/activate', { method: 'POST' }),
  );
  assert.equal(contractUnauthRes.status, 401);

  const activateSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/app/api/captain/contract/activate/route.ts'),
    'utf8',
  );
  assert.match(activateSrc, /callerRole !== 'CAPTAIN' && callerRole !== 'DRIVER'/);
  assert.match(activateSrc, /profileRole !== 'CAPTAIN' && profileRole !== 'DRIVER'/);

  // 3. F-030: Role checks must ignore client-editable user_metadata.role
  const spoofedRes = validateRoleAndStatus({
    profile: { role: 'RIDER', status: 'ACTIVE' },
    user: { id: 'u1', user_metadata: { role: 'ADMIN' } } as any,
    expectedRole: 'ADMIN',
  });
  assert.equal(spoofedRes.ok, false);
  assert.equal(spoofedRes.status, 401);
  assert.equal(String(spoofedRes.error || '').includes('role_mismatch'), false);

  const missingProfileRoleRes = validateRoleAndStatus({
    profile: null,
    user: { id: 'u2', user_metadata: { role: 'ADMIN' } } as any,
    expectedRole: 'ADMIN',
  });
  assert.equal(missingProfileRoleRes.ok, false);
  assert.equal(missingProfileRoleRes.status, 401);
  assert.equal(String(missingProfileRoleRes.error || '').includes('role_mismatch'), false);

  // 4. F-030: verifyAdminCaller in production rejects forged unsigned JWT & bare UUID
  const prevEnv = process.env.NODE_ENV;
  (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
  try {
    const forgedJwt = [
      Buffer.from('{"alg":"none"}').toString('base64url'),
      Buffer.from('{"sub":"70b4a26f-10ac-4888-8df6-c3a5ad824b8a","user_metadata":{"role":"ADMIN"}}').toString('base64url'),
      'forged',
    ].join('.');
    const forgedResult = await verifyAdminCaller(
      new Request('http://localhost:3000/api/admin/kpis', {
        headers: { Authorization: `Bearer ${forgedJwt}` },
      }),
    );
    assert.equal(forgedResult, null);

    const bareUuidResult = await verifyAdminCaller(
      new Request('http://localhost:3000/api/admin/kpis', {
        headers: { 'x-admin-id': '70b4a26f-10ac-4888-8df6-c3a5ad824b8a' },
      }),
    );
    assert.equal(bareUuidResult, null);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
  }

  // 5. Express legacy admin/ops routes enforce requireRole and remove tsk-sim bypass
  const opsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/api/legacy-ops-router.ts'), 'utf8');
  assert.equal((opsSrc.match(/requireRole\(req,\s*\['ADMIN',\s*'OWNER'\]\)/g) || []).length, 4);

  const delSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/api/legacy-delegate-router.ts'), 'utf8');
  assert.equal(delSrc.includes('tsk-sim'), false);

  // 6. Storage & profiles RLS migrations exist
  const storageMig = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261129120000_storage_upload_hardening.sql'),
    'utf8',
  );
  assert.match(storageMig, /allowed_mime_types/);

  const profilesMig = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261129130000_profiles_role_rls_hardening.sql'),
    'utf8',
  );
  assert.match(profilesMig, /protect_profiles_privileged_columns/);
  assert.match(profilesMig, /protect_captain_profiles_verification/);

  console.log('Phase 1 security remediation tests (F-024, F-025/027/028, F-015, F-016, F-030, Express auth) passed!');
}

void runTests();

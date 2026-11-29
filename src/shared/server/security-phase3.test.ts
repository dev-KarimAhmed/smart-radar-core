import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import nextConfig from '../../../next.config.js';
import { POST as loginPost } from '../../app/api/auth/login/route';

async function run() {
  // 1. F-017 & F-019: Next config sets poweredByHeader: false and security headers
  assert.equal((nextConfig as any).poweredByHeader, false);
  const headersFn = (nextConfig as any).headers;
  assert.equal(typeof headersFn, 'function');
  const rules = await headersFn();
  assert.ok(Array.isArray(rules) && rules.length > 0);
  const headerMap = new Map<string, string>(
    rules[0].headers.map((h: { key: string; value: string }) => [h.key.toLowerCase(), h.value])
  );
  assert.equal(headerMap.get('x-content-type-options'), 'nosniff');
  assert.equal(headerMap.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(headerMap.get('x-frame-options'));
  assert.ok(headerMap.get('permissions-policy'));
  assert.ok(headerMap.get('content-security-policy'));

  // 2. F-018 & F-019: server.ts disables x-powered-by and returns minimal health
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSrc, /app\.disable\('x-powered-by'\)/);
  assert.match(serverSrc, /res\.json\(\{\s*status:\s*'healthy'\s*\}\)/);
  assert.equal(serverSrc.includes('Sovereign Radar Core'), false);

  // 3. F-021: Public routes do not echo raw DB error.message
  const publicRoutes = [
    'src/app/api/auth/register/route.ts',
    'src/app/api/auth/resend-confirmation/route.ts',
    'src/app/api/auth/verify-code/route.ts',
    'src/app/api/captain/contract/activate/route.ts',
    'src/app/api/captain/package/activate/route.ts',
    'src/app/api/rider/contract/route.ts',
    'src/app/api/early-launch-ads/register/route.ts',
    'src/app/api/early-launch-ads/visit/route.ts',
    'src/app/api/cron/purge-72h/route.ts',
    'src/app/api/cron/weekly-digest/route.ts',
  ];
  for (const relPath of publicRoutes) {
    const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
    assert.equal(
      /error:\s*(err|error|e|createErr)\??\.message/.test(src),
      false,
      `${relPath} must not echo raw exception message`
    );
  }

  // 4. F-031: Client cache purge cleans ad/captain/mock session keys
  const cacheSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/auth/auth-types-cache.ts'),
    'utf8'
  );
  assert.match(cacheSrc, /cached_captain_ads_/);
  assert.match(cacheSrc, /radar_preferred_captain_/);

  // 5. F-004: Admin login enforces stricter 5-attempt threshold (including invalid-length attempts)
  const adminProbePhone = '+962798887766';
  for (let i = 0; i < 5; i++) {
    const r = await loginPost(
      new Request('http://127.0.0.1:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-real-ip': '203.0.113.150' },
        body: JSON.stringify({
          phone: adminProbePhone,
          password: 'short',
          expectedRole: 'ADMIN',
        }),
      })
    );
    assert.equal(r.status, 401);
  }
  const blocked = await loginPost(
    new Request('http://127.0.0.1:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-real-ip': '203.0.113.150' },
      body: JSON.stringify({
        phone: adminProbePhone,
        password: 'ValidLongPassword123',
        expectedRole: 'ADMIN',
      }),
    })
  );
  assert.equal(blocked.status, 429);

  console.log('security-phase3.test.ts passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { verifySingleSession, claimActiveSession, clearActiveSession } from './login-session-guard';
import { extractJwtSessionId, isSessionSuperseded } from '@/shared/server/auth-guard/auth-guard-session';
import { isTransientAuthNetworkError } from '@/shared/server/auth-guard/auth-guard-verifier';

async function runTests() {
  const mockAdminClient = {
    auth: {
      admin: {
        getUserById: async (id: string) => {
          if (id === 'user-meta-active') {
            return {
              data: {
                user: {
                  user_metadata: {
                    active_device_id: 'device-laptop',
                    last_seen_at: new Date().toISOString(),
                  },
                },
              },
            };
          }
          return { data: { user: { user_metadata: {} } } };
        },
        updateUserById: async () => ({ data: { user: {} }, error: null }),
      },
    },
    rpc: async (func: string) => {
      // Mock RPC not found to test fallback CAS
      return { data: null, error: { message: 'function not found' } };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null }),
        }),
      }),
      update: () => ({
        eq: () => ({
          or: () => ({
            select: async () => [{ id: 'mock' }],
          }),
        }),
      }),
    }),
  } as any;

  // Test 1: No active session -> allowed
  const res1 = await verifySingleSession({
    adminClient: mockAdminClient,
    userId: 'user-clean',
    incomingDeviceId: 'device-mobile',
    profileActiveDeviceId: null,
  });
  assert.equal(res1.allowed, true);

  // Test 2: Same device ID -> allowed
  const res2 = await verifySingleSession({
    adminClient: mockAdminClient,
    userId: 'user-existing',
    incomingDeviceId: 'device-laptop',
    profileActiveDeviceId: 'device-laptop',
    profileLastSeenAt: new Date().toISOString(),
  });
  assert.equal(res2.allowed, true);

  // Test 3: Different device ID with active session within 24h -> blocked with account_in_use
  const res3 = await verifySingleSession({
    adminClient: mockAdminClient,
    userId: 'user-existing',
    incomingDeviceId: 'device-mobile',
    profileActiveDeviceId: 'device-laptop',
    profileLastSeenAt: new Date().toISOString(),
  });
  assert.equal(res3.allowed, false);
  assert.equal(res3.code, 'account_in_use');

  // Test 4: Different device ID but abandoned > 24 hours -> allowed
  const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  const res4 = await verifySingleSession({
    adminClient: mockAdminClient,
    userId: 'user-abandoned',
    incomingDeviceId: 'device-mobile',
    profileActiveDeviceId: 'device-laptop',
    profileLastSeenAt: yesterday,
  });
  assert.equal(res4.allowed, true);

  // Test 5: Profile column null/missing but active in user_metadata -> blocked with account_in_use
  const res5 = await verifySingleSession({
    adminClient: mockAdminClient,
    userId: 'user-meta-active',
    incomingDeviceId: 'device-mobile',
    profileActiveDeviceId: null,
  });
  assert.equal(res5.allowed, false);
  assert.equal(res5.code, 'account_in_use');

  // Test 6: Same-second concurrent claim race condition (Atomic CAS)
  // Device 1 (Laptop) claims first
  const claimLaptop = await claimActiveSession({
    adminClient: mockAdminClient,
    userId: 'user-race-condition',
    deviceId: 'device-laptop-winner',
  });
  assert.equal(claimLaptop.success, true);

  // Device 2 (Mobile) attempts to claim at the exact same second
  const claimMobile = await claimActiveSession({
    adminClient: mockAdminClient,
    userId: 'user-race-condition',
    deviceId: 'device-mobile-loser',
  });
  assert.equal(claimMobile.success, false);
  assert.equal(claimMobile.conflict, true);

  // Verification immediately rejects Device 2
  const verifyMobile = await verifySingleSession({
    adminClient: mockAdminClient,
    userId: 'user-race-condition',
    incomingDeviceId: 'device-mobile-loser',
  });
  assert.equal(verifyMobile.allowed, false);

  // Test 7: Clear session on logout releases lock
  await clearActiveSession({
    adminClient: mockAdminClient,
    userId: 'user-race-condition',
    deviceId: 'device-laptop-winner',
  });

  const claimAfterLogout = await claimActiveSession({
    adminClient: mockAdminClient,
    userId: 'user-race-condition',
    deviceId: 'device-mobile-now-allowed',
  });
  assert.equal(claimAfterLogout.success, true);

  // Test 8: Force takeover allows immediate claim & updates active_session_id
  let capturedMeta: Record<string, unknown> = {};
  const trackingAdminClient = {
    ...mockAdminClient,
    auth: {
      admin: {
        ...mockAdminClient.auth.admin,
        updateUserById: async (_id: string, payload: { user_metadata: Record<string, unknown> }) => {
          capturedMeta = payload.user_metadata;
          return { data: { user: {} }, error: null };
        },
      },
    },
  } as any;

  const forceClaim = await claimActiveSession({
    adminClient: trackingAdminClient,
    userId: 'user-race-condition',
    deviceId: 'device-mobile-forced',
    force: true,
    sessionId: 'sess-new-takeover-999',
  });
  assert.equal(forceClaim.success, true);
  assert.equal(capturedMeta.active_session_id, 'sess-new-takeover-999');

  // Test 9: Old JWT session_id is rejected once active_session_id changes
  const makeFakeJwt = (sid: string) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'user-1', session_id: sid })).toString('base64url');
    return `${header}.${payload}.sig`;
  };
  const oldSid = extractJwtSessionId(makeFakeJwt('sess-old-111'));
  const newSid = extractJwtSessionId(makeFakeJwt('sess-new-takeover-999'));
  assert.equal(oldSid, 'sess-old-111');
  assert.equal(isSessionSuperseded({ user_metadata: capturedMeta }, oldSid), true);
  assert.equal(isSessionSuperseded({ user_metadata: capturedMeta }, newSid), false);

  await clearActiveSession({
    adminClient: trackingAdminClient,
    userId: 'user-race-condition',
  });
  assert.equal(capturedMeta.active_session_id, null);

  // Test 10: RPC CAS success still syncs active_session_id in user_metadata (prevents heartbeat 401 kickout)
  let rpcCapturedMeta: Record<string, unknown> = {};
  const rpcSuccessClient = {
    ...mockAdminClient,
    rpc: async () => ({ data: true, error: null }),
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: { user_metadata: { active_device_id: 'device-rpc-1', active_session_id: 'sess-stale-old-000' } } },
        }),
        updateUserById: async (_id: string, payload: { user_metadata: Record<string, unknown> }) => {
          rpcCapturedMeta = payload.user_metadata;
          return { data: { user: {} }, error: null };
        },
      },
    },
  } as any;

  const rpcClaim = await claimActiveSession({
    adminClient: rpcSuccessClient,
    userId: 'user-rpc-claim',
    deviceId: 'device-rpc-1',
    force: false,
    sessionId: 'sess-fresh-rpc-2026',
  });
  assert.equal(rpcClaim.success, true);
  assert.equal(rpcCapturedMeta.active_session_id, 'sess-fresh-rpc-2026');
  assert.equal(isSessionSuperseded({ user_metadata: rpcCapturedMeta }, 'sess-fresh-rpc-2026'), false);

  // Test 11: Session lifecycle guards must not revoke session on pagehide/beforeunload or network glitches
  const readRel = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
  const takeoverSrc = readRel('src/hooks/auth/use-session-takeover.ts');
  assert.doesNotMatch(takeoverSrc, /\/api\/auth\/logout/);
  assert.doesNotMatch(takeoverSrc, /pagehide|beforeunload/);
  assert.match(readRel('src/hooks/auth/use-auth-bootstrap.ts'), /AuthRetryableFetchError/);

  // Test 12: Transient Supabase network timeouts classify as transient (503), never 401 kickout
  assert.equal(isTransientAuthNetworkError({ name: 'AuthRetryableFetchError', message: 'fetch failed' }), true);
  assert.equal(isTransientAuthNetworkError({ message: 'TypeError: fetch failed', cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }), true);
  assert.equal(isTransientAuthNetworkError({ status: 401, message: 'invalid JWT' }), false);
  assert.match(readRel('src/app/api/auth/session/heartbeat/route.ts'), /status:\s*503/);

  console.log('All single session guard & atomic CAS unit tests passed successfully!');
}

void runTests();

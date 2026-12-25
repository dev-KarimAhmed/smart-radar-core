import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
(process.env as Record<string, string | undefined>).NODE_ENV = 'production';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const OWNER_PHONE = '+201551981922';
const perms = (...list: string[]) => ['RANK_ASSISTANT_ADMIN', 'PERM_SCOPED_V1', ...list.map((p) => `PERM:${p}`)];

const PROFILES: Record<string, Record<string, unknown>> = {
  // Edited their own user_metadata to say ADMIN; the server profile still says RIDER.
  rider: { id: id(1), role: 'RIDER', status: 'IDLE', phone: '+962790000001', rank_audit_log: [] },
  general: { id: id(2), role: 'ADMIN', status: 'IDLE', phone: '+962790000002', rank_audit_log: ['RANK_GENERAL_ADMIN'] },
  // Assistant who set their own profile phone to the owner's number.
  captains: { id: id(3), role: 'ADMIN', status: 'IDLE', phone: OWNER_PHONE, rank_audit_log: perms('captains.view', 'captains.security') },
  wallet: { id: id(4), role: 'ADMIN', status: 'IDLE', phone: '+962790000004', rank_audit_log: perms('wallet.receipts') },
  banned: { id: id(5), role: 'ADMIN', status: 'BANNED', phone: '+962790000005', rank_audit_log: ['RANK_GENERAL_ADMIN'] },
};
type Name = keyof typeof PROFILES;
const tokenOf = (name: Name) => `test-access-token-for-${name}`;
const calls: string[] = [];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input as RequestInfo, init);
  const url = new URL(request.url);
  calls.push(`${request.method} ${url.pathname}`);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  if (url.pathname === '/auth/v1/user') {
    const token = (request.headers.get('authorization') || '').replace('Bearer ', '');
    const name = Object.keys(PROFILES).find((key) => tokenOf(key) === token);
    if (!name) return json({ message: 'bad jwt' }, 401);
    return json({
      id: PROFILES[name].id,
      aud: 'authenticated',
      user_metadata: { role: 'ADMIN', admin_rank: 'GENERAL_ADMIN', phone: OWNER_PHONE },
    });
  }
  if (url.pathname === '/rest/v1/profiles') {
    const filter = url.searchParams.get('id') || '';
    const rows = Object.values(PROFILES).filter((row) => filter.includes(String(row.id)));
    const single = (request.headers.get('accept') || '').includes('vnd.pgrst.object');
    return json(single ? rows[0] ?? null : rows);
  }
  return json([]);
}) as typeof fetch;

function requestAs(name: Name | null, path: string, body?: unknown) {
  return new Request(`https://bynkcom.com${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(name ? { Authorization: `Bearer ${tokenOf(name)}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function run() {
  const session = await import('@/app/api/admin/session/route');
  const notifications = await import('@/app/api/admin/notifications/route');
  const users = await import('@/app/api/admin/users/route');
  const ads = await import('@/app/api/admin/platform-ads/route');
  const leads = await import('@/app/api/admin/early-launch-ads/export/route');
  const faq = await import('@/app/api/admin/quick-faq/route');
  const limits = await import('@/app/api/admin/ai-limits/route');
  const { validateRoleAndStatus } = await import('@/app/api/auth/login/login-profile-checks');
  const { requireRole } = await import('@/server/api/supabase-identity');

  // 1. The screen gate follows the server profile, not user_metadata.
  for (const name of [null, 'rider', 'banned'] as const) {
    assert.equal((await session.GET(requestAs(name, '/api/admin/session'))).status, 401, String(name));
  }
  const general = await (await session.GET(requestAs('general', '/api/admin/session'))).json();
  assert.equal(general.session.rank, 'GENERAL_ADMIN');

  // 2. Owning the owner's phone number does not make an assistant a general admin.
  const assistant = await (await session.GET(requestAs('captains', '/api/admin/session'))).json();
  assert.equal(assistant.session.rank, 'ASSISTANT_ADMIN');
  assert.deepEqual(assistant.session.allowedPermissions, ['captains.view', 'captains.security']);
  const spoofedLogin = validateRoleAndStatus({
    profile: PROFILES.rider,
    user: { id: id(1), phone: OWNER_PHONE, user_metadata: { phone: OWNER_PHONE } } as any,
    expectedRole: 'ADMIN',
  });
  assert.equal(spoofedLogin.ok, false);

  // 3. Receipts are money: only wallet.receipts may decide or list them.
  const approve = { action: 'APPROVE_RECEIPT', transactionId: id(9), minutesToGrant: 60 };
  for (const action of ['APPROVE_RECEIPT', 'REJECT_RECEIPT']) {
    const res = await notifications.POST(requestAs('captains', '/api/admin/notifications', { ...approve, action }));
    assert.equal(res.status, 403, action);
  }
  assert.equal(calls.some((call) => call.includes('approve_wallet_receipt')), false);
  calls.length = 0;
  await notifications.GET(requestAs('captains', '/api/admin/notifications'));
  assert.equal(calls.some((call) => call.includes('wallet_transactions')), false);
  await notifications.GET(requestAs('wallet', '/api/admin/notifications'));
  assert.equal(calls.some((call) => call.includes('wallet_transactions')), true);
  await notifications.POST(requestAs('wallet', '/api/admin/notifications', approve));
  assert.equal(calls.some((call) => call.includes('approve_wallet_receipt')), true);

  // 4. Routes behind general-only tabs, and the FAQ/AI tab, match what the screen shows.
  assert.equal((await ads.GET(requestAs('captains', '/api/admin/platform-ads'))).status, 401);
  assert.equal((await ads.GET(requestAs('general', '/api/admin/platform-ads'))).status, 200);
  assert.equal((await leads.GET(requestAs('captains', '/api/admin/early-launch-ads/export?summary=1'))).status, 401);
  assert.equal((await leads.GET(requestAs('general', '/api/admin/early-launch-ads/export?summary=1'))).status, 200);
  assert.equal((await faq.GET(requestAs('wallet', '/api/admin/quick-faq'))).status, 403);
  assert.equal((await faq.GET(requestAs('captains', '/api/admin/quick-faq'))).status, 200);
  assert.equal((await limits.GET(requestAs('wallet', '/api/admin/ai-limits'))).status, 401);

  // 5. An assistant cannot act on an admin account, whatever role the request names.
  const ban = { action: 'update_status', status: 'BANNED', userId: id(2), targetRole: 'CAPTAIN' };
  calls.length = 0;
  assert.equal((await users.POST(requestAs('captains', '/api/admin/users', ban))).status, 403);
  // captains.security must not reach riders by naming the wrong role either.
  assert.equal((await users.POST(requestAs('captains', '/api/admin/users', { ...ban, userId: id(1) }))).status, 403);
  assert.equal(calls.some((call) => call.startsWith('PATCH')), false);

  // 6. Legacy Express routes also refuse a banned admin.
  const legacy = (name: Name) => requireRole({ headers: { authorization: `Bearer ${tokenOf(name)}` } } as any, ['ADMIN']);
  assert.equal((await legacy('banned')).ok, false);
  assert.equal((await legacy('rider')).ok, false);
  assert.equal((await legacy('general')).ok, true);

  console.log('Admin access tests passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

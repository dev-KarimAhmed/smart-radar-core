import assert from 'node:assert/strict';
import { loadLoginProfile } from './login-profile-query';

type Result = { data: unknown; error: { code: string } | null };

function fakeClient(respond: (columns: string) => Result) {
  return {
    from: () => ({
      select: (columns: string) => ({
        eq: () => ({ maybeSingle: async () => respond(columns) }),
      }),
    }),
  } as never;
}

async function run() {
  const missingColumns = fakeClient((columns) =>
    columns.includes('active_device_id')
      ? { data: null, error: { code: '42703' } }
      : { data: { role: 'CAPTAIN' }, error: null },
  );
  assert.equal((await loadLoginProfile(missingColumns, 'u'))?.role, 'CAPTAIN');

  const allColumns = fakeClient(() => ({ data: { role: 'CAPTAIN', active_device_id: 'd' }, error: null }));
  assert.equal((await loadLoginProfile(allColumns, 'u'))?.active_device_id, 'd');

  const broken = fakeClient(() => ({ data: null, error: { code: 'PGRST301' } }));
  await assert.rejects(loadLoginProfile(broken, 'u'));

  console.log('login-profile-query tests passed');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

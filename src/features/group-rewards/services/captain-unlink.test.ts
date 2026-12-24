import assert from 'node:assert/strict';
import { handleUnlinkMyGroupLink } from './captain-group-links.server';

type Link = { id: string; leader_captain_id: string; status: string; owner_unlinked_at: string | null };
type Args = Parameters<typeof handleUnlinkMyGroupLink>;

const CAPTAIN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const LINK_ID = '33333333-3333-4333-8333-333333333333';

function makeLink(patch: Partial<Link> = {}): Link {
  return { id: LINK_ID, leader_captain_id: CAPTAIN, status: 'ACTIVE', owner_unlinked_at: null, ...patch };
}

/** Minimal in-memory whatsapp_group_links table. beforeUpdate simulates a concurrent admin action. */
function makeDb(row: Link, beforeUpdate?: () => void) {
  const from = () => {
    const filters: Array<(r: Link) => boolean> = [];
    let patch: Partial<Link> | null = null;
    const builder = {
      select: () => builder,
      update: (values: Partial<Link>) => { patch = values; return builder; },
      eq: (key: keyof Link, value: unknown) => { filters.push((r) => r[key] === value); return builder; },
      is: (key: keyof Link, value: unknown) => { filters.push((r) => r[key] === value); return builder; },
      maybeSingle: async () => {
        if (patch) beforeUpdate?.();
        if (!filters.every((matches) => matches(row))) return { data: null, error: null };
        if (patch) Object.assign(row, patch);
        return { data: { ...row }, error: null };
      },
    };
    return builder;
  };
  return { from } as unknown as NonNullable<Args[1]>;
}

const asCaptain = (async () => ({ id: CAPTAIN, role: 'CAPTAIN' })) as unknown as NonNullable<Args[2]>;
const unlink = (db: NonNullable<Args[1]>, verify = asCaptain, id = LINK_ID) =>
  handleUnlinkMyGroupLink(new Request('http://localhost/api/captain/my-group-links', {
    method: 'POST', body: JSON.stringify({ id, action: 'UNLINK' }),
  }), db, verify);

async function run() {
  const active = makeLink();
  assert.equal((await unlink(makeDb(active))).status, 200);
  assert.equal(active.status, 'INACTIVE');
  assert.ok(active.owner_unlinked_at);

  const again = await unlink(makeDb(active));
  assert.equal((await again.json()).alreadyUnlinked, true, 'repeat unlink is idempotent');

  const disabled = makeLink({ status: 'INACTIVE' });
  assert.equal((await unlink(makeDb(disabled))).status, 409, 'an admin-disabled link cannot be self-unlinked');
  assert.equal(disabled.owner_unlinked_at, null, 'the admin cut-off must stay in force');

  const raced = makeLink();
  assert.equal((await unlink(makeDb(raced, () => { raced.status = 'INACTIVE'; }))).status, 409, 'admin disable wins a race');
  assert.equal(raced.owner_unlinked_at, null);

  const foreign = makeLink({ leader_captain_id: OTHER });
  assert.equal((await unlink(makeDb(foreign))).status, 404);
  assert.equal(foreign.status, 'ACTIVE');

  assert.equal((await unlink(makeDb(makeLink()), asCaptain, 'nope')).status, 400);
  const anonymous = (async () => null) as unknown as NonNullable<Args[2]>;
  assert.equal((await unlink(makeDb(makeLink()), anonymous)).status, 401);

  console.log('group-rewards captain-unlink tests passed');
}

void run().catch((err) => { console.error(err); process.exit(1); });

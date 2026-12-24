import assert from 'node:assert/strict';
import { parseLinksAdminAction } from './links-admin-actions';

const actor = '00000000-0000-0000-0000-000000000005';
const call = (body: unknown) => parseLinksAdminAction(body, actor);

assert.deepEqual(call({ action: 'config', quotaPeriodDays: '30', dailyCap: 0, hourlyCap: '', dedupeHours: null })?.args, {
  p_actor: actor, p_quota_period_days: 30, p_daily_cap: 0, p_hourly_cap: null, p_dedupe_hours: null,
});
assert.equal(call({ action: 'config', dailyCap: -1 }), null, 'negative numbers are refused, not read as unset');
assert.equal(call({ action: 'config', dailyCap: 'ten' }), null);
assert.equal(call({ action: 'policy', tier: 'IRON' }), null);
assert.equal(call({ action: 'campaign', status: 'APPROVED', campaignId: 'x' }), null);
assert.deepEqual(call({ action: 'policy', tier: 'GOLD', publishQuota: '3', participationQuota: '' }), {
  fn: 'links_admin_set_rank_quotas', args: { p_actor: actor, p_tier: 'GOLD', p_publish_quota: 3, p_participation_quota: null },
});
assert.equal(call({ action: 'nucleus', nucleusId: actor, frozen: true }), null, 'the nucleus is gone');
assert.equal(call({ action: 'drop' }), null);
assert.equal(call(null), null);
console.log('links-admin-actions tests passed');

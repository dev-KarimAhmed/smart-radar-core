import assert from 'node:assert/strict';
import { parseAdvertiserCampaign } from './campaign-input';

const good = { title: 'مطعم الحي', mediaUrl: 'https://example.com/a.jpg', impressions: 500 };
const row = parseAdvertiserCampaign({ ...good, status: 'ACTIVE', advertiser_id: 'other', is_premium: true }, 'me');
assert.equal(row?.status, 'PENDING', 'a client cannot activate its own ad');
assert.equal(row?.advertiser_id, 'me');
assert.equal(row?.is_premium, false);
assert.equal(parseAdvertiserCampaign({ ...good, mediaUrl: 'http://example.com/a.jpg' }, 'me'), null);
assert.equal(parseAdvertiserCampaign({ ...good, impressions: 0 }, 'me'), null);
assert.equal(parseAdvertiserCampaign({ ...good, phone: 'javascript:1' }, 'me'), null);
console.log('campaign-input: ok');

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveDualCampaignFields,
  toPublicActiveAdItem,
} from './ad-campaigns-dual-adapter.server';
import { mapDbCampaignToDto } from './ad-campaigns-mapper.server';

const readRel = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('1. Public allowlist projects Family A (live platform-ads) rows cleanly & strips internal columns', () => {
  const familyARow = {
    id: 'camp-a-1',
    advertiser_id: 'secret-adv-uuid',
    owner_id: 'secret-owner-uuid',
    rejection_reason: 'internal admin note',
    is_sovereign_stopped: false,
    package_id: 'pkg-internal',
    title: 'إعلان حي',
    media_url: 'https://cdn.bynkcom.jo/live.mp4',
    target_district: 'لواء الجامعة',
    impressions_requested: 50000,
    impressions_delivered: 1200,
    is_premium: true,
    whatsapp_link: 'https://wa.me/962790000001',
    phone_link: '+962790000001',
    location_url: 'https://maps.google.com/?q=31.95,35.91',
    status: 'ACTIVE',
    created_at: '2026-12-21T00:00:00Z',
    is_video: true,
    for_driver: false,
  };

  const pub = toPublicActiveAdItem(familyARow) as unknown as Record<string, unknown>;
  assert.equal(pub.id, 'camp-a-1');
  assert.equal(pub.media_url, 'https://cdn.bynkcom.jo/live.mp4');
  assert.equal(pub.poster_url, 'https://cdn.bynkcom.jo/live.mp4');
  assert.equal(pub.whatsapp_link, 'https://wa.me/962790000001');
  assert.equal(pub.whatsapp, 'https://wa.me/962790000001');
  assert.equal(pub.phone_link, '+962790000001');
  assert.equal(pub.location_url, 'https://maps.google.com/?q=31.95,35.91');
  assert.equal(pub.geo_loc, 'https://maps.google.com/?q=31.95,35.91');
  assert.equal(pub.impressions_requested, 50000);
  assert.equal(pub.impressions_delivered, 1200);
  assert.equal(pub.is_premium, true);
  assert.equal(pub.is_video, true);

  for (const forbidden of ['owner_id', 'advertiser_id', 'rejection_reason', 'is_sovereign_stopped', 'package_id']) {
    assert.equal(forbidden in pub, false, `Internal field "${forbidden}" must not leak in public /api/ads/active`);
  }
});

test('2. Public allowlist & DTO mapper resolve Family B (ad-campaigns-service) rows cleanly', () => {
  const familyBRow = {
    id: 'camp-b-1',
    serial_id: 'A-1042',
    owner_id: 'owner-uuid-2',
    title: 'حملة موحدة',
    description: 'وصف الحملة',
    poster_url: 'https://cdn.bynkcom.jo/poster.jpg',
    image_url: 'https://cdn.bynkcom.jo/poster.jpg',
    whatsapp: 'https://wa.me/962790000002',
    phone: '+962790000002',
    geo_loc: '31.96,35.92',
    target_governorate: 'عمّان',
    target_district: 'لواء قصبة عمان',
    target_role: 'driver',
    for_driver: true,
    target_impressions: 25000,
    impressions_count: 340,
    is_premium_retention_paid: true,
    status: 'ACTIVE',
    created_at: '2026-12-21T01:00:00Z',
  };

  const pub = toPublicActiveAdItem(familyBRow);
  assert.equal(pub.media_url, 'https://cdn.bynkcom.jo/poster.jpg');
  assert.equal(pub.whatsapp_link, 'https://wa.me/962790000002');
  assert.equal(pub.phone_link, '+962790000002');
  assert.equal(pub.location_url, '31.96,35.92');
  assert.equal(pub.impressions_requested, 25000);
  assert.equal(pub.impressions_delivered, 340);
  assert.equal(pub.is_premium, true);
  assert.equal(pub.for_driver, true);
  assert.equal(pub.is_video, false);

  const dtoFromFamilyA = mapDbCampaignToDto({
    id: 'camp-a-2',
    advertiser_id: 'adv-99',
    title: 'إعلان منصة',
    media_url: 'https://cdn.bynkcom.jo/m.webp',
    whatsapp_link: 'https://wa.me/962790000003',
    phone_link: '+962790000003',
    location_url: 'https://maps.google.com/?q=32.0,35.8',
    impressions_requested: 12000,
    impressions_delivered: 450,
    is_premium: true,
    status: 'ACTIVE',
  });
  assert.equal(dtoFromFamilyA.ownerId, 'adv-99');
  assert.equal(dtoFromFamilyA.posterUrl, 'https://cdn.bynkcom.jo/m.webp');
  assert.equal(dtoFromFamilyA.whatsapp, 'https://wa.me/962790000003');
  assert.equal(dtoFromFamilyA.phone, '+962790000003');
  assert.equal(dtoFromFamilyA.geoLoc, 'https://maps.google.com/?q=32.0,35.8');
  assert.equal(dtoFromFamilyA.targetImpressions, 12000);
  assert.equal(dtoFromFamilyA.currentImpressions, 450);
  assert.equal(dtoFromFamilyA.isPremiumRetentionPaid, true);

  const dual = resolveDualCampaignFields(familyBRow);
  assert.equal(dual.ownerId, 'owner-uuid-2');
  assert.equal(dual.posterUrl, 'https://cdn.bynkcom.jo/poster.jpg');
});

test('3. Additive SQL migration is 100% non-destructive & adheres to Law 99 and constitutional bans', () => {
  const sql = readRel('supabase/migrations/20261221010000_restructuring_ad_campaigns_dual_schema_bridge.sql');
  const executableSql = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  assert.match(executableSql, /ALTER TABLE IF EXISTS public\.ad_campaigns/i);
  assert.match(executableSql, /ADD COLUMN IF NOT EXISTS/i);
  assert.match(executableSql, /trg_sync_ad_campaigns_dual_columns/i);
  assert.match(executableSql, /IF TG_OP = 'INSERT' THEN/i);
  assert.match(executableSql, /NEW\.whatsapp_link IS DISTINCT FROM OLD\.whatsapp_link/i);
  assert.match(executableSql, /NEW\.media_url IS DISTINCT FROM OLD\.media_url/i);
  assert.match(executableSql, /NEW\.is_premium IS DISTINCT FROM OLD\.is_premium/i);
  assert.ok(sql.split('\n').length <= 250, `Migration #9 must stay <= 250 lines (got ${sql.split('\n').length})`);
  assert.match(executableSql, /CREATE TABLE IF NOT EXISTS public\.ad_campaign_scopes/i);
  assert.match(executableSql, /CREATE TABLE IF NOT EXISTS public\.ad_audit_events/i);
  assert.match(executableSql, /CREATE OR REPLACE FUNCTION public\.next_ad_campaign_serial\(\)/i);

  assert.doesNotMatch(executableSql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bRENAME\s+COLUMN\b/i);
  assert.doesNotMatch(executableSql, /lg_ad_nuclei|canJoinNucleus|flush_ad_campaign_metrics|firebase|firestore/i);

  const activeRouteSrc = readRel('src/app/api/ads/active/route.ts');
  assert.match(activeRouteSrc, /consumeRateLimit/);
  assert.match(activeRouteSrc, /\.limit\(100\)/);
  assert.match(activeRouteSrc, /toPublicActiveAdItem/);

  const v1IndexSrc = readRel('src/core/logic/driver-tier/index.ts');
  assert.equal(v1IndexSrc.trim().split('\n').length, 3);
});

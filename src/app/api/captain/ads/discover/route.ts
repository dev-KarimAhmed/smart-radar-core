import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import { resolveAdImageUrl } from '@/server/services/captain-ads/captain-ads-media';
import {
  evaluateGeographicAdDiscoveryV29,
  type CaptainSelfAdMediaType,
  type RankV29GeoAdCandidate,
} from '@/core/logic/driver-tier/rank-v2-ad-quota-discovery';
import type { RankV2Tier } from '@/core/logic/driver-tier/rank-v2-types';

export const dynamic = 'force-dynamic';

const MAX_DISCOVERY_LIMIT = 20;
const VALID_RANKS = new Set<RankV2Tier>(['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND']);
const VALID_MEDIA_TYPES = new Set<CaptainSelfAdMediaType>(['IMAGE', 'POST', 'VIDEO']);

function normalizeRank(raw: unknown): RankV2Tier {
  const upper = String(raw || '').trim().toUpperCase() as RankV2Tier;
  return VALID_RANKS.has(upper) ? upper : 'BRONZE';
}

function normalizeMediaType(raw: unknown): CaptainSelfAdMediaType {
  const upper = String(raw || '').trim().toUpperCase() as CaptainSelfAdMediaType;
  return VALID_MEDIA_TYPES.has(upper) ? upper : 'IMAGE';
}

/**
 * F-10 Safe Geographic Ad Discovery Bridge (Read-Only, Anti-Scraping, PII-Stripped).
 * Locked OFF by default until NEXT_PUBLIC_ENABLE_GEO_AD_DISCOVERY === 'true'
 * after human engineer verifies STAGE_A & applies the additive SQL bridge migration.
 * Preserves existing /api/captain/ads?captainId=... lock (F-022) untouched.
 */
export async function GET(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`captain-ads-discover:${ip}`, 30, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
      );
    }

    const caller = await getVerifiedUser(req, { allowSuspended: false });
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }

    const discoveryFlagEnabled = process.env.NEXT_PUBLIC_ENABLE_GEO_AD_DISCOVERY === 'true';
    if (!discoveryFlagEnabled) {
      return NextResponse.json({
        success: true,
        enabled: false,
        ads: [],
      });
    }

    const { searchParams } = new URL(req.url);
    const districtId = (searchParams.get('districtId') || '').trim();
    const governorateId = (searchParams.get('governorateId') || '').trim();
    const rawLimit = Number(searchParams.get('limit') || MAX_DISCOVERY_LIMIT);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(MAX_DISCOVERY_LIMIT, Math.max(1, Math.floor(rawLimit)))
      : MAX_DISCOVERY_LIMIT;

    if (!districtId && !governorateId) {
      return NextResponse.json(
        { success: false, error: 'geographic_location_required' },
        { status: 400 },
      );
    }

    // 1. Primary path: additive read-only SQL RPC once deployed on live DB
    const { data: rpcRows, error: rpcErr } = await supabaseAdmin.rpc('get_geographic_captain_ads', {
      p_limit: limit * 3,
    });

    let candidates: RankV29GeoAdCandidate[] = [];

    if (!rpcErr && Array.isArray(rpcRows)) {
      candidates = rpcRows.map((row: any) => ({
        adId: String(row.ad_id || ''),
        captainId: String(row.captain_id || ''),
        captainRank: normalizeRank(row.captain_tier),
        captainGeo: {
          homeDistrictId: String(row.home_district || ''),
          homeGovernorateId: String(row.home_governorate || ''),
          adjacentDistrictIds: Array.isArray(row.adjacent_districts) ? row.adjacent_districts : [],
          adjacentGovernorateIds: Array.isArray(row.adjacent_governorates) ? row.adjacent_governorates : [],
        },
        mediaType: normalizeMediaType(row.media_type),
        seatLabel: String(row.seat_label || 'إعلان ترويجي'),
        imageUrl: row.image_url ? String(row.image_url) : null,
        videoUrl: row.video_url ? String(row.video_url) : null,
        postBody: row.post_body ? String(row.post_body) : null,
        caption: row.caption ? String(row.caption) : null,
        status: String(row.status || 'ACTIVE').toUpperCase() === 'ACTIVE' ? 'ACTIVE' : 'PAUSED',
      }));
    } else {
      // 2. Gradual cutover bridge fallback (safe display columns only, zero PII)
      const { data: adRows, error: adsErr } = await supabaseAdmin
        .from('captain_ads')
        .select('id, captain_id, seat_label, image_url, caption, status')
        .eq('status', 'ACTIVE')
        .limit(limit * 3);

      if (adsErr || !Array.isArray(adRows)) {
        return NextResponse.json({ success: true, enabled: true, ads: [] });
      }

      const captainIds = Array.from(new Set(adRows.map((r: any) => String(r.captain_id)).filter(Boolean)));
      const { data: profileRows } = captainIds.length > 0
        ? await supabaseAdmin
            .from('profiles')
            .select('id, tier, district, governorate')
            .in('id', captainIds)
        : { data: [] };

      const profileMap = new Map<string, any>(
        (profileRows || []).map((p: any) => [String(p.id), p]),
      );

      candidates = adRows.map((row: any) => {
        const prof = profileMap.get(String(row.captain_id));
        return {
          adId: String(row.id),
          captainId: String(row.captain_id),
          captainRank: normalizeRank(prof?.tier),
          captainGeo: {
            homeDistrictId: String(prof?.district || ''),
            homeGovernorateId: String(prof?.governorate || ''),
            adjacentDistrictIds: [],
            adjacentGovernorateIds: [],
          },
          mediaType: 'IMAGE' as const,
          seatLabel: String(row.seat_label || 'إعلان ترويجي'),
          imageUrl: row.image_url ? String(row.image_url) : null,
          videoUrl: null,
          postBody: null,
          caption: row.caption ? String(row.caption) : null,
          status: 'ACTIVE' as const,
        };
      });
    }

    const filtered = evaluateGeographicAdDiscoveryV29(
      { districtId, governorateId },
      candidates,
      { featureEnabled: true },
    );

    const safeAds = await Promise.all(
      filtered.visibleAds.slice(0, limit).map(async (ad) => ({
        ...ad,
        imageUrl: ad.imageUrl ? await resolveAdImageUrl(ad.imageUrl, ad.captainId) : null,
      })),
    );

    return NextResponse.json({
      success: true,
      enabled: true,
      ads: safeAds,
    });
  } catch (error) {
    console.error('[Captain Ads Discover API Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import {
  AD_WALLET_WAVE_V212_INVARIANTS,
  resolveOperationalWalletCapacityV212,
  selectRiderTripWalletAdsV212,
  type RiderTripWalletAdItem,
} from '@/core/logic/driver-tier/rank-v2-ad-wallet-wave-allocator';
import type { RankV2Tier } from '@/core/logic/driver-tier/rank-v2-types';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_RANKS = new Set<RankV2Tier>(['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND']);

function normalizeRank(raw: unknown): RankV2Tier {
  const upper = String(raw || '').trim().toUpperCase() as RankV2Tier;
  return VALID_RANKS.has(upper) ? upper : 'BRONZE';
}

function sanitizeSafeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function sanitizeAdList(raw: unknown): RiderTripWalletAdItem[] {
  if (!Array.isArray(raw)) return [];
  const items: RiderTripWalletAdItem[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const campaignId = String(r.campaignId || '').trim();
    if (!campaignId || seen.has(campaignId)) continue;
    seen.add(campaignId);
    items.push({
      campaignId,
      title: String(r.title || '').trim().slice(0, 120),
      posterUrl: sanitizeSafeUrl(r.posterUrl),
      targetUrl: sanitizeSafeUrl(r.targetUrl),
      doseWaveNumber: Math.max(1, Number(r.doseWaveNumber) || 1),
      geoScope: String(r.geoScope || 'HOME_DISTRICT').trim(),
    });
  }
  return items;
}

/**
 * Operational Corporate Ad Wallet Bridge (V2.12 — FLAG OFF by default).
 * - Captain/Admin mode: IDOR-proof read of operational wallet capacity, geo scope, and wave allocations.
 * - Rider Active-Trip mode (?tripId=<uuid>): verifies trip ownership and returns uniform captain wallet ads
 *   to EVERY rider starting a trip with that captain without discrimination.
 */
export async function GET(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`captain-ad-wallet:${ip}`, 30, 60_000);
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

    const userRate = consumeRateLimit(`captain-ad-wallet-user:${caller.id}`, 30, 60_000);
    if (!userRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(userRate.retryAfterSeconds) } },
      );
    }

    if (process.env.NEXT_PUBLIC_ENABLE_CAPTAIN_AD_WALLET !== 'true') {
      return NextResponse.json({ success: true, enabled: false, wallet: null, tripAds: null });
    }

    const { searchParams } = new URL(req.url);
    const tripId = (searchParams.get('tripId') || '').trim();

    if (tripId) {
      if (!UUID_RE.test(tripId)) {
        return NextResponse.json({ success: false, error: 'invalid_trip_id' }, { status: 400 });
      }
      const { data: tripRpc, error: tripErr } = await supabaseAdmin.rpc('get_trip_captain_wallet_ads', {
        p_trip_id: tripId,
        p_rider_id: caller.id,
      });
      if (tripErr || !tripRpc || typeof tripRpc !== 'object') {
        if (tripErr) {
          console.error('[Captain Ad Wallet Trip RPC Error]:', tripErr);
        }
        return NextResponse.json({
          success: true,
          enabled: true,
          tripAds: selectRiderTripWalletAdsV212({ tripStatus: '', captainWalletAds: [] }),
        });
      }
      const payload = tripRpc as Record<string, unknown>;
      if (!payload.authorized) {
        return NextResponse.json({ success: false, error: 'forbidden_trip_ownership' }, { status: 403 });
      }
      const safeAds = sanitizeAdList(payload.ads);
      return NextResponse.json({
        success: true,
        enabled: true,
        tripAds: selectRiderTripWalletAdsV212({
          tripStatus: String(payload.tripStatus || ''),
          captainWalletAds: safeAds,
        }),
      });
    }

    const roleUpper = String(caller.role || '').toUpperCase();
    const isAdmin = roleUpper === 'ADMIN' || roleUpper === 'OWNER';
    const isCaptain = roleUpper === 'CAPTAIN' || roleUpper === 'DRIVER';
    if (!isCaptain && !isAdmin) {
      return NextResponse.json({ success: false, error: 'captain_role_required' }, { status: 403 });
    }

    const requestedCaptainId = (searchParams.get('captainId') || '').trim();
    const targetCaptainId = isAdmin && requestedCaptainId ? requestedCaptainId : caller.id;
    if (!UUID_RE.test(targetCaptainId)) {
      return NextResponse.json({ success: false, error: 'invalid_captain_id' }, { status: 400 });
    }

    let captainRank: RankV2Tier = 'BRONZE';
    let homeDistrict = '';
    let homeGovernorate = '';
    let qualifiedSubscribersCount = 0;
    let allocations: RiderTripWalletAdItem[] = [];

    const { data: rpcPayload, error: rpcErr } = await supabaseAdmin.rpc('get_captain_ad_wallet_snapshot', {
      p_captain_id: targetCaptainId,
    });

    if (!rpcErr && rpcPayload && typeof rpcPayload === 'object') {
      const p = rpcPayload as Record<string, unknown>;
      captainRank = normalizeRank(p.captainRank);
      homeDistrict = String(p.homeDistrict || '').trim();
      homeGovernorate = String(p.homeGovernorate || '').trim();
      qualifiedSubscribersCount = Math.max(0, Number(p.qualifiedSubscribersCount) || 0);
      allocations = sanitizeAdList(p.allocations);
    } else {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('tier, home_district, governorate')
        .eq('id', targetCaptainId)
        .maybeSingle();
      if (profile && typeof profile === 'object') {
        const pr = profile as Record<string, unknown>;
        captainRank = normalizeRank(pr.tier);
        homeDistrict = String(pr.home_district || '').trim();
        homeGovernorate = String(pr.governorate || '').trim();
      }
    }

    const capacity = resolveOperationalWalletCapacityV212({
      rank: captainRank,
      qualifiedSubscribersCount,
    });

    const filledSlotsCount = allocations.length;
    const remainingEmptySlots = Math.max(0, capacity.totalCapacity - filledSlotsCount);
    const highestDoseWave = allocations.reduce((max, item) => Math.max(max, item.doseWaveNumber), 0);

    return NextResponse.json({
      success: true,
      enabled: true,
      wallet: {
        engineVersion: 'V2.12',
        rank: capacity.rank,
        geographicScope: capacity.geographicScope,
        geographicScopeLabel: capacity.geographicScopeLabel,
        homeDistrict,
        homeGovernorate,
        baseCapacity: capacity.baseCapacity,
        extraExpansionSlots: capacity.extraExpansionSlots,
        totalCapacity: capacity.totalCapacity,
        expansionConfigPendingApproval: capacity.expansionConfigPendingApproval,
        qualifiedSubscribersCount: capacity.qualifiedSubscribersCount,
        filledSlotsCount,
        remainingEmptySlots,
        highestDoseWave,
        allocations,
        invariants: AD_WALLET_WAVE_V212_INVARIANTS,
      },
    });
  } catch (error) {
    console.error('[Captain Ad Wallet API Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

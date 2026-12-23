/**
 * Dual-Schema Read & Public Allowlist Adapter for `public.ad_campaigns`.
 * Coalesces Family A (live platform-ads) and Family B (ad-campaigns-service)
 * deterministically in O(1) while preventing internal column leaks on public endpoints.
 */

export interface PublicActiveAdItem {
  id: string;
  title: string;
  description: string;
  media_url: string;
  poster_url: string;
  image_url: string;
  button_text: string;
  action_url: string;
  target_district: string | null;
  target_governorate: string | null;
  impressions_requested: number;
  impressions_delivered: number;
  is_premium: boolean;
  whatsapp_link: string | null;
  whatsapp: string | null;
  phone_link: string | null;
  phone: string | null;
  location_url: string | null;
  geo_loc: string | null;
  status: string;
  created_at: string;
  is_video: boolean;
  for_driver: boolean;
  ad_type: string;
}

export interface ResolvedDualCampaignFields {
  ownerId: string | null;
  posterUrl: string;
  phone?: string;
  whatsapp?: string;
  geoLoc?: string;
  currentImpressions: number;
  targetImpressions: number;
  isPremiumRetentionPaid: boolean;
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return '';
}

function firstFiniteNumber(fallback: number, ...values: unknown[]): number {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  return fallback;
}

function inferVideoFlag(row: Record<string, unknown>, resolvedMediaUrl: string): boolean {
  if (typeof row.is_video === 'boolean') return row.is_video;
  const lowered = resolvedMediaUrl.toLowerCase();
  return lowered.endsWith('.mp4') || lowered.endsWith('.webm') || lowered.endsWith('.mov');
}

/**
 * Strict public allowlist projection for unauthenticated `GET /api/ads/active`.
 * Strips internal administrative columns (`owner_id`, `advertiser_id`, `rejection_reason`,
 * `is_sovereign_stopped`, `package_id`, `updated_at`) while preserving full compatibility
 * with both Family A and Family B front-end consumers.
 */
export function toPublicActiveAdItem(row: Record<string, unknown>): PublicActiveAdItem {
  const mediaUrl = firstNonEmptyString(row.media_url, row.poster_url, row.image_url);
  const whatsapp = firstNonEmptyString(row.whatsapp_link, row.whatsapp) || null;
  const phone = firstNonEmptyString(row.phone_link, row.phone) || null;
  const locationUrl = firstNonEmptyString(row.location_url, row.geo_loc) || null;
  const targetDistrict = firstNonEmptyString(row.target_district) || null;
  const targetGovernorate = firstNonEmptyString(row.target_governorate) || null;
  const isPremium = Boolean(row.is_premium ?? row.is_premium_retention_paid);
  const targetRole = firstNonEmptyString(row.target_role).toLowerCase();
  const forDriver = typeof row.for_driver === 'boolean'
    ? row.for_driver
    : targetRole === 'driver' || targetRole === 'captain';

  return {
    id: String(row.id ?? ''),
    title: firstNonEmptyString(row.title, row.title_ar),
    description: firstNonEmptyString(row.description, row.description_ar),
    media_url: mediaUrl,
    poster_url: firstNonEmptyString(row.poster_url, mediaUrl),
    image_url: firstNonEmptyString(row.image_url, mediaUrl),
    button_text: firstNonEmptyString(row.button_text, 'عرض التفاصيل'),
    action_url: firstNonEmptyString(row.action_url),
    target_district: targetDistrict,
    target_governorate: targetGovernorate,
    impressions_requested: firstFiniteNumber(10000, row.impressions_requested, row.target_impressions),
    impressions_delivered: firstFiniteNumber(0, row.impressions_delivered, row.impressions_count),
    is_premium: isPremium,
    whatsapp_link: whatsapp,
    whatsapp,
    phone_link: phone,
    phone,
    location_url: locationUrl,
    geo_loc: locationUrl,
    status: firstNonEmptyString(row.status, 'ACTIVE'),
    created_at: firstNonEmptyString(row.created_at, new Date(0).toISOString()),
    is_video: inferVideoFlag(row, mediaUrl),
    for_driver: forDriver,
    ad_type: firstNonEmptyString(row.ad_type, 'SOVEREIGN_NATIVE'),
  };
}

/**
 * Dual-schema alias resolver for server-side campaign DTO mapping (`ad-campaigns-mapper.server.ts`).
 */
export function resolveDualCampaignFields(row: Record<string, unknown>): ResolvedDualCampaignFields {
  const ownerId = firstNonEmptyString(row.owner_id, row.advertiser_id) || null;
  const posterUrl = firstNonEmptyString(row.poster_url, row.image_url, row.media_url);
  const phone = firstNonEmptyString(row.phone, row.phone_link) || undefined;
  const whatsapp = firstNonEmptyString(row.whatsapp, row.whatsapp_link) || undefined;
  const geoLoc = firstNonEmptyString(row.geo_loc, row.location_url) || undefined;

  return {
    ownerId,
    posterUrl,
    phone,
    whatsapp,
    geoLoc,
    currentImpressions: firstFiniteNumber(0, row.impressions_count, row.impressions_delivered),
    targetImpressions: firstFiniteNumber(10000, row.target_impressions, row.impressions_requested),
    isPremiumRetentionPaid: Boolean(row.is_premium_retention_paid ?? row.is_premium),
  };
}

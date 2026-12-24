import { encodeAdTargeting } from '@/features/ads/services/ad-targeting';

const HTTPS = /^https:\/\/[^\s]+$/i;
const PHONE = /^\+?[0-9]{7,15}$/;

/** A new advertiser campaign as an ad_campaigns row. It is always PENDING: only an admin activates it. */
export function parseAdvertiserCampaign(body: unknown, advertiserId: string) {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const str = (key: string) => (typeof b[key] === 'string' ? (b[key] as string).trim() : '');
  const title = str('title');
  const mediaUrl = str('mediaUrl');
  const impressions = Number(b.impressions);
  const phone = str('phone');
  const whatsapp = str('whatsapp');
  const locationUrl = str('locationUrl');

  if (title.length < 3 || title.length > 80) return null;
  if (!HTTPS.test(mediaUrl) || mediaUrl.length > 500) return null;
  if (!Number.isInteger(impressions) || impressions < 1 || impressions > 1_000_000) return null;
  if ((phone && !PHONE.test(phone)) || (whatsapp && !PHONE.test(whatsapp))) return null;
  if (locationUrl && (!HTTPS.test(locationUrl) || locationUrl.length > 500)) return null;

  return {
    advertiser_id: advertiserId,
    title,
    media_url: mediaUrl,
    target_district: encodeAdTargeting({ region: str('district').slice(0, 80) }),
    impressions_requested: impressions,
    is_video: b.isVideo === true,
    for_driver: false,
    is_premium: false,
    phone_link: phone || null,
    whatsapp_link: whatsapp || null,
    location_url: locationUrl || null,
    status: 'PENDING' as const,
  };
}

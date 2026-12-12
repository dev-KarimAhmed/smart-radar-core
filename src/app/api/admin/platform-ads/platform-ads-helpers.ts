import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import {
  AD_MAX_VIDEO_BYTES,
  ALLOWED_AD_IMAGE_TYPES,
  ALLOWED_AD_VIDEO_TYPES,
  decodeAdTargeting,
  encodeAdTargeting,
  validateAdSchedule,
  type AdTargetingMeta,
} from '@/features/ads/services/ad-targeting';

export function buildValidatedTargeting(
  raw: {
    country?: unknown;
    region?: unknown;
    targetDate?: unknown;
    timeFrom?: unknown;
    timeTo?: unknown;
    titleEn?: unknown;
    descriptionAr?: unknown;
    descriptionEn?: unknown;
  },
  previous?: AdTargetingMeta,
): { ok: true; encoded: string | null } | { ok: false; error: string } {
  const targetDate = String(raw.targetDate || '').trim();
  const timeFrom = String(raw.timeFrom || '').trim();
  const timeTo = String(raw.timeTo || '').trim();
  const check = validateAdSchedule({ targetDate, timeFrom, timeTo }, true, new Date(), previous);
  if (!check.ok) return check;
  return {
    ok: true,
    encoded: encodeAdTargeting({
      country: String(raw.country || '').trim(),
      region: String(raw.region || '').trim(),
      targetDate,
      timeFrom,
      timeTo,
      titleEn: String(raw.titleEn || '').trim(),
      descriptionAr: String(raw.descriptionAr || '').trim(),
      descriptionEn: String(raw.descriptionEn || '').trim(),
    }),
  };
}

export const ADS_BUCKET = 'platform-ads';

export async function requirePlatformAdsAdmin(req: Request) {
  const verified = await verifyAdminCaller(req);
  if (verified) return verified;

  if (process.env.NODE_ENV !== 'production') {
    const adminId = (req.headers.get('x-admin-id') || '').trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(adminId);
    if (isUuid) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', adminId)
        .maybeSingle();
      if (profile && String(profile.role || '').toUpperCase() === 'ADMIN') {
        return profile;
      }
    }
  }
  return null;
}

export async function ensurePlatformAdsBucket(): Promise<void> {
  const { data: existing } = await supabaseAdmin.storage.getBucket(ADS_BUCKET);
  if (existing) return;
  await supabaseAdmin.storage.createBucket(ADS_BUCKET, {
    public: true,
    fileSizeLimit: AD_MAX_VIDEO_BYTES,
    allowedMimeTypes: [
      ...Array.from(ALLOWED_AD_IMAGE_TYPES),
      ...Array.from(ALLOWED_AD_VIDEO_TYPES),
    ],
  });
}

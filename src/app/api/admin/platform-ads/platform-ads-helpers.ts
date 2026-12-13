import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import {
  AD_MAX_IMAGE_BYTES,
  AD_MAX_VIDEO_BYTES,
  ALLOWED_AD_IMAGE_TYPES,
  ALLOWED_AD_VIDEO_TYPES,
  encodeAdTargeting,
  validateAdSchedule,
  type AdTargetingMeta,
} from '@/features/ads/services/ad-targeting';
import {
  hasDangerousScriptSignature,
  validateUploadBuffer,
} from '@/shared/utils/file-upload-validation';

export const ADS_BUCKET = 'platform-ads';

export async function requirePlatformAdsAdmin(req: Request) {
  return verifyAdminCaller(req);
}

function isValidVideoMagicBytes(bytes: Uint8Array, mime: string): boolean {
  if (!bytes || bytes.length < 12 || hasDangerousScriptSignature(bytes)) return false;
  // WebM / Matroska: 1A 45 DF A3
  if (mime === 'video/webm') {
    return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  }
  // MP4 / QuickTime MOV: 'ftyp' box at offset 4..7
  if (mime === 'video/mp4' || mime === 'video/quicktime') {
    return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  }
  return false;
}

export function validatePlatformAdBuffer(params: {
  buffer: Buffer;
  declaredMime: string;
  isImage: boolean;
  isVideo: boolean;
}): { ok: true } | { ok: false; error: string } {
  const bytes = new Uint8Array(params.buffer);
  if (params.isImage) {
    const check = validateUploadBuffer(bytes, 'image', params.declaredMime, AD_MAX_IMAGE_BYTES);
    if (!check.ok) {
      return { ok: false, error: 'ملف الصورة غير صالح أو تالف أو لا يطابق نوعه الحقيقي.' };
    }
    return { ok: true };
  }
  if (params.isVideo) {
    if (bytes.length === 0 || bytes.length > AD_MAX_VIDEO_BYTES || !isValidVideoMagicBytes(bytes, params.declaredMime)) {
      return { ok: false, error: 'ملف الفيديو غير صالح أو لا يطابق توقيع MP4/WEBM المعتمد.' };
    }
    return { ok: true };
  }
  return { ok: false, error: 'نوع الملف غير مدعوم.' };
}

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
  const country = String(raw.country || '').trim();
  const targetDate = String(raw.targetDate || '').trim();
  const timeFrom = String(raw.timeFrom || '').trim();
  const timeTo = String(raw.timeTo || '').trim();
  const check = validateAdSchedule({ country, targetDate, timeFrom, timeTo }, true, new Date(), previous);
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

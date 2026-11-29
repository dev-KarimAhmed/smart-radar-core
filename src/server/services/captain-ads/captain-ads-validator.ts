import { CAPTAIN_ADS_CONFIG } from '@/features/captain/config/captain-ads-config';
import { validateUploadBuffer } from '@/shared/utils/file-upload-validation';

export const SEAT_AD_PATH_PATTERN = /^[a-zA-Z0-9_-]{8,128}\/seat_\d+_\d+(?:_[a-f0-9-]+)?\.(png|jpe?g|webp|gif)$/i;

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export const DATA_IMAGE_PATTERN = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i;

const DANGEROUS_URL_EXT_PATTERN = /\.(?:php\d*|phtml|sh|bash|zsh|exe|dll|bat|cmd|ps1|py|pl|rb|jsp|asp|aspx|html?|svg|js|mjs|cjs)$/i;

export function isValidSeatNumber(value: unknown): boolean {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 && num <= CAPTAIN_ADS_CONFIG.MAX_ADS_LIMIT;
}

export function validateSafeImageInput(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'invalid_image_url' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 6_000_000) {
    return { ok: false, error: 'invalid_image_size' };
  }

  if (trimmed.startsWith('data:')) {
    const match = DATA_IMAGE_PATTERN.exec(trimmed);
    if (!match) {
      return { ok: false, error: 'unsupported_image_mime_type' };
    }
    const declaredMime = match[1].toLowerCase();
    const base64Clean = match[2].replace(/\s+/g, '');
    const buffer = Buffer.from(base64Clean, 'base64');
    const maxBytes = CAPTAIN_ADS_CONFIG.MAX_IMAGE_SIZE_BYTES + 2048;

    const magicCheck = validateUploadBuffer(buffer, 'image', declaredMime, maxBytes);
    if (!magicCheck.ok) {
      return { ok: false, error: magicCheck.error || 'invalid_image_binary' };
    }

    return { ok: true, value: `data:${magicCheck.detectedMime};base64,${base64Clean}` };
  }

  if (
    trimmed.startsWith('/api/captain/ads/image?') ||
    trimmed.startsWith('/icons/') ||
    trimmed.startsWith('/images/')
  ) {
    return { ok: true, value: trimmed };
  }

  try {
    const parsed = new URL(trimmed);
    if (DANGEROUS_URL_EXT_PATTERN.test(parsed.pathname)) {
      return { ok: false, error: 'disallowed_image_extension' };
    }
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && process.env.NODE_ENV !== 'production')) {
      return { ok: true, value: trimmed };
    }
  } catch {
    return { ok: false, error: 'invalid_image_url' };
  }

  return { ok: false, error: 'disallowed_image_protocol' };
}

export type UploadPolicyKind = 'image' | 'image_or_pdf';

export interface UploadValidationResult {
  ok: boolean;
  detectedMime?: string;
  extension?: string;
  error?: string;
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
const DOC_MIME_TYPES = new Set([...IMAGE_MIME_TYPES, 'application/pdf']);
const DANGEROUS_TEXT_PREFIX = /^\s*(?:<\?php|#!\/|<script\b|<html\b|<svg\b|import\s+|require\s*\(|bash\s+-i|nc\s+-e)/i;

/**
 * Inspects file magic bytes to identify genuine JPEG, PNG, GIF, WebP, or PDF binaries.
 */
export function detectMimeFromMagicBytes(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // PDF: %PDF-
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  return null;
}

export function hasDangerousScriptSignature(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length === 0) return false;
  const sampleLen = Math.min(bytes.length, 256);
  let head = '';
  for (let i = 0; i < sampleLen; i += 1) {
    head += String.fromCharCode(bytes[i]);
  }
  return DANGEROUS_TEXT_PREFIX.test(head);
}

export function validateUploadBuffer(
  bytes: Uint8Array,
  policy: UploadPolicyKind,
  declaredMime?: string,
  maxBytes = 5 * 1024 * 1024,
): UploadValidationResult {
  if (!bytes || bytes.length === 0 || bytes.length > maxBytes) {
    return { ok: false, error: 'invalid_file_size' };
  }
  if (hasDangerousScriptSignature(bytes)) {
    return { ok: false, error: 'dangerous_file_signature' };
  }

  const detectedMime = detectMimeFromMagicBytes(bytes);
  if (!detectedMime) {
    return { ok: false, error: 'unsupported_or_corrupt_file_signature' };
  }

  const allowedMimes = policy === 'image_or_pdf' ? DOC_MIME_TYPES : IMAGE_MIME_TYPES;
  if (!allowedMimes.has(detectedMime)) {
    return { ok: false, error: 'disallowed_file_type' };
  }

  if (declaredMime) {
    const cleanDeclared = declaredMime.toLowerCase().trim() === 'image/jpg'
      ? 'image/jpeg'
      : declaredMime.toLowerCase().trim();
    if (cleanDeclared && cleanDeclared !== detectedMime) {
      return { ok: false, error: 'mime_signature_mismatch' };
    }
  }

  const ext =
    detectedMime === 'image/jpeg' ? 'jpg'
      : detectedMime === 'application/pdf' ? 'pdf'
      : detectedMime.split('/')[1] || 'bin';

  return { ok: true, detectedMime, extension: ext };
}

export async function validateUploadedBrowserFile(
  file: File,
  policy: UploadPolicyKind,
  maxBytes = 5 * 1024 * 1024,
): Promise<UploadValidationResult> {
  if (!file || file.size <= 0 || file.size > maxBytes) {
    return { ok: false, error: 'invalid_file_size' };
  }

  const rawExt = file.name.split('.').pop()?.toLowerCase().trim() || '';
  const allowedExts = policy === 'image_or_pdf' ? new Set([...IMAGE_EXTENSIONS, 'pdf']) : IMAGE_EXTENSIONS;
  if (!rawExt || !allowedExts.has(rawExt)) {
    return { ok: false, error: 'disallowed_file_extension' };
  }

  const headerBuf = await file.slice(0, 512).arrayBuffer();
  const bytes = new Uint8Array(headerBuf);
  return validateUploadBuffer(bytes, policy, undefined, maxBytes);
}

/**
 * Browser-safe utilities for Co-Ride Sync shared modules (zero Node.js built-in imports).
 */

export function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function createBrowserSafeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('CRYPTO_RANDOM_SOURCE_UNAVAILABLE');
}

/**
 * Recursively sorts plain-object keys for deterministic structural equality (mirrors PostgreSQL jsonb).
 */
export function canonicalizeForComparison(value: unknown, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForComparison(item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => [key, canonicalizeForComparison(record[key], depth + 1)] as const);
    return Object.fromEntries(entries);
  }
  return value;
}

export function areConsentSnapshotsEquivalent(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(canonicalizeForComparison(a)) === JSON.stringify(canonicalizeForComparison(b));
  } catch {
    return false;
  }
}

export function safeFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function safeNonNegativeInt(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function isValidOptionalDiscountPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}


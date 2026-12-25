import { getUtf8ByteLength } from '../browser-safe-utils';
import {
  CORIDE_MAX_CONSENT_JSON_BYTES,
  CORIDE_MAX_SEATS_SANITY_CAP,
  type CaptainPricingSnapshot,
} from '../types';

export interface PassengerConsentSnapshotShape {
  explicitlyConsented: true;
  passengerId?: string;
  tripId?: string;
  agreementVersion: string;
  consentRecordedAt: string;
  baseFareBeforeDiscount: number;
  riderAtomicId?: string;
  riderAtomicSeq?: number;
  adExchangeConsentId?: string;
}

export interface StrictReservationPayloadInput {
  seatsRequested: unknown;
  consentSnapshot: unknown;
  idempotencyKey: unknown;
  expectedPassengerId?: string;
  expectedTripId?: string;
  rawBody?: Record<string, unknown>;
}

export interface StrictReservationGuardResult {
  valid: boolean;
  errorCode?: string;
  seatsRequested?: number;
  consentByteLength?: number;
}

const STRICT_IDEMPOTENCY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
const STRICT_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const FORBIDDEN_CLIENT_PRICING_KEYS = new Set<string>([
  'discountPercent',
  'optionalShareDiscountPercent',
  'platformImposedDiscountPercent',
  'platformImposedPenaltyAmount',
  'perKmRate',
  'perMinuteRate',
  'minimumFare',
  'shortTripMaxMeters',
  'pricingSnapshot',
  'finalFare',
  'platformCommission',
  'commissionPercent',
  'platformFee',
  'disputeFee',
  'penaltyAmount',
  'userRestrictionFlag',
  'shadowbanFlag',
  'proposedPrice',
  'riderProposedFare',
  'offeredPrice',
  'negotiatedPrice',
  'counterOffer',
  'bidPrice',
  'riderDiscountPercent',
  'requestedDiscountPercent',
  'customDiscount',
  '__proto__',
  'prototype',
  'constructor',
]);

function normalizePricingKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

const NORMALIZED_FORBIDDEN_CLIENT_PRICING_KEYS = new Set<string>(
  Array.from(FORBIDDEN_CLIENT_PRICING_KEYS, normalizePricingKey),
);

/**
 * Recursively detects forbidden client-supplied pricing/discount/commission/prototype keys
 * across camelCase, snake_case, kebab-case, and mixed-case variants.
 * Fail-Closed: rejects excessive nesting depth (> maxDepth) rather than silently allowing it.
 */
export function containsForbiddenClientPricingKey(
  value: unknown,
  depth = 0,
  maxDepth = 8,
): boolean {
  if (depth > maxDepth) return true;
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenClientPricingKey(item, depth + 1, maxDepth));
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (
      FORBIDDEN_CLIENT_PRICING_KEYS.has(key) ||
      NORMALIZED_FORBIDDEN_CLIENT_PRICING_KEYS.has(normalizePricingKey(key))
    ) {
      return true;
    }
    if (containsForbiddenClientPricingKey(record[key], depth + 1, maxDepth)) return true;
  }
  return false;
}

/**
 * Validates that a passenger consent snapshot contains all constitutional proof fields:
 * explicitlyConsented === true, non-empty agreementVersion, valid ISO consentRecordedAt,
 * finite non-negative baseFareBeforeDiscount, and matching passengerId/tripId when provided.
 */
export function isCompleteConsentSnapshot(
  snapshot: unknown,
  expectedPassengerId?: string,
  expectedTripId?: string,
): snapshot is PassengerConsentSnapshotShape {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return false;
  }
  const s = snapshot as Record<string, unknown>;
  if (s.explicitlyConsented !== true) return false;
  if (typeof s.agreementVersion !== 'string' || s.agreementVersion.trim().length === 0) return false;
  if (typeof s.consentRecordedAt !== 'string' || !Number.isFinite(Date.parse(s.consentRecordedAt))) {
    return false;
  }
  if (
    typeof s.baseFareBeforeDiscount !== 'number' ||
    !Number.isFinite(s.baseFareBeforeDiscount) ||
    s.baseFareBeforeDiscount < 0
  ) {
    return false;
  }
  if (expectedPassengerId) {
    if (typeof s.passengerId !== 'string' || s.passengerId.trim() !== expectedPassengerId) {
      return false;
    }
  }
  if (expectedTripId) {
    if (typeof s.tripId !== 'string' || s.tripId.trim() !== expectedTripId) {
      return false;
    }
  }
  return true;
}

/**
 * Validates captain pricing card ownership, finite non-negative rates, optional discount [0..100],
 * and valid ISO frozenAt timestamp, returning an immutable frozen CaptainPricingSnapshot.
 */
export function validateAndFreezeCaptainPricingSnapshot(
  snapshot: CaptainPricingSnapshot,
  expectedCaptainId: string,
): Readonly<CaptainPricingSnapshot> {
  if (!snapshot || snapshot.captainId !== expectedCaptainId) {
    throw new Error('PRICING_SNAPSHOT_CAPTAIN_MISMATCH');
  }
  const rates = [snapshot.perKmRate, snapshot.perMinuteRate, snapshot.minimumFare];
  if (rates.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0)) {
    throw new Error('INVALID_PRICING_NUMERIC_FIELDS');
  }
  if (
    snapshot.shortTripMaxMeters !== null &&
    (typeof snapshot.shortTripMaxMeters !== 'number' ||
      !Number.isFinite(snapshot.shortTripMaxMeters) ||
      snapshot.shortTripMaxMeters < 0)
  ) {
    throw new Error('INVALID_SHORT_TRIP_MAX_METERS');
  }
  if (
    snapshot.optionalShareDiscountPercent !== null &&
    (typeof snapshot.optionalShareDiscountPercent !== 'number' ||
      !Number.isFinite(snapshot.optionalShareDiscountPercent) ||
      snapshot.optionalShareDiscountPercent < 0 ||
      snapshot.optionalShareDiscountPercent > 100)
  ) {
    throw new Error('INVALID_OPTIONAL_SHARE_DISCOUNT');
  }
  if (typeof snapshot.frozenAt !== 'string' || !Number.isFinite(Date.parse(snapshot.frozenAt))) {
    throw new Error('INVALID_FROZEN_AT_TIMESTAMP');
  }
  const normalizedCurrency = snapshot.currencyCode !== undefined ? snapshot.currencyCode.trim().toUpperCase() : undefined;
  if (normalizedCurrency !== undefined && !/^[A-Z]{3}$/.test(normalizedCurrency)) {
    throw new Error('INVALID_CURRENCY_CODE');
  }
  if (snapshot.minorUnitsPerMajor !== undefined && snapshot.minorUnitsPerMajor !== 100 && snapshot.minorUnitsPerMajor !== 1000) {
    throw new Error('INVALID_MINOR_UNITS_PER_MAJOR');
  }
  return Object.freeze({ ...snapshot, ...(normalizedCurrency ? { currencyCode: normalizedCurrency } : {}) });
}

export function validateStrictReservationPayload(
  input: StrictReservationPayloadInput,
  maxSeatsCap: number = CORIDE_MAX_SEATS_SANITY_CAP,
  maxConsentBytes: number = CORIDE_MAX_CONSENT_JSON_BYTES,
): StrictReservationGuardResult {
  if (typeof input.idempotencyKey !== 'string' || !STRICT_IDEMPOTENCY_REGEX.test(input.idempotencyKey.trim())) {
    return { valid: false, errorCode: 'INVALID_IDEMPOTENCY_KEY' };
  }

  if (input.rawBody && containsForbiddenClientPricingKey(input.rawBody)) {
    return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  }

  if (
    typeof input.seatsRequested !== 'number' ||
    !Number.isInteger(input.seatsRequested) ||
    input.seatsRequested <= 0 ||
    input.seatsRequested > maxSeatsCap
  ) {
    return { valid: false, errorCode: 'INVALID_SEATS_REQUESTED' };
  }

  if (!input.consentSnapshot || typeof input.consentSnapshot !== 'object' || Array.isArray(input.consentSnapshot)) {
    return { valid: false, errorCode: 'INVALID_CONSENT_SNAPSHOT' };
  }

  const record = input.consentSnapshot as Record<string, unknown>;
  if (containsForbiddenClientPricingKey(record)) {
    return { valid: false, errorCode: 'FORBIDDEN_CLIENT_PRICING_FIELD' };
  }

  let serialized = '';
  try {
    serialized = JSON.stringify(record);
  } catch {
    return { valid: false, errorCode: 'INVALID_CONSENT_SNAPSHOT' };
  }

  const byteLength = getUtf8ByteLength(serialized);
  if (byteLength === 0 || serialized === '{}' || byteLength > maxConsentBytes) {
    return { valid: false, errorCode: 'INVALID_CONSENT_SNAPSHOT_SIZE' };
  }

  if (record.explicitlyConsented !== true) {
    return { valid: false, errorCode: 'MISSING_EXPLICIT_CONSENT' };
  }

  if (!isCompleteConsentSnapshot(record, input.expectedPassengerId, input.expectedTripId)) {
    return { valid: false, errorCode: 'INCOMPLETE_CONSENT_SNAPSHOT' };
  }

  const hasAtomicId = record.riderAtomicId !== undefined && record.riderAtomicId !== null;
  const hasAtomicSeq = record.riderAtomicSeq !== undefined && record.riderAtomicSeq !== null;
  if (hasAtomicId !== hasAtomicSeq) {
    return { valid: false, errorCode: 'INVALID_RIDER_ATOMIC_REF' };
  }
  if (hasAtomicId) {
    const trimmedId = typeof record.riderAtomicId === 'string' ? record.riderAtomicId.trim() : '';
    const seq = record.riderAtomicSeq;
    if (
      trimmedId.length === 0 ||
      trimmedId.length > 128 ||
      typeof seq !== 'number' ||
      !Number.isInteger(seq) ||
      !Number.isSafeInteger(seq) ||
      seq < 1 ||
      seq > 999_999_999
    ) {
      return { valid: false, errorCode: 'INVALID_RIDER_ATOMIC_REF' };
    }
  }
  if (record.adExchangeConsentId !== undefined && record.adExchangeConsentId !== null) {
    if (typeof record.adExchangeConsentId !== 'string' || !STRICT_UUID_REGEX.test(record.adExchangeConsentId.trim())) {
      return { valid: false, errorCode: 'INVALID_RIDER_ATOMIC_REF' };
    }
  }

  return {
    valid: true,
    seatsRequested: input.seatsRequested,
    consentByteLength: byteLength,
  };
}

export type BoundedJsonResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; statusCode: 400 | 413; reason: 'INVALID_JSON_BODY' | 'PAYLOAD_TOO_LARGE' };

/**
 * Reads a Request JSON body with a strict streaming UTF-8 byte cap before JSON.parse
 * so chunked or missing Content-Length payloads abort immediately without full memory buffering.
 */
export async function readBoundedJsonBody(
  req: Request,
  maxBytes = 8192,
): Promise<BoundedJsonResult> {
  const declaredLen = Number(req.headers.get('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return { ok: false, statusCode: 413, reason: 'PAYLOAD_TOO_LARGE' };
  }

  let rawText = '';
  try {
    if (req.body && typeof req.body.getReader === 'function') {
      const reader = req.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: false });
      let totalBytes = 0;
      const chunks: string[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, statusCode: 413, reason: 'PAYLOAD_TOO_LARGE' };
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      rawText = chunks.join('');
    } else {
      rawText = await req.text();
      if (getUtf8ByteLength(rawText) > maxBytes) {
        return { ok: false, statusCode: 413, reason: 'PAYLOAD_TOO_LARGE' };
      }
    }
  } catch {
    return { ok: false, statusCode: 400, reason: 'INVALID_JSON_BODY' };
  }

  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, statusCode: 400, reason: 'INVALID_JSON_BODY' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, statusCode: 400, reason: 'INVALID_JSON_BODY' };
  }
}

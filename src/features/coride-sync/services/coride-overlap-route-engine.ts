/**
 * Co-Ride Sync — Independent Rider Route-Link & Multi-Overlap Segment Discount Engine (CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17).
 * - Each rider founds an independent trip from their own route link (separate origin, destination, independent base fare).
 * - Riders NEVER propose, negotiate, or set prices/discounts; they only select from captain offers.
 * - During Co-Ride Sync, captain merges overlapping corridors while preserving every rider's independent route.
 * - Captain-defined S×S matrix (or optional scalar) discounts apply ONLY on overlapping intervals (k >= 2);
 *   solo intervals (k = 1) stay at 100% captain tariff (0% discount, 0% platform commission).
 * 100% browser-safe (pure Web runtime, zero server builtins, zero LLM).
 */

import { safeFiniteNumber } from '../browser-safe-utils';
import type { CaptainPricingSnapshot, LatLngPoint } from '../types';
import { lookupMatrixSharedDiscountPercent, type SharedRideDiscountMatrix } from './coride-seat-capacity-and-matrix';
import { buildCorideDoctrineEnvelope, type CorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { DEFAULT_MINOR_UNITS_PER_MAJOR, fromMinorCurrencyUnits, toMinorCurrencyUnits } from './phase4-pricing-and-boarding';
import { formatMinorCurrencyArabic, resolveCurrencyFormatConfig, type CorideStatementLegInput } from './coride-statement-engine';
import { containsForbiddenClientPricingKey } from './strict-payload-guard';

export const CORIDE_OVERLAP_LABELS_AR = Object.freeze({
  headerTitle: 'ملخص دمج المسارات المستقلة واحتساب خصم التقاطع',
  independenceNotice: 'كل راكب يحتفظ برابط مساره المستقل ونقطة بدايته ونهايته وقيمته الأصلية المنفصلة.',
  captainOnlyPricingNotice: 'الراكب لا يقدّم سعراً ولا يفاوض ولا يحدّد خصماً؛ الاختيار حصراً من عروض ونسب خصم الكابتن.',
  soloIntervalLabel: 'مقطع منفرد (بدون خصم 0%)',
  sharedIntervalPrefix: 'مقطع تقاطع مشترك',
  ridersUnit: 'ركاب',
  discountLabel: 'خصم الكابتن',
  baseFareLabel: 'القيمة المنفصلة قبل التقاطع',
  finalFareLabel: 'الصافي بعد خصم التقاطع',
  savingsLabel: 'قيمة وفر المزامنة',
  zeroCommissionLabel: 'عمولة الشبكة: 0%',
});

export interface IndependentRiderRouteInput {
  readonly requestId: string;
  readonly riderId: string;
  readonly riderOrderIndex: number;
  readonly routeLinkUrl: string;
  readonly origin: Readonly<LatLngPoint>;
  readonly destination: Readonly<LatLngPoint>;
  readonly startCorridorMeters: number;
  readonly endCorridorMeters: number;
  readonly durationSeconds: number;
  readonly rawClientPayload?: Record<string, unknown>;
}

export interface IndependentRiderRouteRecord {
  readonly requestId: string;
  readonly riderId: string;
  readonly riderOrderIndex: number;
  readonly routeLinkUrl: string;
  readonly origin: Readonly<LatLngPoint>;
  readonly destination: Readonly<LatLngPoint>;
  readonly startCorridorMeters: number;
  readonly endCorridorMeters: number;
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly routeIndependencePreserved: true;
  readonly riderNeverProposesOrNegotiatesPrice: true;
}

export interface AtomicCorridorIntervalSlice {
  readonly startMeters: number;
  readonly endMeters: number;
  readonly lengthMeters: number;
  readonly concurrentRidersCount: number;
  readonly activeRequestIds: readonly string[];
  readonly appliedDiscountPercent: number;
  readonly discountSource: 'MATRIX_SXS' | 'SCALAR_OPTIONAL' | 'NONE';
  readonly segmentBaseMinor: number;
  readonly segmentFinalMinor: number;
}

export interface RiderOverlapSettlement {
  readonly requestId: string;
  readonly riderId: string;
  readonly riderOrderIndex: number;
  readonly routeLinkUrl: string;
  readonly origin: Readonly<LatLngPoint>;
  readonly destination: Readonly<LatLngPoint>;
  readonly startCorridorMeters: number;
  readonly endCorridorMeters: number;
  readonly totalDistanceMeters: number;
  readonly soloDistanceMeters: number;
  readonly sharedDistanceMeters: number;
  readonly maxConcurrentRiders: number;
  readonly atomicSlices: readonly AtomicCorridorIntervalSlice[];
  readonly currencyCode: string;
  readonly minorUnitsPerMajor: 100 | 1000;
  readonly independentBaseFareMinor: number;
  readonly finalFareMinor: number;
  readonly discountSavingsMinor: number;
  readonly effectiveWeightedDiscountPercent: number;
  readonly independentBaseFareMajor: number;
  readonly finalFareMajor: number;
  readonly routeIndependencePreserved: true;
  readonly riderNeverProposesOrNegotiatesPrice: true;
  readonly platformCommissionMinor: 0;
  readonly platformImposedDiscountPercent: 0;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface MergedCorridorOverlapResult {
  readonly tripId: string;
  readonly captainId: string;
  readonly currencyCode: string;
  readonly minorUnitsPerMajor: 100 | 1000;
  readonly corridorBreakpointsMeters: readonly number[];
  readonly riderSettlements: readonly RiderOverlapSettlement[];
  readonly totalCaptainGrossMinor: number;
  readonly totalCaptainNetMinor: number;
  readonly totalSyncDiscountMinor: number;
  readonly platformCommissionTotalMinor: 0;
  readonly riderPriceNegotiationAllowed: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

function isValidRouteLinkUrl(url: string): boolean {
  const t = url.trim();
  return Boolean(t) && t.length <= 2048 && /^https?:\/\/[^\s]+$/i.test(t);
}

/** Validates and freezes a single rider's independent route founded from their own route link (blocks any rider pricing/bid fields). */
export function createIndependentRiderRouteRecord(input: IndependentRiderRouteInput): IndependentRiderRouteRecord {
  if (input.rawClientPayload && containsForbiddenClientPricingKey(input.rawClientPayload)) {
    throw new Error('RIDER_PRICE_OR_NEGOTIATION_FORBIDDEN');
  }
  const requestId = input.requestId.trim();
  const riderId = input.riderId.trim();
  const routeLinkUrl = input.routeLinkUrl.trim();
  if (!requestId || !riderId) throw new RangeError('INVALID_RIDER_ROUTE_IDENTITY');
  if (!isValidRouteLinkUrl(routeLinkUrl)) throw new RangeError('INVALID_RIDER_ROUTE_LINK_URL');
  if (!Number.isInteger(input.riderOrderIndex) || input.riderOrderIndex < 1) throw new RangeError('INVALID_RIDER_ORDER_INDEX');
  const startM = Math.round(safeFiniteNumber(input.startCorridorMeters, -1));
  const endM = Math.round(safeFiniteNumber(input.endCorridorMeters, -1));
  const durS = Math.round(safeFiniteNumber(input.durationSeconds, -1));
  if (startM < 0 || endM <= startM) throw new RangeError('INVALID_CORRIDOR_INTERVAL_BOUNDS');
  if (durS < 0) throw new RangeError('INVALID_ROUTE_DURATION_SECONDS');

  return Object.freeze({
    requestId, riderId, riderOrderIndex: input.riderOrderIndex, routeLinkUrl,
    origin: Object.freeze({ lat: input.origin.lat, lng: input.origin.lng }),
    destination: Object.freeze({ lat: input.destination.lat, lng: input.destination.lng }),
    startCorridorMeters: startM, endCorridorMeters: endM, distanceMeters: endM - startM, durationSeconds: durS,
    routeIndependencePreserved: true as const, riderNeverProposesOrNegotiatesPrice: true as const,
  });
}

function resolveSliceCaptainDiscount(params: {
  concurrentCount: number;
  riderOrderIndex: number;
  matrix?: SharedRideDiscountMatrix | null;
  optionalShareDiscountPercent: number | null;
}): { percent: number; source: 'MATRIX_SXS' | 'SCALAR_OPTIONAL' | 'NONE' } {
  if (params.concurrentCount < 2) return { percent: 0, source: 'NONE' };
  if (params.matrix) {
    const effectiveOrder = Math.min(params.riderOrderIndex, params.concurrentCount);
    const pct = lookupMatrixSharedDiscountPercent(params.matrix, effectiveOrder, params.concurrentCount);
    return pct > 0 ? { percent: pct, source: 'MATRIX_SXS' } : { percent: 0, source: 'NONE' };
  }
  const scalar = params.optionalShareDiscountPercent;
  if (typeof scalar === 'number' && Number.isFinite(scalar) && scalar > 0) {
    return { percent: Math.min(100, Math.max(0, Number(scalar.toFixed(2)))), source: 'SCALAR_OPTIONAL' };
  }
  return { percent: 0, source: 'NONE' };
}

/**
 * Sweep-line partition across merged independent rider routes on a captain's corridor.
 * Example: R1 [P1->P5], R2 [P1->P3], R3 [P2->P4] produces atomic slices:
 * [P1..P2] (k=2), [P2..P3] (k=3), [P3..P4] (k=2), [P4..P5] (k=1 solo 0%).
 */
export function computeMergedCorridorOverlapSettlement(params: {
  tripId: string;
  captainId: string;
  pricingRule: Pick<CaptainPricingSnapshot, 'perKmRate' | 'perMinuteRate' | 'minimumFare' | 'optionalShareDiscountPercent' | 'currencyCode' | 'minorUnitsPerMajor'>;
  sharedDiscountMatrix?: SharedRideDiscountMatrix | null;
  riderRoutes: readonly IndependentRiderRouteInput[];
}): MergedCorridorOverlapResult {
  const tripId = params.tripId.trim();
  const captainId = params.captainId.trim();
  if (!tripId || !captainId) throw new RangeError('INVALID_TRIP_OR_CAPTAIN_ID');
  if (!Array.isArray(params.riderRoutes) || params.riderRoutes.length === 0) throw new RangeError('AT_LEAST_ONE_RIDER_ROUTE_REQUIRED');

  const normalizedRoutes = params.riderRoutes.map((r) => createIndependentRiderRouteRecord(r));
  const seenReq = new Set<string>();
  for (const r of normalizedRoutes) {
    if (seenReq.has(r.requestId)) throw new RangeError('DUPLICATE_RIDER_REQUEST_ID');
    seenReq.add(r.requestId);
  }

  const cfg = resolveCurrencyFormatConfig(params.pricingRule.currencyCode, params.pricingRule.minorUnitsPerMajor);
  const scale = cfg.minorUnitsPerMajor || DEFAULT_MINOR_UNITS_PER_MAJOR;
  const perKmMinor = toMinorCurrencyUnits(params.pricingRule.perKmRate, scale);
  const perMinMinor = toMinorCurrencyUnits(params.pricingRule.perMinuteRate, scale);
  const minFareMinor = toMinorCurrencyUnits(params.pricingRule.minimumFare, scale);

  const bpSet = new Set<number>();
  for (const r of normalizedRoutes) { bpSet.add(r.startCorridorMeters); bpSet.add(r.endCorridorMeters); }
  const breakpoints = Array.from(bpSet).sort((a, b) => a - b);

  const rawIntervals: Array<{ start: number; end: number; length: number; active: IndependentRiderRouteRecord[] }> = [];
  for (let i = 0; i < breakpoints.length - 1; i += 1) {
    const start = breakpoints[i];
    const end = breakpoints[i + 1];
    if (end <= start) continue;
    const active = normalizedRoutes.filter((r) => r.startCorridorMeters <= start && r.endCorridorMeters >= end);
    if (active.length > 0) rawIntervals.push({ start, end, length: end - start, active });
  }

  const doctrine = buildCorideDoctrineEnvelope();
  const settlements: RiderOverlapSettlement[] = [];
  let totalCaptainGrossMinor = 0;
  let totalCaptainNetMinor = 0;

  for (const route of normalizedRoutes) {
    const slices: AtomicCorridorIntervalSlice[] = [];
    let soloDistanceMeters = 0;
    let sharedDistanceMeters = 0;
    let maxConcurrentRiders = 1;
    let rawBaseSumMinor = 0;
    let rawFinalSumMinor = 0;

    for (const seg of rawIntervals) {
      if (!seg.active.some((a) => a.requestId === route.requestId)) continue;
      const k = seg.active.length;
      if (k > maxConcurrentRiders) maxConcurrentRiders = k;
      if (k === 1) soloDistanceMeters += seg.length;
      else sharedDistanceMeters += seg.length;

      const sliceDurationSec = Math.round((route.durationSeconds * seg.length) / route.distanceMeters);
      const segBaseMinor = Math.round((seg.length * perKmMinor) / 1000) + Math.round((sliceDurationSec * perMinMinor) / 60);
      const disc = resolveSliceCaptainDiscount({
        concurrentCount: k, riderOrderIndex: route.riderOrderIndex,
        matrix: params.sharedDiscountMatrix, optionalShareDiscountPercent: params.pricingRule.optionalShareDiscountPercent,
      });
      const segFinalMinor = Math.round((segBaseMinor * (10_000 - Math.round(disc.percent * 100))) / 10_000);
      rawBaseSumMinor += segBaseMinor;
      rawFinalSumMinor += segFinalMinor;

      slices.push(Object.freeze({
        startMeters: seg.start, endMeters: seg.end, lengthMeters: seg.length, concurrentRidersCount: k,
        activeRequestIds: Object.freeze(seg.active.map((a) => a.requestId)),
        appliedDiscountPercent: disc.percent, discountSource: disc.source,
        segmentBaseMinor: segBaseMinor, segmentFinalMinor: segFinalMinor,
      }));
    }

    const independentBaseFareMinor = Math.max(minFareMinor, rawBaseSumMinor);
    const finalFareMinor = Math.max(minFareMinor, rawFinalSumMinor);
    const discountSavingsMinor = Math.max(0, independentBaseFareMinor - finalFareMinor);
    const effectiveWeightedDiscountPercent = independentBaseFareMinor > 0
      ? Number(((discountSavingsMinor / independentBaseFareMinor) * 100).toFixed(2)) : 0;

    totalCaptainGrossMinor += independentBaseFareMinor;
    totalCaptainNetMinor += finalFareMinor;

    settlements.push(Object.freeze({
      requestId: route.requestId, riderId: route.riderId, riderOrderIndex: route.riderOrderIndex,
      routeLinkUrl: route.routeLinkUrl, origin: route.origin, destination: route.destination,
      startCorridorMeters: route.startCorridorMeters, endCorridorMeters: route.endCorridorMeters,
      totalDistanceMeters: route.distanceMeters, soloDistanceMeters, sharedDistanceMeters, maxConcurrentRiders,
      atomicSlices: Object.freeze(slices), currencyCode: cfg.currencyCode, minorUnitsPerMajor: scale,
      independentBaseFareMinor, finalFareMinor, discountSavingsMinor, effectiveWeightedDiscountPercent,
      independentBaseFareMajor: fromMinorCurrencyUnits(independentBaseFareMinor, scale),
      finalFareMajor: fromMinorCurrencyUnits(finalFareMinor, scale),
      routeIndependencePreserved: true as const, riderNeverProposesOrNegotiatesPrice: true as const,
      platformCommissionMinor: 0 as const, platformImposedDiscountPercent: 0 as const, doctrine,
    }));
  }

  return Object.freeze({
    tripId, captainId, currencyCode: cfg.currencyCode, minorUnitsPerMajor: scale,
    corridorBreakpointsMeters: Object.freeze(breakpoints), riderSettlements: Object.freeze(settlements),
    totalCaptainGrossMinor, totalCaptainNetMinor,
    totalSyncDiscountMinor: Math.max(0, totalCaptainGrossMinor - totalCaptainNetMinor),
    platformCommissionTotalMinor: 0 as const, riderPriceNegotiationAllowed: false as const, doctrine,
  });
}

/** Converts an independent rider overlap settlement into a unified statement leg for CorideSovereignStatementCard. */
export function toStatementLegFromOverlapSettlement(params: {
  legId: string;
  tripId: string;
  reservationId: string;
  agreementVersion: string;
  settledAt: string;
  settlement: RiderOverlapSettlement;
  riderAtomicRefLabel?: string | null;
}): CorideStatementLegInput {
  const s = params.settlement;
  return Object.freeze({
    legId: params.legId, tripId: params.tripId, reservationId: params.reservationId,
    riderAtomicRefLabel: params.riderAtomicRefLabel ?? null,
    agreementVersion: params.agreementVersion, settledAt: params.settledAt,
    soloDistanceMeters: s.soloDistanceMeters, sharedDistanceMeters: s.sharedDistanceMeters,
    baseFareMinor: s.independentBaseFareMinor, appliedDiscountPercent: s.effectiveWeightedDiscountPercent,
    finalFareMinor: s.finalFareMinor, currencyCode: s.currencyCode, minorUnitsPerMajor: s.minorUnitsPerMajor,
  });
}

/** Produces a pure Arabic translation summary of the merged overlap settlement (zero PII, zero LLM). */
export function formatOverlapSettlementSummaryArabic(result: MergedCorridorOverlapResult): string {
  const L = CORIDE_OVERLAP_LABELS_AR;
  const lines = [`${L.headerTitle} — ${L.zeroCommissionLabel}`, L.independenceNotice, L.captainOnlyPricingNotice];
  for (const r of result.riderSettlements) {
    const baseStr = formatMinorCurrencyArabic(r.independentBaseFareMinor, r.currencyCode, r.minorUnitsPerMajor);
    const finalStr = formatMinorCurrencyArabic(r.finalFareMinor, r.currencyCode, r.minorUnitsPerMajor);
    const sliceText = r.atomicSlices
      .map((sl) =>
        sl.concurrentRidersCount === 1
          ? `[${sl.startMeters}م–${sl.endMeters}م: ${L.soloIntervalLabel}]`
          : `[${sl.startMeters}م–${sl.endMeters}م: ${L.sharedIntervalPrefix} (${sl.concurrentRidersCount} ${L.ridersUnit}) · ${L.discountLabel} ${sl.appliedDiscountPercent}%]`,
      )
      .join(' + ');
    lines.push(`الراكب #${r.riderOrderIndex} (${r.requestId}): ${L.baseFareLabel} ${baseStr} → ${L.finalFareLabel} ${finalStr} | ${sliceText}`);
  }
  return lines.join('\n');
}

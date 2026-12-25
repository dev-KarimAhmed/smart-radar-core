/**
 * Co-Ride Sync — Rider Atomic Multi-Request Tracker & Option-B Neutral Pending-Consent Resolver (OP-CORIDE-0028).
 * Tracks rider requests via (rider_atomic_id + monotonic atomicSeq), compares route coordinates/heading and
 * execution time windows, and closes unselected/incompatible pending captain links via neutral technical reasons.
 * 100% browser-safe (pure Web runtime, zero server builtins, zero LLM, 0% commission/discount/penalty, zero dispute intervention).
 */

import type { LatLngPoint } from '../types';
import { computeCorideH3Cell, isValidGeoCoordinate } from './h3-spatial';
import { angularHeadingDeltaDegrees, computeSegmentBearingDegrees, haversineMeters } from './route-geometry';
import { buildCorideDoctrineEnvelope, type CorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import type { RiderAdRequest } from './coride-ad-exchange';

export type NeutralPendingClosureReason = 'SESSION_STATE_SUPERSEDED' | 'ROUTE_OR_TIME_WINDOW_MISMATCH' | 'STALE_OFFER_STATE';
export type PendingOfferResolutionAction = 'CLOSE_PENDING_NEUTRAL' | 'KEEP_SELECTED_ACTIVE' | 'KEEP_ACTIVE_INDEPENDENT';

/** Single Source of Truth for neutral Arabic technical closure notices (zero blame, zero dispute framing). */
export const CORIDE_NEUTRAL_CLOSURE_LABELS_AR: Readonly<Record<NeutralPendingClosureReason, string>> = Object.freeze({
  SESSION_STATE_SUPERSEDED: 'تم تحديث حالة الجلسة بطلب أو اختيار أحدث؛ أُغلق الارتباط المعلّق تقنياً لحماية جاهزيتك.',
  ROUTE_OR_TIME_WINDOW_MISMATCH: 'لم تعد إحداثيات المسار أو النافذة الزمنية للطلب متوافقة مع العرض المعلّق؛ أُغلق الارتباط تقنياً.',
  STALE_OFFER_STATE: 'انتهت صلاحية حالة العرض المعلّق تقنياً؛ تم تحرير الشاشة لحماية جاهزيتك.',
});

export const DEFAULT_ROUTE_MATCH_THRESHOLDS = Object.freeze({ maxOriginDeltaMeters: 500, maxDestinationDeltaMeters: 500, maxHeadingDeltaDegrees: 35 });
export const DEFAULT_TIME_OVERLAP_BUFFER_MS = 5 * 60 * 1000;
export const DEFAULT_PENDING_OFFER_TTL_MS = 3 * 60 * 1000;

export interface RiderAtomicReference { readonly riderAtomicId: string; readonly atomicSeq: number; readonly canonicalKey: string; }

export interface RiderRequestSpatiotemporalSnapshot {
  readonly requestId: string;
  readonly riderAtomicId: string;
  readonly riderAtomicSeq: number;
  readonly origin: Readonly<LatLngPoint>;
  readonly destination: Readonly<LatLngPoint>;
  readonly executionStartAt: string;
  readonly estimatedDurationSeconds: number;
}

export interface RouteComparisonResult {
  readonly valid: boolean;
  readonly originDeltaMeters: number;
  readonly destinationDeltaMeters: number;
  readonly bearingADegrees: number;
  readonly bearingBDegrees: number;
  readonly headingDeltaDegrees: number;
  readonly sameOriginH3: boolean;
  readonly sameDestinationH3: boolean;
  readonly sameCorridorAndDirection: boolean;
}

export interface TimeWindowComparisonResult {
  readonly valid: boolean;
  readonly startAMs: number;
  readonly endAMs: number;
  readonly startBMs: number;
  readonly endBMs: number;
  readonly startTimeDeltaMs: number;
  readonly overlapDurationMs: number;
  readonly intervalsOverlap: boolean;
}

export interface PendingCaptainOfferLink extends RiderRequestSpatiotemporalSnapshot {
  readonly offerLinkId: string;
  readonly adId: string;
  readonly captainId: string;
  readonly offerCreatedAt: string;
  readonly offerExpiresAt?: string;
}

export interface PendingOfferResolutionDecision {
  readonly offerLinkId: string;
  readonly adId: string;
  readonly captainId: string;
  readonly riderAtomicId: string;
  readonly pendingAtomicSeq: number;
  readonly activeAtomicSeq: number;
  readonly action: PendingOfferResolutionAction;
  readonly neutralTechnicalReason: NeutralPendingClosureReason | null;
  readonly neutralDisplayNoticeAr: string | null;
  readonly routeComparison: RouteComparisonResult;
  readonly timeComparison: TimeWindowComparisonResult;
  readonly captainProtectedFromHang: true;
  readonly intervenesInDisputes: false;
  readonly penalizesUsers: false;
  readonly suppressesOrShadowbansUsers: false;
  readonly imposesOperationalRestrictionsOnUsers: false;
  readonly platformCommissionPercent: 0;
  readonly platformImposedDiscountPercent: 0;
  readonly platformImposedPenaltyAmount: 0;
  readonly piiStripped: true;
  readonly llmUsed: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface NeutralPendingClosureAuditEvent {
  readonly actionType: 'PENDING_CONSENT_NEUTRAL_CLOSURE';
  readonly offerLinkId: string;
  readonly adId: string;
  readonly captainId: string;
  readonly riderAtomicKey: string;
  readonly activeAtomicKey: string;
  readonly neutralTechnicalReason: NeutralPendingClosureReason;
  readonly recordedAt: string;
  readonly captainProtectedFromHang: true;
  readonly intervenesInDisputes: false;
  readonly penalizesUsers: false;
  readonly platformCommissionPercent: 0;
  readonly piiStripped: true;
  readonly llmUsed: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

export function isValidRiderAtomicId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id.trim().length <= 128;
}

export function isValidAtomicSequence(seq: unknown): seq is number {
  return typeof seq === 'number' && Number.isInteger(seq) && seq >= 1 && Number.isSafeInteger(seq);
}

/** Creates an immutable RiderAtomicReference (rider_atomic_id + monotonic positive integer atomicSeq). */
export function createRiderAtomicReference(riderAtomicId: string, atomicSeq = 1): RiderAtomicReference {
  if (!isValidRiderAtomicId(riderAtomicId)) throw new RangeError('VALID_RIDER_ATOMIC_ID_REQUIRED');
  if (!isValidAtomicSequence(atomicSeq)) throw new RangeError('VALID_MONOTONIC_ATOMIC_SEQ_REQUIRED');
  const trimmed = riderAtomicId.trim();
  return Object.freeze({ riderAtomicId: trimmed, atomicSeq, canonicalKey: `${trimmed}#${atomicSeq}` });
}

/** Advances a rider's atomic reference monotonically (+1) without mutating the prior reference. */
export function advanceRiderAtomicSequence(current: RiderAtomicReference): RiderAtomicReference {
  if (!current || !isValidRiderAtomicId(current.riderAtomicId) || !isValidAtomicSequence(current.atomicSeq)) {
    throw new RangeError('INVALID_CURRENT_RIDER_ATOMIC_REFERENCE');
  }
  return createRiderAtomicReference(current.riderAtomicId, current.atomicSeq + 1);
}

/** Extracts a validated spatiotemporal snapshot from a RiderAdRequest carrying atomic tracking metadata. */
export function extractRiderSpatiotemporalSnapshot(request: RiderAdRequest): RiderRequestSpatiotemporalSnapshot {
  if (!isValidRiderAtomicId(request.riderAtomicId) || !isValidAtomicSequence(request.riderAtomicSeq)) {
    throw new RangeError('RIDER_REQUEST_MISSING_ATOMIC_REFERENCE');
  }
  const executionStartAt = request.executionStartAt ?? request.createdAt;
  if (!Number.isFinite(Date.parse(executionStartAt))) throw new RangeError('INVALID_EXECUTION_START_TIMESTAMP');
  if (!Number.isFinite(request.estimatedDurationSeconds) || request.estimatedDurationSeconds <= 0) {
    throw new RangeError('INVALID_ESTIMATED_DURATION_SECONDS');
  }
  return Object.freeze({
    requestId: request.requestId,
    riderAtomicId: request.riderAtomicId.trim(),
    riderAtomicSeq: request.riderAtomicSeq,
    origin: request.origin,
    destination: request.destination,
    executionStartAt,
    estimatedDurationSeconds: request.estimatedDurationSeconds,
  });
}

/** Compares two rider requests by origin/destination coordinates, H3 res-9 cells, and compass bearing (Fail-Closed). */
export function compareRiderRequestRoutes(
  reqA: { readonly origin: LatLngPoint; readonly destination: LatLngPoint },
  reqB: { readonly origin: LatLngPoint; readonly destination: LatLngPoint },
  thresholds: { maxOriginDeltaMeters?: number; maxDestinationDeltaMeters?: number; maxHeadingDeltaDegrees?: number } = {},
): RouteComparisonResult {
  const maxOrig = thresholds.maxOriginDeltaMeters ?? DEFAULT_ROUTE_MATCH_THRESHOLDS.maxOriginDeltaMeters;
  const maxDest = thresholds.maxDestinationDeltaMeters ?? DEFAULT_ROUTE_MATCH_THRESHOLDS.maxDestinationDeltaMeters;
  const maxHead = thresholds.maxHeadingDeltaDegrees ?? DEFAULT_ROUTE_MATCH_THRESHOLDS.maxHeadingDeltaDegrees;
  const coordsOk =
    isValidGeoCoordinate(reqA?.origin?.lat, reqA?.origin?.lng) &&
    isValidGeoCoordinate(reqA?.destination?.lat, reqA?.destination?.lng) &&
    isValidGeoCoordinate(reqB?.origin?.lat, reqB?.origin?.lng) &&
    isValidGeoCoordinate(reqB?.destination?.lat, reqB?.destination?.lng);
  const thresholdsOk = Number.isFinite(maxOrig) && maxOrig >= 0 && Number.isFinite(maxDest) && maxDest >= 0 && Number.isFinite(maxHead) && maxHead >= 0;

  if (!coordsOk || !thresholdsOk) {
    return Object.freeze({
      valid: false, originDeltaMeters: Number.POSITIVE_INFINITY, destinationDeltaMeters: Number.POSITIVE_INFINITY,
      bearingADegrees: 0, bearingBDegrees: 0, headingDeltaDegrees: 180,
      sameOriginH3: false, sameDestinationH3: false, sameCorridorAndDirection: false,
    });
  }

  const originDeltaMeters = Math.round(haversineMeters(reqA.origin, reqB.origin));
  const destinationDeltaMeters = Math.round(haversineMeters(reqA.destination, reqB.destination));
  const bearingADegrees = computeSegmentBearingDegrees(reqA.origin, reqA.destination);
  const bearingBDegrees = computeSegmentBearingDegrees(reqB.origin, reqB.destination);
  const headingDeltaDegrees = Number(angularHeadingDeltaDegrees(bearingADegrees, bearingBDegrees).toFixed(2));
  const sameOriginH3 = computeCorideH3Cell(reqA.origin.lat, reqA.origin.lng) === computeCorideH3Cell(reqB.origin.lat, reqB.origin.lng);
  const sameDestinationH3 = computeCorideH3Cell(reqA.destination.lat, reqA.destination.lng) === computeCorideH3Cell(reqB.destination.lat, reqB.destination.lng);
  const sameCorridorAndDirection = originDeltaMeters <= maxOrig && destinationDeltaMeters <= maxDest && headingDeltaDegrees <= maxHead;

  return Object.freeze({ valid: true, originDeltaMeters, destinationDeltaMeters, bearingADegrees, bearingBDegrees, headingDeltaDegrees, sameOriginH3, sameDestinationH3, sameCorridorAndDirection });
}

/** Compares execution time windows [startMs, startMs + durationMs] of two rider requests (Fail-Closed). */
export function compareRiderRequestTimeWindows(
  reqA: { readonly executionStartAt: string; readonly estimatedDurationSeconds: number },
  reqB: { readonly executionStartAt: string; readonly estimatedDurationSeconds: number },
  overlapBufferMs = DEFAULT_TIME_OVERLAP_BUFFER_MS,
): TimeWindowComparisonResult {
  const startAMs = Date.parse(reqA?.executionStartAt);
  const startBMs = Date.parse(reqB?.executionStartAt);
  const durAOk = typeof reqA?.estimatedDurationSeconds === 'number' && Number.isFinite(reqA.estimatedDurationSeconds) && reqA.estimatedDurationSeconds > 0;
  const durBOk = typeof reqB?.estimatedDurationSeconds === 'number' && Number.isFinite(reqB.estimatedDurationSeconds) && reqB.estimatedDurationSeconds > 0;
  const bufOk = typeof overlapBufferMs === 'number' && Number.isFinite(overlapBufferMs) && overlapBufferMs >= 0;

  if (!Number.isFinite(startAMs) || !Number.isFinite(startBMs) || !durAOk || !durBOk || !bufOk) {
    return Object.freeze({
      valid: false, startAMs: Number.NaN, endAMs: Number.NaN, startBMs: Number.NaN, endBMs: Number.NaN,
      startTimeDeltaMs: Number.POSITIVE_INFINITY, overlapDurationMs: 0, intervalsOverlap: false,
    });
  }

  const endAMs = startAMs + Math.round(reqA.estimatedDurationSeconds * 1000);
  const endBMs = startBMs + Math.round(reqB.estimatedDurationSeconds * 1000);
  const startTimeDeltaMs = Math.abs(startAMs - startBMs);
  const overlapDurationMs = Math.max(0, Math.min(endAMs, endBMs) - Math.max(startAMs, startBMs));
  const intervalsOverlap = startAMs < endBMs + overlapBufferMs && startBMs < endAMs + overlapBufferMs;
  return Object.freeze({ valid: true, startAMs, endAMs, startBMs, endBMs, startTimeDeltaMs, overlapDurationMs, intervalsOverlap });
}

/** Option «B» Resolver: closes unselected or incompatible pending captain links via visible neutral technical reasons. */
export function resolvePendingCaptainConsentsOptionB(params: {
  activeRequest: RiderRequestSpatiotemporalSnapshot;
  pendingOffers: readonly PendingCaptainOfferLink[];
  selectedCaptainId?: string;
  selectedAdId?: string;
  nowMs?: number;
  offerTtlMs?: number;
  overlapBufferMs?: number;
  routeThresholds?: { maxOriginDeltaMeters?: number; maxDestinationDeltaMeters?: number; maxHeadingDeltaDegrees?: number };
}): readonly PendingOfferResolutionDecision[] {
  const { activeRequest, pendingOffers } = params;
  if (!isValidRiderAtomicId(activeRequest.riderAtomicId) || !isValidAtomicSequence(activeRequest.riderAtomicSeq)) {
    throw new RangeError('ACTIVE_REQUEST_ATOMIC_REFERENCE_REQUIRED');
  }
  const nowMs = params.nowMs ?? Date.now();
  const offerTtlMs = params.offerTtlMs ?? DEFAULT_PENDING_OFFER_TTL_MS;
  if (!Number.isFinite(nowMs) || !Number.isFinite(offerTtlMs) || offerTtlMs <= 0) throw new RangeError('INVALID_TIME_EVALUATION_PARAMS');

  const doctrine = buildCorideDoctrineEnvelope();
  const activeAtomicId = activeRequest.riderAtomicId.trim();
  const hasSelection = Boolean(params.selectedCaptainId?.trim() || params.selectedAdId?.trim());

  return Object.freeze(
    pendingOffers.map((pending) => {
      const routeComparison = compareRiderRequestRoutes(activeRequest, pending, params.routeThresholds);
      const timeComparison = compareRiderRequestTimeWindows(activeRequest, pending, params.overlapBufferMs);
      const createdMs = Date.parse(pending.offerCreatedAt);
      const expiresMs = pending.offerExpiresAt ? Date.parse(pending.offerExpiresAt) : createdMs + offerTtlMs;
      const stale = !Number.isFinite(createdMs) || !Number.isFinite(expiresMs) || nowMs > expiresMs || !isValidAtomicSequence(pending.riderAtomicSeq) || pending.riderAtomicId.trim() !== activeAtomicId;
      const matchesSelected = hasSelection && (!params.selectedCaptainId || pending.captainId === params.selectedCaptainId.trim()) && (!params.selectedAdId || pending.adId === params.selectedAdId.trim());

      let action: PendingOfferResolutionAction = 'KEEP_ACTIVE_INDEPENDENT';
      let reason: NeutralPendingClosureReason | null = null;
      if (stale) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'STALE_OFFER_STATE'; }
      else if (!routeComparison.valid || !timeComparison.valid) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'ROUTE_OR_TIME_WINDOW_MISMATCH'; }
      else if (!timeComparison.intervalsOverlap) {
        if (pending.requestId === activeRequest.requestId) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'ROUTE_OR_TIME_WINDOW_MISMATCH'; }
      } else if (matchesSelected) {
        if (!routeComparison.sameCorridorAndDirection) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'ROUTE_OR_TIME_WINDOW_MISMATCH'; }
        else if (pending.riderAtomicSeq < activeRequest.riderAtomicSeq) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'SESSION_STATE_SUPERSEDED'; }
        else { action = 'KEEP_SELECTED_ACTIVE'; }
      } else if (hasSelection) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'SESSION_STATE_SUPERSEDED'; }
      else if (!routeComparison.sameCorridorAndDirection) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'ROUTE_OR_TIME_WINDOW_MISMATCH'; }
      else if (pending.riderAtomicSeq < activeRequest.riderAtomicSeq) { action = 'CLOSE_PENDING_NEUTRAL'; reason = 'SESSION_STATE_SUPERSEDED'; }

      return Object.freeze({
        offerLinkId: pending.offerLinkId, adId: pending.adId, captainId: pending.captainId,
        riderAtomicId: activeAtomicId, pendingAtomicSeq: pending.riderAtomicSeq, activeAtomicSeq: activeRequest.riderAtomicSeq,
        action, neutralTechnicalReason: reason, neutralDisplayNoticeAr: reason ? CORIDE_NEUTRAL_CLOSURE_LABELS_AR[reason] : null,
        routeComparison, timeComparison,
        captainProtectedFromHang: true as const, intervenesInDisputes: false as const, penalizesUsers: false as const,
        suppressesOrShadowbansUsers: false as const, imposesOperationalRestrictionsOnUsers: false as const,
        platformCommissionPercent: 0 as const, platformImposedDiscountPercent: 0 as const, platformImposedPenaltyAmount: 0 as const,
        piiStripped: true as const, llmUsed: false as const, doctrine,
      });
    }),
  );
}

/** Builds a PII-free, doctrine-compliant audit event payload for coride_audit_events upon neutral Option-B closure. */
export function buildNeutralPendingClosureAuditEvent(decision: PendingOfferResolutionDecision, recordedAt = new Date().toISOString()): NeutralPendingClosureAuditEvent {
  if (decision.action !== 'CLOSE_PENDING_NEUTRAL' || !decision.neutralTechnicalReason) throw new RangeError('AUDIT_EVENT_REQUIRES_NEUTRAL_CLOSURE_DECISION');
  if (!Number.isFinite(Date.parse(recordedAt))) throw new RangeError('INVALID_AUDIT_TIMESTAMP');
  return Object.freeze({
    actionType: 'PENDING_CONSENT_NEUTRAL_CLOSURE' as const,
    offerLinkId: decision.offerLinkId, adId: decision.adId, captainId: decision.captainId,
    riderAtomicKey: `${decision.riderAtomicId}#${decision.pendingAtomicSeq}`,
    activeAtomicKey: `${decision.riderAtomicId}#${decision.activeAtomicSeq}`,
    neutralTechnicalReason: decision.neutralTechnicalReason, recordedAt,
    captainProtectedFromHang: true as const, intervenesInDisputes: false as const, penalizesUsers: false as const,
    platformCommissionPercent: 0 as const, piiStripped: true as const, llmUsed: false as const, doctrine: decision.doctrine,
  });
}

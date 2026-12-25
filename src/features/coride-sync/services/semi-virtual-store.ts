import crypto from 'node:crypto';
import {
  CORIDE_MAX_SEATS_SANITY_CAP, CORIDE_SCHEDULED_MAX_HOURS, CORIDE_SCHEDULED_MIN_HOURS,
  type AtomicReleaseResult, type AtomicReserveResult, type CaptainVehicleState,
  type CommitmentStage, type CorideAuditEventRecord, type CorideCaptainStateRecord,
  type CorideReservationRecord, type CorideScheduledPoolRecord, type CorideTripRecord,
  type CreateMasterTripInput, type EnqueueScheduledPoolInput, type LatLngPoint,
  type ReleaseSeatAtomicInput, type ReserveSeatAtomicInput, type RouteGeometrySnapshot,
} from '../types';
import { areConsentSnapshotsEquivalent } from '../browser-safe-utils';
import { isValidCorideConsentSnapshot, isValidCorideIdempotencyKey } from './coride-gate';
import { buildCorridorH3Cells, computeCorideH3Cell } from './h3-spatial';
import { evaluateVehicleStateTransition } from './phase4-state-and-schedule';
import { computeRouteGeometrySignature, decodePolylineToPoints, haversineMeters } from './route-geometry';
import { validateAndFreezeCaptainPricingSnapshot } from './strict-payload-guard';
import type { SharedRideDiscountMatrix } from './coride-seat-capacity-and-matrix';
import {
  buildReconciledSovereignStatement, calculateUnifiedLegFareBreakdown,
  type CorideStatementLegInput, type ReconciledCorideStatement, type UnifiedLegFareBreakdown,
} from './coride-statement-engine';

export type { CreateMasterTripInput, EnqueueScheduledPoolInput, ReleaseSeatAtomicInput, ReserveSeatAtomicInput };

const ACTIVE_RESERVATION_STAGES = new Set<CommitmentStage>(['OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const freezeConsentDeep = <T>(v: T): T => (v && typeof v === 'object' && !Object.isFrozen(v) ? (Object.freeze(v), Object.values(v as Record<string, unknown>).forEach((x) => freezeConsentDeep(x)), v) : v);

function parseOptionalAtomicMeta(src: { riderAtomicId?: unknown; riderAtomicSeq?: unknown; adExchangeConsentId?: unknown }):
  | { ok: true; riderAtomicId: string | null; riderAtomicSeq: number | null; adExchangeConsentId: string | null }
  | { ok: false } {
  const hasId = src.riderAtomicId !== undefined && src.riderAtomicId !== null;
  const hasSeq = src.riderAtomicSeq !== undefined && src.riderAtomicSeq !== null;
  if (hasId !== hasSeq) return { ok: false };
  let riderAtomicId: string | null = null; let riderAtomicSeq: number | null = null;
  if (hasId) {
    const trimmed = typeof src.riderAtomicId === 'string' ? src.riderAtomicId.trim() : '';
    const seq = src.riderAtomicSeq;
    if (!trimmed || trimmed.length > 128 || typeof seq !== 'number' || !Number.isInteger(seq) || !Number.isSafeInteger(seq) || seq < 1 || seq > 999_999_999) return { ok: false };
    riderAtomicId = trimmed; riderAtomicSeq = seq;
  }
  let adExchangeConsentId: string | null = null;
  if (src.adExchangeConsentId !== undefined && src.adExchangeConsentId !== null) {
    if (typeof src.adExchangeConsentId !== 'string' || !UUID_RE.test(src.adExchangeConsentId.trim())) return { ok: false };
    adExchangeConsentId = src.adExchangeConsentId.trim();
  }
  return { ok: true, riderAtomicId, riderAtomicSeq, adExchangeConsentId };
}

/** Isolated Semi-Virtual Store mirroring PostgreSQL RPC atomicity, H3 corridor indexing, user_blocks, and append-only audit events. */
export class SemiVirtualCorideStore {
  private readonly captainStates = new Map<string, CorideCaptainStateRecord>();
  private readonly trips = new Map<string, CorideTripRecord>();
  private readonly reservations = new Map<string, CorideReservationRecord>();
  private readonly reservationByIdempotency = new Map<string, string>();
  private readonly releaseByIdempotency = new Map<string, { reservationId: string; targetStage: string; result: Extract<AtomicReleaseResult, { ok: true }> }>();
  private readonly scheduledPool = new Map<string, CorideScheduledPoolRecord>();
  private readonly settledLegStatements = new Map<string, CorideStatementLegInput & { captainId: string; passengerId: string }>();
  private readonly auditEvents: CorideAuditEventRecord[] = [];
  private readonly userBlocks = new Set<string>();
  private txTail: Promise<void> = Promise.resolve();
  private runSerialized<T>(fn: () => Promise<T> | T): Promise<T> { const next = this.txTail.then(() => fn()); this.txTail = next.then(() => undefined, () => undefined); return next; }
  private blockKey(blockerId: string, blockedId: string): string { return `${blockerId}::${blockedId}`; }
  addUserBlock(blockerId: string, blockedId: string): void { this.userBlocks.add(this.blockKey(blockerId, blockedId)); }
  isBlockedPair(userA: string, userB: string): boolean { return this.userBlocks.has(this.blockKey(userA, userB)) || this.userBlocks.has(this.blockKey(userB, userA)); }

  setCaptainState(params: {
    captainId: string; vehicleState: CaptainVehicleState; activeTripId?: string | null;
    isPrivateOffplatform?: boolean; captainConfirmedReadiness?: boolean; captainExplicitlyEndedPrivateTrip?: boolean;
  }): CorideCaptainStateRecord {
    const existing = this.captainStates.get(params.captainId);
    const activeCount = existing?.activeTripId
      ? [...this.reservations.values()].filter((r) => r.tripId === existing.activeTripId && ACTIVE_RESERVATION_STAGES.has(r.commitmentStage)).length : 0;
    if (params.vehicleState === 'AVAILABLE' && activeCount > 0) throw new Error('CANNOT_RETURN_AVAILABLE_WITH_ACTIVE_PASSENGERS');
    if (existing && (existing.vehicleState === 'OFFLINE_PRIVATE_TRIP' || existing.vehicleState === 'COMPLETED') && params.vehicleState === 'AVAILABLE') {
      const check = evaluateVehicleStateTransition({
        currentState: existing.vehicleState, targetState: 'AVAILABLE', activeReservationsCount: activeCount, remainingBoardedPassengers: activeCount,
        captainConfirmedReadiness: params.captainConfirmedReadiness, captainExplicitlyEndedPrivateTrip: params.captainExplicitlyEndedPrivateTrip,
      });
      if (!check.allowed) throw new Error(check.reason);
    }
    const now = new Date().toISOString();
    const record: CorideCaptainStateRecord = {
      captainId: params.captainId, vehicleState: params.vehicleState,
      activeTripId: params.vehicleState === 'AVAILABLE' ? null : (params.activeTripId ?? existing?.activeTripId ?? null),
      isPrivateOffplatform: params.isPrivateOffplatform ?? params.vehicleState === 'OFFLINE_PRIVATE_TRIP', lastVerifiedAt: now, updatedAt: now,
    };
    this.captainStates.set(params.captainId, record);
    return { ...record };
  }
  getCaptainState(captainId: string): CorideCaptainStateRecord | null { const found = this.captainStates.get(captainId); return found ? { ...found } : null; }

  createMasterTrip(input: CreateMasterTripInput): CorideTripRecord {
    if (!Number.isInteger(input.passengerSeatCapacity) || input.passengerSeatCapacity < 1 || input.passengerSeatCapacity > CORIDE_MAX_SEATS_SANITY_CAP) {
      throw new RangeError(`passengerSeatCapacity must be an integer within [1..${CORIDE_MAX_SEATS_SANITY_CAP}] (PEND-CORIDE-01)`);
    }
    const existingCap = this.captainStates.get(input.captainId);
    if (existingCap && (existingCap.isPrivateOffplatform || existingCap.vehicleState !== 'AVAILABLE')) throw new Error('CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP');
    const hasOpenTrip = [...this.trips.values()].some((t) => t.captainId === input.captainId && (t.status === 'OPEN' || t.status === 'ACTIVE'));
    if ((existingCap && existingCap.activeTripId !== null) || hasOpenTrip) throw new Error('CAPTAIN_ALREADY_HAS_OPEN_TRIP');

    const now = new Date().toISOString();
    const originPt: LatLngPoint = { lat: input.originLat, lng: input.originLng };
    const destPt: LatLngPoint = { lat: input.destinationLat, lng: input.destinationLng };
    let points: LatLngPoint[];
    if (input.corridorPoints && input.corridorPoints.length >= 2) {
      points = input.corridorPoints;
    } else {
      const decoded = decodePolylineToPoints(input.polyline);
      const coherent = decoded.length >= 2 && haversineMeters(decoded[0], originPt) <= 2000 && haversineMeters(decoded[decoded.length - 1], destPt) <= 2000;
      points = coherent ? decoded : [originPt, destPt];
    }
    const route: RouteGeometrySnapshot = {
      originLat: input.originLat, originLng: input.originLng, destinationLat: input.destinationLat, destinationLng: input.destinationLng,
      originH3: computeCorideH3Cell(input.originLat, input.originLng), destinationH3: computeCorideH3Cell(input.destinationLat, input.destinationLng),
      corridorH3Cells: buildCorridorH3Cells(points), corridorPoints: points.map((p) => ({ ...p })),
      polyline: input.polyline,
      routeSignature: computeRouteGeometrySignature({ originLat: input.originLat, originLng: input.originLng, destinationLat: input.destinationLat, destinationLng: input.destinationLng, polyline: input.polyline, corridorPoints: points }),
      source: input.routeSource, version: input.routeVersion,
      distanceMeters: input.distanceMeters, durationSeconds: input.durationSeconds, headingDegrees: input.headingDegrees,
    };
    const frozenPricing = validateAndFreezeCaptainPricingSnapshot(input.pricingSnapshot, input.captainId);
    const trip: CorideTripRecord = {
      id: input.id ?? crypto.randomUUID(), captainId: input.captainId, status: input.status ?? 'OPEN',
      route, passengerSeatCapacity: input.passengerSeatCapacity, availablePassengerSeats: input.passengerSeatCapacity,
      pricingSnapshot: frozenPricing, isPrivateOffplatform: Boolean(input.isPrivateOffplatform), createdAt: now, updatedAt: now,
    };
    this.trips.set(trip.id, trip);
    this.setCaptainState({ captainId: input.captainId, vehicleState: trip.isPrivateOffplatform ? 'OFFLINE_PRIVATE_TRIP' : 'AVAILABLE', activeTripId: trip.id, isPrivateOffplatform: trip.isPrivateOffplatform });
    const out = structuredClone(trip); freezeConsentDeep(out.pricingSnapshot); freezeConsentDeep(out.route);
    return out;
  }

  getTrip(tripId: string): CorideTripRecord | null {
    const trip = this.trips.get(tripId);
    if (!trip) return null;
    const out = structuredClone(trip); freezeConsentDeep(out.pricingSnapshot); freezeConsentDeep(out.route);
    return out;
  }

  enqueueScheduledPool(input: EnqueueScheduledPoolInput): CorideScheduledPoolRecord {
    if (!Number.isInteger(input.requestedSeats) || input.requestedSeats < 1 || input.requestedSeats > CORIDE_MAX_SEATS_SANITY_CAP) {
      throw new RangeError(`requestedSeats must be an integer within [1..${CORIDE_MAX_SEATS_SANITY_CAP}]`);
    }
    const atomic = parseOptionalAtomicMeta(input);
    if (!atomic.ok) throw new RangeError('INVALID_RIDER_ATOMIC_REF');
    const nowMs = input.nowMs ?? Date.now();
    const departureMs = Date.parse(input.desiredDepartureAt);
    if (!Number.isFinite(departureMs)) throw new RangeError('Invalid desiredDepartureAt timestamp');
    const leadHours = (departureMs - nowMs) / 3_600_000;
    if (leadHours < CORIDE_SCHEDULED_MIN_HOURS || leadHours > CORIDE_SCHEDULED_MAX_HOURS) {
      throw new RangeError(`Scheduled pool lead time must be between ${CORIDE_SCHEDULED_MIN_HOURS} and ${CORIDE_SCHEDULED_MAX_HOURS} hours`);
    }
    if (haversineMeters({ lat: input.originLat, lng: input.originLng }, { lat: input.destinationLat, lng: input.destinationLng }) < 100) throw new RangeError('ORIGIN_DESTINATION_TOO_CLOSE');
    const desiredIso = new Date(departureMs).toISOString();
    if ([...this.scheduledPool.values()].some((p) => p.requesterId === input.requesterId && p.desiredDepartureAt === desiredIso && p.poolStatus !== 'CANCELLED' && p.poolStatus !== 'EXPIRED')) {
      throw new Error('DUPLICATE_ACTIVE_SCHEDULED_REQUEST');
    }
    const record: CorideScheduledPoolRecord = {
      id: crypto.randomUUID(), requesterId: input.requesterId, desiredDepartureAt: desiredIso, expiresAt: desiredIso,
      nextTransitionAt: new Date(departureMs - 90 * 60_000).toISOString(),
      originLat: input.originLat, originLng: input.originLng, destinationLat: input.destinationLat, destinationLng: input.destinationLng,
      originH3: computeCorideH3Cell(input.originLat, input.originLng), destinationH3: computeCorideH3Cell(input.destinationLat, input.destinationLng),
      requestedSeats: input.requestedSeats, poolStatus: 'POOLED', riderConfirmedAt: null, captainLockedAt: null,
      riderAtomicId: atomic.riderAtomicId, riderAtomicSeq: atomic.riderAtomicSeq, adExchangeConsentId: atomic.adExchangeConsentId,
      createdAt: new Date(nowMs).toISOString(),
    };
    this.scheduledPool.set(record.id, record);
    return { ...record };
  }

  reserveSeatAtomic(input: ReserveSeatAtomicInput): Promise<AtomicReserveResult> {
    return this.runSerialized(async () => {
      await Promise.resolve();
      const isAuthorized = Boolean(input.isServiceRole) || (Boolean(input.callerId) && input.callerId === input.passengerId);
      if (!isAuthorized) {
        this.appendAuditEvent({ actorId: input.callerId, actionType: 'RESERVE_SEAT_ATOMIC', entityType: 'coride_trip', entityId: input.tripId, outcome: 'REJECTED_UNAUTHORIZED_CALLER', payload: { passengerId: input.passengerId } });
        return { ok: false, code: 'UNAUTHORIZED_CALLER' };
      }
      if (!Number.isInteger(input.seatsRequested) || input.seatsRequested < 1 || input.seatsRequested > CORIDE_MAX_SEATS_SANITY_CAP) return { ok: false, code: 'INVALID_SEATS' };
      const key = input.idempotencyKey.trim();
      if (!key) return { ok: false, code: 'MISSING_IDEMPOTENCY_KEY' };
      if (!isValidCorideIdempotencyKey(key)) return { ok: false, code: 'INVALID_IDEMPOTENCY_KEY' };
      const existingId = this.reservationByIdempotency.get(key);
      if (existingId) {
        const existing = this.reservations.get(existingId)!;
        if (existing.passengerId !== input.passengerId || existing.tripId !== input.tripId) {
          this.appendAuditEvent({ actorId: input.passengerId, actionType: 'RESERVE_SEAT_ATOMIC', entityType: 'coride_reservation', entityId: existing.id, outcome: 'REJECTED_IDEMPOTENCY_KEY_CONFLICT', payload: { tripId: input.tripId } });
          return { ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' };
        }
        const sameConsent = areConsentSnapshotsEquivalent(existing.passengerConsentSnapshot, input.consentSnapshot);
        if (existing.seatsReserved !== input.seatsRequested || !sameConsent) {
          this.appendAuditEvent({ actorId: input.passengerId, actionType: 'RESERVE_SEAT_ATOMIC', entityType: 'coride_reservation', entityId: existing.id, outcome: 'REJECTED_IDEMPOTENCY_PAYLOAD_MISMATCH', payload: { expected: existing.seatsReserved, received: input.seatsRequested } });
          return { ok: false, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' };
        }
        const trip = this.trips.get(existing.tripId);
        return { ok: true, idempotentReplay: true, reservationId: existing.id, remainingSeats: trip ? trip.availablePassengerSeats : 0 };
      }
      const trip = this.trips.get(input.tripId);
      if (!trip) return { ok: false, code: 'TRIP_NOT_FOUND' };
      if (trip.captainId === input.passengerId) return { ok: false, code: 'SELF_RESERVATION_FORBIDDEN' };
      const pCap = this.captainStates.get(input.passengerId);
      if (pCap && (pCap.isPrivateOffplatform || pCap.vehicleState === 'RESERVED' || pCap.vehicleState === 'ON_TRIP' || pCap.vehicleState === 'OFFLINE_PRIVATE_TRIP')) return { ok: false, code: 'PASSENGER_IS_ACTIVE_CAPTAIN' };
      const captainState = this.captainStates.get(trip.captainId);
      if (trip.isPrivateOffplatform || (captainState && (captainState.isPrivateOffplatform || captainState.vehicleState === 'OFFLINE_PRIVATE_TRIP'))) return { ok: false, code: 'CAPTAIN_ON_PRIVATE_TRIP' };
      if (!captainState || captainState.vehicleState === 'COMPLETED') return { ok: false, code: 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS' };
      if (captainState.activeTripId !== null && captainState.activeTripId !== trip.id && (captainState.vehicleState === 'RESERVED' || captainState.vehicleState === 'ON_TRIP')) return { ok: false, code: 'CAPTAIN_BOUND_TO_ANOTHER_TRIP' };
      if (trip.status !== 'OPEN' && trip.status !== 'ACTIVE') return { ok: false, code: 'TRIP_NOT_ACCEPTING_REQUESTS' };
      if (this.isBlockedPair(trip.captainId, input.passengerId)) {
        this.appendAuditEvent({ actorId: input.passengerId, actionType: 'RESERVE_SEAT_ATOMIC', entityType: 'coride_trip', entityId: trip.id, outcome: 'REJECTED_BLOCKED_PAIR', payload: { captainId: trip.captainId } });
        return { ok: false, code: 'BLOCKED_PAIR' };
      }
      if (!isValidCorideConsentSnapshot(input.consentSnapshot, input.passengerId, trip.id)) return { ok: false, code: 'INVALID_CONSENT_SNAPSHOT' };
      if (Number(input.consentSnapshot.baseFareBeforeDiscount) < trip.pricingSnapshot.minimumFare) return { ok: false, code: 'INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM' };
      const atomic = parseOptionalAtomicMeta(input.consentSnapshot);
      if (!atomic.ok) return { ok: false, code: 'INVALID_RIDER_ATOMIC_REF' };
      const activeResList = [...this.reservations.values()].filter((r) => ACTIVE_RESERVATION_STAGES.has(r.commitmentStage));
      if (activeResList.some((r) => r.tripId === trip.id && r.passengerId === input.passengerId)) return { ok: false, code: 'DUPLICATE_ACTIVE_RESERVATION' };
      if (activeResList.some((r) => r.passengerId === input.passengerId && r.tripId !== trip.id)) return { ok: false, code: 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION' };
      if (atomic.riderAtomicId && activeResList.some((r) => r.riderAtomicId === atomic.riderAtomicId && r.riderAtomicSeq === atomic.riderAtomicSeq)) return { ok: false, code: 'DUPLICATE_RIDER_ATOMIC_REF' };
      if (trip.availablePassengerSeats < input.seatsRequested) return { ok: false, code: 'INSUFFICIENT_SEATS' };
      const now = new Date().toISOString();
      trip.availablePassengerSeats -= input.seatsRequested; trip.updatedAt = now;
      if (captainState && captainState.vehicleState === 'AVAILABLE') { captainState.vehicleState = 'RESERVED'; captainState.activeTripId = trip.id; captainState.updatedAt = now; }
      const reservation: CorideReservationRecord = {
        id: crypto.randomUUID(), tripId: trip.id, passengerId: input.passengerId, seatsReserved: input.seatsRequested, commitmentStage: 'RESERVED',
        passengerConsentSnapshot: freezeConsentDeep(structuredClone(input.consentSnapshot)), idempotencyKey: key,
        riderAtomicId: atomic.riderAtomicId, riderAtomicSeq: atomic.riderAtomicSeq, adExchangeConsentId: atomic.adExchangeConsentId, createdAt: now, updatedAt: now,
      };
      this.reservations.set(reservation.id, reservation); this.reservationByIdempotency.set(key, reservation.id);
      this.appendAuditEvent({ actorId: input.passengerId, actionType: 'RESERVE_SEAT_ATOMIC', entityType: 'coride_reservation', entityId: reservation.id, outcome: 'COMMITTED', payload: { tripId: trip.id, seatsReserved: input.seatsRequested, remainingSeats: trip.availablePassengerSeats } });
      return { ok: true, idempotentReplay: false, reservationId: reservation.id, remainingSeats: trip.availablePassengerSeats };
    });
  }

  releaseSeatAtomic(input: ReleaseSeatAtomicInput): Promise<AtomicReleaseResult> {
    return this.runSerialized(async () => {
      await Promise.resolve();
      const key = input.idempotencyKey.trim();
      if (!key) return { ok: false, code: 'MISSING_IDEMPOTENCY_KEY' };
      if (!isValidCorideIdempotencyKey(key)) return { ok: false, code: 'INVALID_IDEMPOTENCY_KEY' };
      const res = this.reservations.get(input.reservationId);
      if (!res) return { ok: false, code: 'RESERVATION_NOT_FOUND' };
      const trip = this.trips.get(res.tripId);
      if (!trip) return { ok: false, code: 'RESERVATION_NOT_FOUND' };
      const isAuthorized = Boolean(input.isServiceRole) || input.callerId === res.passengerId || input.callerId === trip.captainId;
      if (!isAuthorized) return { ok: false, code: 'UNAUTHORIZED_CALLER' };
      const cached = this.releaseByIdempotency.get(key);
      if (cached) {
        if (cached.reservationId !== input.reservationId) return { ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' };
        if (cached.targetStage !== input.targetStage) return { ok: false, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' };
        return { ...cached.result, idempotentReplay: true };
      }
      if (!ACTIVE_RESERVATION_STAGES.has(res.commitmentStage)) return { ok: false, code: 'INVALID_STAGE_TRANSITION' };
      const now = new Date().toISOString();
      res.commitmentStage = input.targetStage; res.updatedAt = now;
      trip.availablePassengerSeats = Math.min(trip.passengerSeatCapacity, trip.availablePassengerSeats + res.seatsReserved); trip.updatedAt = now;
      const cap = this.captainStates.get(trip.captainId);
      const hasOtherActive = [...this.reservations.values()].some((r) => r.tripId === trip.id && ACTIVE_RESERVATION_STAGES.has(r.commitmentStage));
      if (cap && cap.vehicleState === 'RESERVED' && !cap.isPrivateOffplatform && !trip.isPrivateOffplatform && trip.status !== 'ACTIVE' && !hasOtherActive) {
        cap.vehicleState = 'AVAILABLE'; cap.activeTripId = null; cap.updatedAt = now;
      }
      this.appendAuditEvent({ actorId: input.callerId, actionType: 'RELEASE_SEAT_ATOMIC', entityType: 'coride_reservation', entityId: res.id, outcome: input.targetStage, payload: { tripId: trip.id, seatsReleased: res.seatsReserved, remainingSeats: trip.availablePassengerSeats } });
      const result: Extract<AtomicReleaseResult, { ok: true }> = { ok: true, idempotentReplay: false, reservationId: res.id, remainingSeats: trip.availablePassengerSeats, newStage: input.targetStage };
      this.releaseByIdempotency.set(key, { reservationId: res.id, targetStage: input.targetStage, result });
      return result;
    });
  }

  commitManualJoinSeatAtomic(params: { tripId: string; captainId: string; passengerId: string; passengerRequestId: string; activatedAt: string; idempotencyKey: string; passengerLat?: number; passengerLng?: number; passengerH3?: string }): { ok: true; reservationId: string; remainingSeats: number } | { ok: false; code: string } {
    const key = params.idempotencyKey.trim();
    if (!isValidCorideIdempotencyKey(key)) return { ok: false, code: 'INVALID_IDEMPOTENCY_KEY' };
    if (this.reservationByIdempotency.has(key)) return { ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' };
    const trip = this.trips.get(params.tripId);
    if (!trip || trip.captainId !== params.captainId) return { ok: false, code: !trip ? 'TRIP_NOT_FOUND' : 'UNAUTHORIZED_CAPTAIN' };
    const pCap = this.captainStates.get(params.passengerId);
    if (pCap && (pCap.isPrivateOffplatform || pCap.vehicleState === 'RESERVED' || pCap.vehicleState === 'ON_TRIP' || pCap.vehicleState === 'OFFLINE_PRIVATE_TRIP')) return { ok: false, code: 'PASSENGER_IS_ACTIVE_CAPTAIN' };
    const activeList = [...this.reservations.values()].filter((r) => ACTIVE_RESERVATION_STAGES.has(r.commitmentStage));
    if (activeList.some((r) => r.tripId === trip.id && r.passengerId === params.passengerId)) return { ok: false, code: 'DUPLICATE_ACTIVE_RESERVATION' };
    if (activeList.some((r) => r.passengerId === params.passengerId && r.tripId !== trip.id)) return { ok: false, code: 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION' };
    if (trip.availablePassengerSeats < 1) return { ok: false, code: 'INSUFFICIENT_SEATS' };
    const now = new Date().toISOString();
    trip.availablePassengerSeats -= 1; trip.updatedAt = now;
    const res: CorideReservationRecord = {
      id: crypto.randomUUID(), tripId: trip.id, passengerId: params.passengerId, seatsReserved: 1, commitmentStage: 'RESERVED',
      passengerConsentSnapshot: freezeConsentDeep({ explicitlyConsented: true, captainAcknowledgmentRecorded: true, autoSyncAllowed: false, agreementVersion: trip.pricingSnapshot.agreementVersion ?? 'manual-join-150m', consentRecordedAt: params.activatedAt, baseFareBeforeDiscount: trip.pricingSnapshot.minimumFare, passengerId: params.passengerId, tripId: trip.id, passengerRequestId: params.passengerRequestId, manualShortTripJoin150m: true, ...(params.passengerLat !== undefined ? { passengerLat: params.passengerLat } : {}), ...(params.passengerLng !== undefined ? { passengerLng: params.passengerLng } : {}), ...(params.passengerH3 ? { passengerH3: params.passengerH3 } : {}) }),
      idempotencyKey: key, createdAt: now, updatedAt: now,
    };
    this.reservations.set(res.id, res); this.reservationByIdempotency.set(key, res.id);
    return { ok: true, reservationId: res.id, remainingSeats: trip.availablePassengerSeats };
  }

  commitManualJoinSeatAtomicAsync(params: { tripId: string; captainId: string; passengerId: string; passengerRequestId: string; activatedAt: string; idempotencyKey: string; passengerLat?: number; passengerLng?: number; passengerH3?: string }): Promise<{ ok: true; reservationId: string; remainingSeats: number } | { ok: false; code: string }> {
    return this.runSerialized(async () => { await Promise.resolve(); return this.commitManualJoinSeatAtomic(params); });
  }

  recordSettledLegStatement(params: {
    tripId: string; reservationId: string; passengerId: string; soloDistanceMeters: number; sharedDistanceMeters: number;
    soloDurationSeconds?: number; sharedDurationSeconds?: number; sharedDiscountMatrix?: SharedRideDiscountMatrix | null;
    riderOrderIndex?: number; concurrentRidersCount?: number; settledAt?: string;
  }): { ok: true; legId: string; breakdown: UnifiedLegFareBreakdown } | { ok: false; code: 'TRIP_NOT_FOUND' | 'RESERVATION_MISMATCH' } {
    const trip = this.trips.get(params.tripId);
    if (!trip) return { ok: false, code: 'TRIP_NOT_FOUND' };
    const res = this.reservations.get(params.reservationId);
    if (!res || res.tripId !== trip.id || res.passengerId !== params.passengerId) return { ok: false, code: 'RESERVATION_MISMATCH' };
    const breakdown = calculateUnifiedLegFareBreakdown({
      soloDistanceMeters: params.soloDistanceMeters, sharedDistanceMeters: params.sharedDistanceMeters,
      soloDurationSeconds: params.soloDurationSeconds, sharedDurationSeconds: params.sharedDurationSeconds,
      pricingRule: trip.pricingSnapshot, sharedDiscountMatrix: params.sharedDiscountMatrix,
      riderOrderIndex: params.riderOrderIndex, concurrentRidersCount: params.concurrentRidersCount,
    });
    const legId = this.settledLegStatements.get(res.id)?.legId ?? crypto.randomUUID();
    const settledAt = params.settledAt && Number.isFinite(Date.parse(params.settledAt)) ? params.settledAt : new Date().toISOString();
    const agreeVer = typeof res.passengerConsentSnapshot.agreementVersion === 'string' && res.passengerConsentSnapshot.agreementVersion.trim() ? res.passengerConsentSnapshot.agreementVersion.trim() : (trip.pricingSnapshot.agreementVersion ?? 'v1');
    const atomicLabel = res.riderAtomicId && res.riderAtomicSeq ? `${res.riderAtomicId}#${res.riderAtomicSeq}` : null;
    this.settledLegStatements.set(res.id, Object.freeze({
      legId, tripId: trip.id, reservationId: res.id, captainId: trip.captainId, passengerId: res.passengerId,
      riderAtomicRefLabel: atomicLabel, agreementVersion: agreeVer, settledAt,
      soloDistanceMeters: breakdown.soloDistanceMeters, sharedDistanceMeters: breakdown.sharedDistanceMeters,
      baseFareMinor: breakdown.baseFareMinor, appliedDiscountPercent: breakdown.appliedDiscountPercent,
      finalFareMinor: breakdown.finalFareMinor, currencyCode: breakdown.currencyCode, minorUnitsPerMajor: breakdown.minorUnitsPerMajor,
    }));
    this.appendAuditEvent({ actorId: trip.captainId, actionType: 'UPSERT_LEG_STATEMENT_ATOMIC', entityType: 'coride_leg', entityId: legId, outcome: 'COMMITTED', payload: { tripId: trip.id, reservationId: res.id, baseFareMinor: breakdown.baseFareMinor, finalFareMinor: breakdown.finalFareMinor, currencyCode: breakdown.currencyCode, platformCommissionMinor: 0 } });
    return { ok: true, legId, breakdown };
  }

  getParticipantStatement(params: { actorId: string; actorRole: 'CAPTAIN' | 'DRIVER' | 'RIDER' | 'ADMIN' | 'OWNER'; tripId?: string; limit?: number; nowMs?: number }): ReconciledCorideStatement {
    const nowMs = params.nowMs ?? Date.now(); const cutoffMs = nowMs - 72 * 3_600_000;
    const lim = Math.max(1, Math.min(50, Math.floor(params.limit ?? 50))); const role = params.actorRole;
    const legs = [...this.settledLegStatements.values()].filter((row) => (Date.parse(row.settledAt) || 0) >= cutoffMs && (!params.tripId || row.tripId === params.tripId) && (role === 'CAPTAIN' || role === 'DRIVER' ? row.captainId === params.actorId : role === 'RIDER' ? row.passengerId === params.actorId : true)).slice(0, lim);
    const viewerRole = role === 'ADMIN' || role === 'OWNER' ? 'AUDIT_SUMMARY' : role === 'RIDER' ? 'RIDER' : 'CAPTAIN';
    return buildReconciledSovereignStatement({ viewerRole, legs, generatedAt: new Date(nowMs).toISOString() });
  }

  private appendAuditEvent(params: Omit<CorideAuditEventRecord, 'id' | 'occurredAt'>): CorideAuditEventRecord {
    const record: CorideAuditEventRecord = Object.freeze({ id: crypto.randomUUID(), ...params, payload: freezeConsentDeep(structuredClone(params.payload)), occurredAt: new Date().toISOString() });
    this.auditEvents.push(record); return record;
  }
  recordAuditEvent(params: Omit<CorideAuditEventRecord, 'id' | 'occurredAt'>): CorideAuditEventRecord { return this.appendAuditEvent(params); }
  getAuditEvents(): readonly CorideAuditEventRecord[] { return Object.freeze([...this.auditEvents]); }
  getReservationsForTrip(tripId: string): CorideReservationRecord[] { return [...this.reservations.values()].filter((r) => r.tripId === tripId).map((r) => { const out = structuredClone(r); freezeConsentDeep(out.passengerConsentSnapshot); return out; }); }
}

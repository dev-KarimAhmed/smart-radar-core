/**
 * Co-Ride Sync — Sequential Seat Capacity Stepper, Vehicle Seat Gate (PEND-CORIDE-01) &
 * Dynamic Triangular Shared-Distance Discount Matrix (OP-CORIDE-0029).
 * 100% browser-safe (pure Web runtime, zero server builtins, zero LLM).
 * Obeys Binkom's Sovereign Digital Advertising Network Doctrine: advertiser captain sets all
 * prices/discounts freely; network imposes 0% commission, 0% discount, 0 penalties, 0 disputes.
 */

import { buildCorideDoctrineEnvelope, type CorideDoctrineEnvelope } from './coride-sovereign-doctrine';
import { fromMinorCurrencyUnits, toMinorCurrencyUnits, DEFAULT_MINOR_UNITS_PER_MAJOR } from './phase4-pricing-and-boarding';

export const CORIDE_MIN_VEHICLE_SEATS = 1 as const;
export const CORIDE_MAX_VEHICLE_SEATS = 8 as const;

export const RIDER_ORDINAL_LABELS_AR: readonly string[] = Object.freeze([
  'الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن',
]);

export interface VehicleSeatCapacityGateInput {
  readonly passengerSeatCapacity: number | null | undefined;
  readonly seatCapacityConfirmedAtRegistration: boolean;
}

export interface VehicleSeatCapacityGateResult {
  readonly allowed: boolean;
  readonly passengerSeatCapacity: number | null;
  readonly errorCode: 'VEHICLE_SEAT_CAPACITY_REQUIRED_BEFORE_TABLE' | null;
  readonly doctrine: CorideDoctrineEnvelope;
}

/** Upper-triangular S×S matrix: cells[rowIdx][colIdx] is null for colIdx < rowIdx, else [0..100]%. */
export interface SharedRideDiscountMatrix {
  readonly passengerSeatCapacity: number;
  readonly cells: readonly (readonly (number | null)[])[];
  readonly captainCanEditOrZeroAllCells: true;
  readonly appliesToSharedDistanceOnly: true;
  readonly platformImposedDiscountPercent: 0;
  readonly platformImposedPenaltyAmount: 0;
  readonly platformCommissionPercent: 0;
  readonly llmUsed: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface SharedDistanceFareBreakdown {
  readonly soloDistanceMeters: number;
  readonly sharedDistanceMeters: number;
  readonly appliedCaptainDiscountPercent: number;
  readonly soloSegmentFare: number;
  readonly sharedSegmentBaseFare: number;
  readonly sharedSegmentDiscountedFare: number;
  readonly totalPassengerFare: number;
  readonly appliesToSharedDistanceOnly: true;
  readonly platformImposedDiscountPercent: 0;
  readonly platformCommissionPercent: 0;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface SequentialSeatAllocation {
  readonly requestId: string;
  readonly requestedSeats: number;
}

export interface SequentialRemainingSeatsState {
  readonly vehicleSeatCapacity: number;
  readonly reservedSeatsTotal: number;
  readonly remainingSeats: number;
  readonly maxSelectableSeatsForNextRider: number;
  readonly nextRiderStageIndex: number;
  readonly seatsFull: boolean;
  readonly stopAcceptingNewSyncRequests: boolean;
  readonly activeTripContinuesUninterrupted: true;
  readonly platformImposedDiscountPercent: 0;
  readonly platformImposedPenaltyAmount: 0;
  readonly platformCommissionPercent: 0;
  readonly doctrine: CorideDoctrineEnvelope;
}

export interface SequentialSeatStepDecision {
  readonly allowed: boolean;
  readonly reason: 'SEAT_STEP_ACCEPTED' | 'INVALID_SEAT_CAPACITY_OR_REQUEST' | 'SEATS_FULL_NO_NEW_SYNC_REQUESTS' | 'EXCEEDS_REMAINING_SEATS_FAIL_CLOSED';
  readonly requestedSeats: number;
  readonly remainingBefore: number;
  readonly remainingAfter: number;
  readonly seatsFullAfter: boolean;
  readonly doctrine: CorideDoctrineEnvelope;
}

export function isValidVehicleSeatCapacity(seats: unknown): seats is number {
  return typeof seats === 'number' && Number.isInteger(seats) && seats >= CORIDE_MIN_VEHICLE_SEATS && seats <= CORIDE_MAX_VEHICLE_SEATS;
}

/** Mandatory pre-table gate (PEND-CORIDE-01): advertiser captain must configure vehicle seats at professional account setup first. */
export function assertCaptainVehicleSeatCapacityConfigured(input: VehicleSeatCapacityGateInput): VehicleSeatCapacityGateResult {
  const doctrine = buildCorideDoctrineEnvelope();
  if (!input?.seatCapacityConfirmedAtRegistration || !isValidVehicleSeatCapacity(input.passengerSeatCapacity)) {
    return Object.freeze({
      allowed: false,
      passengerSeatCapacity: null,
      errorCode: 'VEHICLE_SEAT_CAPACITY_REQUIRED_BEFORE_TABLE' as const,
      doctrine,
    });
  }
  return Object.freeze({
    allowed: true,
    passengerSeatCapacity: input.passengerSeatCapacity,
    errorCode: null,
    doctrine,
  });
}

/**
 * Generates a strictly zero-initialized (0%) upper-triangular S×S shared-distance discount matrix
 * dynamically sized to the advertiser captain's registered vehicle seats S.
 * Zero pre-filled or suggested non-zero percentages from the network (0% constitutional neutrality).
 */
export function buildZeroSharedDiscountMatrix(passengerSeatCapacity: number): SharedRideDiscountMatrix {
  if (!isValidVehicleSeatCapacity(passengerSeatCapacity)) throw new RangeError('INVALID_VEHICLE_SEAT_CAPACITY');
  const rows: (readonly (number | null)[])[] = [];
  for (let rowIdx = 0; rowIdx < passengerSeatCapacity; rowIdx += 1) {
    const row: (number | null)[] = [];
    for (let colIdx = 0; colIdx < passengerSeatCapacity; colIdx += 1) {
      row.push(colIdx < rowIdx ? null : 0);
    }
    rows.push(Object.freeze(row));
  }
  return Object.freeze({
    passengerSeatCapacity,
    cells: Object.freeze(rows),
    captainCanEditOrZeroAllCells: true as const,
    appliesToSharedDistanceOnly: true as const,
    platformImposedDiscountPercent: 0 as const,
    platformImposedPenaltyAmount: 0 as const,
    platformCommissionPercent: 0 as const,
    llmUsed: false as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Validates and deeply freezes an advertiser captain's S×S upper-triangular shared-distance discount matrix (Fail-Closed). */
export function validateAndFreezeSharedDiscountMatrix(
  cells: readonly (readonly (number | null)[])[],
  passengerSeatCapacity: number,
): SharedRideDiscountMatrix {
  if (!isValidVehicleSeatCapacity(passengerSeatCapacity)) throw new RangeError('INVALID_VEHICLE_SEAT_CAPACITY');
  if (!Array.isArray(cells) || cells.length !== passengerSeatCapacity) throw new RangeError('MATRIX_ROW_COUNT_MUST_MATCH_VEHICLE_SEATS');
  const frozenRows: (readonly (number | null)[])[] = [];
  for (let r = 0; r < passengerSeatCapacity; r += 1) {
    const row = cells[r];
    if (!Array.isArray(row) || row.length !== passengerSeatCapacity) throw new RangeError('MATRIX_COL_COUNT_MUST_MATCH_VEHICLE_SEATS');
    const frozenRow: (number | null)[] = [];
    for (let c = 0; c < passengerSeatCapacity; c += 1) {
      const val = row[c];
      if (c < r) {
        if (val !== null) throw new RangeError('LOWER_TRIANGLE_CELLS_MUST_BE_NULL');
        frozenRow.push(null);
      } else {
        if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 100) {
          throw new RangeError('DISCOUNT_CELL_MUST_BE_FINITE_0_TO_100');
        }
        frozenRow.push(Number(val.toFixed(2)));
      }
    }
    frozenRows.push(Object.freeze(frozenRow));
  }
  return Object.freeze({
    passengerSeatCapacity,
    cells: Object.freeze(frozenRows),
    captainCanEditOrZeroAllCells: true as const,
    appliesToSharedDistanceOnly: true as const,
    platformImposedDiscountPercent: 0 as const,
    platformImposedPenaltyAmount: 0 as const,
    platformCommissionPercent: 0 as const,
    llmUsed: false as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Looks up the advertiser captain's declared discount % for (riderOrderIndex, concurrentRidersCount) on a shared segment. */
export function lookupMatrixSharedDiscountPercent(
  matrix: SharedRideDiscountMatrix,
  riderOrderIndex: number,
  concurrentRidersCount: number,
): number {
  const s = matrix.passengerSeatCapacity;
  if (!Number.isInteger(riderOrderIndex) || !Number.isInteger(concurrentRidersCount)) return 0;
  if (riderOrderIndex < 1 || riderOrderIndex > s || concurrentRidersCount < riderOrderIndex || concurrentRidersCount > s) return 0;
  const val = matrix.cells[riderOrderIndex - 1]?.[concurrentRidersCount - 1];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100 ? val : 0;
}

/**
 * Calculates fare applying the captain's matrix discount STRICTLY to the shared distance segment only,
 * keeping solo distance at 100% of the captain's tariff (exact integer minor-unit arithmetic).
 */
export function calculateSharedDistanceSegmentFare(params: {
  soloDistanceMeters: number;
  sharedDistanceMeters: number;
  perKmRate: number;
  minimumFare: number;
  matrix: SharedRideDiscountMatrix;
  riderOrderIndex: number;
  concurrentRidersCount: number;
  minorUnitsPerMajor?: number;
  perMinuteRate?: number;
  soloDurationSeconds?: number;
  sharedDurationSeconds?: number;
}): SharedDistanceFareBreakdown {
  const scale = params.minorUnitsPerMajor ?? DEFAULT_MINOR_UNITS_PER_MAJOR;
  const perMinuteRate = params.perMinuteRate ?? 0;
  const soloDur = params.soloDurationSeconds ?? 0;
  const sharedDur = params.sharedDurationSeconds ?? 0;
  if (!Number.isFinite(params.soloDistanceMeters) || params.soloDistanceMeters < 0) throw new RangeError('INVALID_SOLO_DISTANCE');
  if (!Number.isFinite(params.sharedDistanceMeters) || params.sharedDistanceMeters < 0) throw new RangeError('INVALID_SHARED_DISTANCE');
  if (!Number.isFinite(params.perKmRate) || params.perKmRate < 0) throw new RangeError('INVALID_PER_KM_RATE');
  if (!Number.isFinite(perMinuteRate) || perMinuteRate < 0) throw new RangeError('INVALID_PER_MINUTE_RATE');
  if (!Number.isFinite(soloDur) || soloDur < 0 || !Number.isFinite(sharedDur) || sharedDur < 0) throw new RangeError('INVALID_SEGMENT_DURATION');
  if (!Number.isFinite(params.minimumFare) || params.minimumFare < 0) throw new RangeError('INVALID_MINIMUM_FARE');

  const perKmMinor = toMinorCurrencyUnits(params.perKmRate, scale);
  const perMinMinor = toMinorCurrencyUnits(perMinuteRate, scale);
  const minFareMinor = toMinorCurrencyUnits(params.minimumFare, scale);
  const soloMinor = Math.round((params.soloDistanceMeters * perKmMinor) / 1000) + Math.round((soloDur * perMinMinor) / 60);
  const sharedBaseMinor = Math.round((params.sharedDistanceMeters * perKmMinor) / 1000) + Math.round((sharedDur * perMinMinor) / 60);
  const pct = (params.sharedDistanceMeters > 0 || sharedDur > 0)
    ? lookupMatrixSharedDiscountPercent(params.matrix, params.riderOrderIndex, params.concurrentRidersCount)
    : 0;
  const bps = Math.round(pct * 100);
  const sharedDiscountedMinor = Math.round((sharedBaseMinor * (10_000 - bps)) / 10_000);
  const totalMinor = Math.max(minFareMinor, soloMinor + sharedDiscountedMinor);

  return Object.freeze({
    soloDistanceMeters: Math.round(params.soloDistanceMeters),
    sharedDistanceMeters: Math.round(params.sharedDistanceMeters),
    appliedCaptainDiscountPercent: pct,
    soloSegmentFare: fromMinorCurrencyUnits(soloMinor, scale),
    sharedSegmentBaseFare: fromMinorCurrencyUnits(sharedBaseMinor, scale),
    sharedSegmentDiscountedFare: fromMinorCurrencyUnits(sharedDiscountedMinor, scale),
    totalPassengerFare: fromMinorCurrencyUnits(totalMinor, scale),
    appliesToSharedDistanceOnly: true as const,
    platformImposedDiscountPercent: 0 as const,
    platformCommissionPercent: 0 as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/**
 * Computes sequential remaining seats across Rider 1 -> Rider 2 -> Rider 3+ up to seats_full (0).
 * Counts actual seats (rider + companions), never request count alone.
 */
export function computeSequentialRemainingSeats(
  vehicleSeatCapacity: number,
  reservedAllocations: readonly SequentialSeatAllocation[],
): SequentialRemainingSeatsState {
  if (!isValidVehicleSeatCapacity(vehicleSeatCapacity)) throw new RangeError('INVALID_VEHICLE_SEAT_CAPACITY');
  let reservedSeatsTotal = 0;
  const seenRequests = new Set<string>();
  for (const alloc of reservedAllocations) {
    if (!alloc.requestId.trim() || seenRequests.has(alloc.requestId.trim())) throw new RangeError('DUPLICATE_OR_EMPTY_ALLOCATION_REQUEST_ID');
    if (!Number.isInteger(alloc.requestedSeats) || alloc.requestedSeats < 1) throw new RangeError('INVALID_ALLOCATION_SEATS');
    seenRequests.add(alloc.requestId.trim());
    reservedSeatsTotal += alloc.requestedSeats;
  }
  const remainingSeats = Math.max(0, vehicleSeatCapacity - reservedSeatsTotal);
  const seatsFull = remainingSeats === 0;
  return Object.freeze({
    vehicleSeatCapacity,
    reservedSeatsTotal,
    remainingSeats,
    maxSelectableSeatsForNextRider: remainingSeats,
    nextRiderStageIndex: reservedAllocations.length + 1,
    seatsFull,
    stopAcceptingNewSyncRequests: seatsFull,
    activeTripContinuesUninterrupted: true as const,
    platformImposedDiscountPercent: 0 as const,
    platformImposedPenaltyAmount: 0 as const,
    platformCommissionPercent: 0 as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Stage 1 vehicle eligibility filter: excludes vehicles with availableSeats < requestedSeats without requiring exact equality. */
export function filterEligibleVehiclesBySeatCapacity<T extends { readonly availableSeats: number }>(
  vehicles: readonly T[],
  requestedSeats: number,
): readonly T[] {
  if (!isValidVehicleSeatCapacity(requestedSeats)) return Object.freeze([]);
  return Object.freeze(
    vehicles.filter((v) => Number.isInteger(v.availableSeats) && v.availableSeats >= requestedSeats),
  );
}

/** Fail-Closed atomic check for Rider 1, Rider 2, Rider 3+ seat step against actual live remainingSeats. */
export function evaluateAtomicSequentialSeatStep(params: {
  vehicleSeatCapacity: number;
  currentAllocations: readonly SequentialSeatAllocation[];
  incomingRequestedSeats: number;
}): SequentialSeatStepDecision {
  const doctrine = buildCorideDoctrineEnvelope();
  if (!isValidVehicleSeatCapacity(params.vehicleSeatCapacity) || !isValidVehicleSeatCapacity(params.incomingRequestedSeats)) {
    return Object.freeze({
      allowed: false, reason: 'INVALID_SEAT_CAPACITY_OR_REQUEST' as const,
      requestedSeats: Number.isInteger(params.incomingRequestedSeats) ? params.incomingRequestedSeats : 0,
      remainingBefore: 0, remainingAfter: 0, seatsFullAfter: true, doctrine,
    });
  }
  const state = computeSequentialRemainingSeats(params.vehicleSeatCapacity, params.currentAllocations);
  if (state.seatsFull) {
    return Object.freeze({
      allowed: false, reason: 'SEATS_FULL_NO_NEW_SYNC_REQUESTS' as const,
      requestedSeats: params.incomingRequestedSeats, remainingBefore: 0, remainingAfter: 0, seatsFullAfter: true, doctrine,
    });
  }
  if (params.incomingRequestedSeats > state.remainingSeats) {
    return Object.freeze({
      allowed: false, reason: 'EXCEEDS_REMAINING_SEATS_FAIL_CLOSED' as const,
      requestedSeats: params.incomingRequestedSeats, remainingBefore: state.remainingSeats,
      remainingAfter: state.remainingSeats, seatsFullAfter: false, doctrine,
    });
  }
  const remainingAfter = state.remainingSeats - params.incomingRequestedSeats;
  return Object.freeze({
    allowed: true, reason: 'SEAT_STEP_ACCEPTED' as const,
    requestedSeats: params.incomingRequestedSeats, remainingBefore: state.remainingSeats,
    remainingAfter, seatsFullAfter: remainingAfter === 0, doctrine,
  });
}

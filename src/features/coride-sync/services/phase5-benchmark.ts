import { performance } from 'node:perf_hooks';
import { buildCorridorH3Cells, computeCorideH3Cell } from './h3-spatial';
import {
  evaluateCandidateLocallyForCaptain,
  selectServerCandidatesWithoutPII,
  type ServerRawCandidateRecord,
} from './phase3-matcher';
import {
  applyOptionalShareDiscount,
  calculateBaseTripFare,
  freezeCaptainPricingSnapshot,
  resolveTripStartSequence,
} from './phase4-pricing-and-boarding';
import { evaluateScheduledPoolTransition } from './phase4-state-and-schedule';
import { SemiVirtualCorideStore } from './semi-virtual-store';
import type { LatLngPoint } from '../types';
import type { SovereignPricingRule } from '../phase4-types';

export interface LatencyStatsMs {
  iterations: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  avgMs: number;
}

export interface Phase5BenchmarkReport {
  measuredAt: string;
  environment: 'SEMI_VIRTUAL_SANDBOX_ONLY';
  liveDatabaseContacted: false;
  llmInvocations: 0;
  latencyMs: {
    h3CorridorBuild: LatencyStatsMs;
    serverPreFilter50To5: LatencyStatsMs;
    captainLocalGeometricMatch: LatencyStatsMs;
    atomicSeatReserveAndRelease: LatencyStatsMs;
    phase4PricingBoardingSchedule: LatencyStatsMs;
  };
  payloadBytesUtf8: {
    serverPreFilterBatch5NoPiiBytes: number;
    singleCandidateNoPiiBytes: number;
    reservationRequestPayloadBytes: number;
    reservationSuccessResponseBytes: number;
    auditEventPayloadBytes: number;
  };
  simulatedDbOperationsPerFlow: {
    serverMatchCandidatesQuery: { reads: number; writes: number; note: string };
    atomicSeatReserveRpc: { reads: number; writes: number; auditWrites: number; note: string };
    atomicSeatReleaseRpc: { reads: number; writes: number; auditWrites: number; note: string };
    scheduledPoolClaimBatch: { reads: number; writes: number; note: string };
  };
  productionCostLineItemsPendingHumanMeasurement: readonly string[];
}

function summarizeMs(samples: number[]): LatencyStatsMs {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const round = (v: number) => Number(v.toFixed(4));
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = sorted[Math.floor(n / 2)] ?? 0;
  const p95Idx = Math.min(n - 1, Math.floor(n * 0.95));
  return {
    iterations: n,
    minMs: round(sorted[0] ?? 0),
    medianMs: round(mid),
    p95Ms: round(sorted[p95Idx] ?? 0),
    maxMs: round(sorted[n - 1] ?? 0),
    avgMs: round(n > 0 ? sum / n : 0),
  };
}

const BENCH_CORRIDOR: LatLngPoint[] = [
  { lat: 31.947, lng: 35.893 },
  { lat: 31.959, lng: 35.881 },
  { lat: 31.984, lng: 35.898 },
  { lat: 32.015, lng: 35.872 },
];

const BENCH_PRICING: SovereignPricingRule = {
  captainId: '11111111-1111-4111-8111-111111111111',
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 20,
  frozenAt: '2026-12-03T10:00:00.000Z',
  agreementVersion: 'v1.0-bench',
};

/**
 * Executes real wall-clock (`performance.now()`) latency and UTF-8 payload byte benchmarks
 * strictly inside the isolated Semi-Virtual Sandbox (ZERO live DB / OSRM / LLM calls).
 */
export async function runCoridePhase5Benchmark(options?: {
  iterations?: number;
}): Promise<Phase5BenchmarkReport> {
  const iterations = Math.max(10, Math.min(options?.iterations ?? 50, 200));
  const store = new SemiVirtualCorideStore();
  const trip = store.createMasterTrip({
    captainId: BENCH_PRICING.captainId,
    originLat: BENCH_CORRIDOR[0].lat,
    originLng: BENCH_CORRIDOR[0].lng,
    destinationLat: BENCH_CORRIDOR[3].lat,
    destinationLng: BENCH_CORRIDOR[3].lng,
    corridorPoints: BENCH_CORRIDOR,
    polyline: 'bench_amman_corridor_v1',
    routeSource: 'osrm-sandbox',
    routeVersion: '1',
    distanceMeters: 9200,
    durationSeconds: 960,
    headingDegrees: 345,
    passengerSeatCapacity: 4,
    pricingSnapshot: BENCH_PRICING,
  });

  const pickupH3 = computeCorideH3Cell(31.9592, 35.8812);
  const dropoffH3 = computeCorideH3Cell(31.9841, 35.8979);
  const rawPool: ServerRawCandidateRecord[] = Array.from({ length: 50 }, (_, i) => ({
    candidateId: `bench-cand-${i + 1}`,
    passengerId: `44444444-4444-4444-8444-${String(i + 1).padStart(12, '0')}`,
    pickupLat: 31.9592,
    pickupLng: 35.8812,
    pickupH3,
    dropoffLat: 31.9841,
    dropoffLng: 35.8979,
    dropoffH3,
    requestedSeats: 1,
    departureWindowStart: '2026-12-03T10:05:00.000Z',
    departureWindowEnd: '2026-12-03T10:25:00.000Z',
    headingDegrees: 30,
    phone: '+962790000099',
    email: 'hidden@example.com',
    fullName: 'Stripped Rider',
    serialId: 'SER-000',
  }));

  const h3Samples: number[] = [];
  const preFilterSamples: number[] = [];
  const localMatchSamples: number[] = [];
  const atomicSamples: number[] = [];
  const phase4Samples: number[] = [];

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    buildCorridorH3Cells(BENCH_CORRIDOR);
    h3Samples.push(performance.now() - t0);
  }

  const benchNowMs = Date.parse('2026-12-03T10:10:00.000Z');
  let lastBatch = selectServerCandidatesWithoutPII({
    trip,
    captainState: store.getCaptainState(BENCH_PRICING.captainId),
    rawCandidates: rawPool,
    isBlockedPair: () => false,
    traditionalCircleOrigin: { lat: 31.959, lng: 35.881 },
    maxCount: 5,
    nowMs: benchNowMs,
  });

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    lastBatch = selectServerCandidatesWithoutPII({
      trip,
      captainState: store.getCaptainState(BENCH_PRICING.captainId),
      rawCandidates: rawPool,
      isBlockedPair: () => false,
      traditionalCircleOrigin: { lat: 31.959, lng: 35.881 },
      maxCount: 5,
      nowMs: benchNowMs,
    });
    preFilterSamples.push(performance.now() - t0);
  }

  const sampleCand = lastBatch[0];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    evaluateCandidateLocallyForCaptain({ trip, candidate: sampleCand, captainCurrentProgress: 0.1 });
    localMatchSamples.push(performance.now() - t0);
  }

  let sampleReserveResponse: unknown = null;
  const sampleReservePayload = {
    tripId: trip.id,
    seatsRequested: 1,
    consentSnapshot: {
      explicitlyConsented: true,
      passengerId: '55555555-5555-4555-8555-000000000001',
      tripId: trip.id,
      agreementVersion: 'v1.0-bench',
      consentRecordedAt: '2026-12-03T10:05:00.000Z',
      baseFareBeforeDiscount: 4.02,
    },
  };

  for (let i = 0; i < iterations; i++) {
    const riderId = `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`;
    const t0 = performance.now();
    const res = await store.reserveSeatAtomic({
      callerId: riderId,
      tripId: trip.id,
      passengerId: riderId,
      seatsRequested: 1,
      consentSnapshot: { ...sampleReservePayload.consentSnapshot, passengerId: riderId, tripId: trip.id },
      idempotencyKey: `bench-res-${i + 1}-key`,
    });
    if (res.ok) {
      sampleReserveResponse = res;
      await store.releaseSeatAtomic({
        callerId: riderId,
        reservationId: res.reservationId,
        targetStage: 'COMPLETED',
        idempotencyKey: `bench-rel-${i + 1}-key`,
      });
    }
    atomicSamples.push(performance.now() - t0);
  }

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const frozen = freezeCaptainPricingSnapshot({ tripId: trip.id, rule: BENCH_PRICING });
    const base = calculateBaseTripFare({ distanceMeters: 9200, durationSeconds: 960, rule: frozen.rule });
    applyOptionalShareDiscount({ baseFare: base, optionalDiscountPercent: 20, activeDistinctRequestsCount: 2 });
    resolveTripStartSequence(2);
    evaluateScheduledPoolTransition({ minutesUntilDeparture: 40, riderConfirmed: true, captainLocked: true });
    phase4Samples.push(performance.now() - t0);
  }

  const latestAudit = store.getAuditEvents()[0];

  return {
    measuredAt: new Date().toISOString(),
    environment: 'SEMI_VIRTUAL_SANDBOX_ONLY',
    liveDatabaseContacted: false,
    llmInvocations: 0,
    latencyMs: {
      h3CorridorBuild: summarizeMs(h3Samples),
      serverPreFilter50To5: summarizeMs(preFilterSamples),
      captainLocalGeometricMatch: summarizeMs(localMatchSamples),
      atomicSeatReserveAndRelease: summarizeMs(atomicSamples),
      phase4PricingBoardingSchedule: summarizeMs(phase4Samples),
    },
    payloadBytesUtf8: {
      serverPreFilterBatch5NoPiiBytes: Buffer.byteLength(JSON.stringify(lastBatch), 'utf8'),
      singleCandidateNoPiiBytes: Buffer.byteLength(JSON.stringify(sampleCand), 'utf8'),
      reservationRequestPayloadBytes: Buffer.byteLength(JSON.stringify(sampleReservePayload), 'utf8'),
      reservationSuccessResponseBytes: Buffer.byteLength(JSON.stringify(sampleReserveResponse), 'utf8'),
      auditEventPayloadBytes: Buffer.byteLength(JSON.stringify(latestAudit), 'utf8'),
    },
    simulatedDbOperationsPerFlow: {
      serverMatchCandidatesQuery: {
        reads: 3,
        writes: 0,
        note: '1 trip/corridor GIN lookup + 1 captain_state check + 1 user_blocks/pool scan (bounded to 3..5 PII-free rows)',
      },
      atomicSeatReserveRpc: {
        reads: 5,
        writes: 3,
        auditWrites: 1,
        note: 'idempotency check + captain_state lock + trip lock + user_blocks + active dup check -> update trip/captain + insert reservation + append audit',
      },
      atomicSeatReleaseRpc: {
        reads: 2,
        writes: 2,
        auditWrites: 1,
        note: 'lock reservation & trip -> update stage + restore available seats + append audit',
      },
      scheduledPoolClaimBatch: {
        reads: 1,
        writes: 1,
        note: 'FOR UPDATE SKIP LOCKED batch claim on idx_coride_pool_next_transition',
      },
    },
    productionCostLineItemsPendingHumanMeasurement: [
      'Supabase PostgreSQL compute, WAL/storage growth (coride_trips/reservations/audit_events), and PostgREST egress — measure in human staging.',
      'Self-hosted OSRM VPS CPU/RAM (Jordan map) & HTTPS Nginx reverse-proxy RTT — measure under target concurrency in human staging.',
      'Railway/Next.js Node.js API container memory & request latency for /api/coride-sync/** — measure during controlled staged rollout.',
      'Zero LLM API cost (0 tokens / 0 LLM calls across matching, pricing, and state engines).',
    ],
  };
}

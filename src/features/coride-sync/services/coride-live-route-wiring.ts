import type { CorideTripRecord } from '../types';
import type {
  CorideAuthCheckResult,
  CorideRateLimitResult,
  CorideSandboxRouteDeps,
  CorideScheduledPoolSnapshot,
} from './coride-api-handlers';
import {
  createCorideRpcExecutorAdapter,
  type CorideOsrmAdapterConfig,
  type CorideOsrmLiveVerifier,
  type CorideRpcTransport,
} from './coride-rpc-executor-adapter';

/**
 * Minimal pure server-side read port injected once in Staging/Production.
 * Zero direct database SDK imports exist inside the Co-Ride Sync sector;
 * the human engineer implements these 4 queries once and every route receives all auxiliary resolvers.
 */
export interface CorideLiveReadQueryPort {
  isBlockedPair: (userA: string, userB: string) => Promise<boolean>;
  findTripById: (tripId: string) => Promise<CorideTripRecord | null>;
  findScheduledPoolById?: (poolId: string) => Promise<CorideScheduledPoolSnapshot | null>;
  isKnownIdempotentReplay?: (params: {
    routePrefix: string;
    userId: string;
    idempotencyKey: string;
  }) => Promise<boolean>;
}

export interface CreateCorideLiveRouteDepsInput {
  env?: Record<string, string | undefined>;
  nowMs?: number;
  getClientIp: (req: Request) => string;
  consumeRateLimit: (key: string, max: number, windowMs: number) => CorideRateLimitResult;
  verifyUser: (req: Request) => Promise<CorideAuthCheckResult>;
  callRpc: CorideRpcTransport;
  queryPort: CorideLiveReadQueryPort;
  osrmConfig?: Omit<CorideOsrmAdapterConfig, 'resolveTripRouteContext'> & {
    resolveTripRouteContext?: CorideOsrmAdapterConfig['resolveTripRouteContext'];
  };
  osrmVerifier?: CorideOsrmLiveVerifier;
  workerId?: string;
}

/**
 * Single-call Staging/Production wiring factory solving the multi-resolver binding gap across all 11 routes.
 * Automatically binds `liveDbBound: true`, `requirePairwiseBlockCheck: true`, `requireAuthoritativeGeometry: true`,
 * all 5 auxiliary read resolvers (`isBlockedPair`, `resolveTripCaptainId`, `resolveTripMatchState`,
 * `resolveTripForManualJoin`, `resolveScheduledPoolState`), `isKnownIdempotentReplay`,
 * `osrmConfig.resolveTripRouteContext`, and `liveExecutor` (`createCorideRpcExecutorAdapter`).
 */
export function createCorideLiveRouteDeps(
  input: CreateCorideLiveRouteDepsInput,
): CorideSandboxRouteDeps {
  const { queryPort, callRpc, osrmConfig, osrmVerifier, workerId } = input;

  const resolveTripRouteContext: NonNullable<CorideOsrmAdapterConfig['resolveTripRouteContext']> =
    osrmConfig?.resolveTripRouteContext ??
    (async (tripId: string) => {
      const trip = await queryPort.findTripById(tripId);
      if (!trip) return null;
      return {
        origin: { lat: trip.route.originLat, lng: trip.route.originLng },
        destination: { lat: trip.route.destinationLat, lng: trip.route.destinationLng },
        baselineDistanceMeters: trip.route.distanceMeters,
        expectedHeadingDegrees: trip.route.headingDegrees,
      };
    });

  const wiredOsrmConfig: CorideOsrmAdapterConfig | undefined = osrmConfig
    ? { ...osrmConfig, resolveTripRouteContext }
    : undefined;

  const liveExecutor = createCorideRpcExecutorAdapter({
    callRpc,
    osrmConfig: wiredOsrmConfig,
    osrmVerifier,
    workerId,
  });

  return {
    env: input.env,
    nowMs: input.nowMs,
    getClientIp: input.getClientIp,
    consumeRateLimit: input.consumeRateLimit,
    verifyUser: input.verifyUser,
    liveDbBound: true,
    requirePairwiseBlockCheck: true,
    requireAuthoritativeGeometry: true,
    liveExecutor,
    isBlockedPair: (userA, userB) => queryPort.isBlockedPair(userA, userB),
    resolveTripCaptainId: async (tripId) => {
      const trip = await queryPort.findTripById(tripId);
      return trip ? trip.captainId : null;
    },
    resolveTripMatchState: async (tripId) => {
      const trip = await queryPort.findTripById(tripId);
      if (!trip) return null;
      return {
        captainId: trip.captainId,
        passengerSeatCapacity: trip.passengerSeatCapacity,
        availablePassengerSeats: trip.availablePassengerSeats,
      };
    },
    resolveTripForManualJoin: (tripId) => queryPort.findTripById(tripId),
    ...(queryPort.findScheduledPoolById
      ? { resolveScheduledPoolState: (poolId: string) => queryPort.findScheduledPoolById!(poolId) }
      : {}),
    ...(queryPort.isKnownIdempotentReplay
      ? { isKnownIdempotentReplay: (params) => queryPort.isKnownIdempotentReplay!(params) }
      : {}),
  };
}

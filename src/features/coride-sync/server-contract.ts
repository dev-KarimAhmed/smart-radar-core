/**
 * Server/Sandbox-only Co-Ride Sync exports (Node.js runtime).
 * Separated from browser-safe contract.ts so client components never bundle node:* modules.
 */
export { SemiVirtualCorideStore } from './services/semi-virtual-store';
export {
  runCoridePhase5Benchmark,
  type LatencyStatsMs,
  type Phase5BenchmarkReport,
} from './services/phase5-benchmark';
export {
  verifyOsrmAndAudit,
  executeManualShortTripJoinAtomic,
  recordOfflinePrivateTripRecoveryAudit,
  recordTripEndTimerAudit,
  ManualShortTripJoinIdempotencyLedger,
  type AuditedOsrmVerificationParams,
  type AuditedOsrmVerificationResult,
  type AtomicManualShortTripJoinInput,
  type AtomicManualShortTripJoinOutcome,
} from './services/coride-sandbox-audit-ops';
export {
  CORIDE_OSRM_DEFAULT_TIMEOUT_MS,
  CORIDE_OSRM_MAX_RESPONSE_BYTES,
  CORIDE_OSRM_MAX_WAYPOINTS,
  validateOsrmServerBaseUrl,
  fetchAndVerifyOsrmRouteSafely,
  type OsrmBaseUrlValidationResult,
  type ServerOsrmFetchInput,
  type ServerOsrmVerificationResult,
} from './services/osrm-server-adapter';
export {
  fetchVerifyOsrmAndAudit,
  evaluateActiveSessionCandidateWithOsrm,
  type AuditedServerOsrmFetchParams,
  type AuditedServerOsrmFetchResult,
  type ActiveSessionOsrmDedupEntry,
  type ActiveSessionOsrmDecisionParams,
  type ActiveSessionOsrmDecisionResult,
  type ActiveSessionOsrmStage,
} from './services/coride-active-session-osrm-pipeline';
export { handleOsrmVerifyRequest } from './services/coride-osrm-verify-handler';
export {
  CORIDE_NO_STORE_HEADERS,
  handleHealthRequest,
  handleMatchCandidatesRequest,
  handleCreateReservationRequest,
  handleReleaseReservationRequest,
  handleManualShortTripJoinRequest,
  handleScheduledPoolRequest,
  handleStatementRequest,
  type CorideRateLimitResult,
  type CorideScheduledPoolSnapshot,
  type CorideAuthCheckResult,
  type CorideSandboxRouteDeps,
  type CorideRouteOutcome,
} from './services/coride-api-handlers';
export {
  validateCaptainStateActionPayload,
  validateScheduledPoolActionPayload,
  handleCaptainStateRequest,
  handleScheduledPoolActionRequest,
  evaluateDueScheduledPoolReminderBatch,
  type CaptainStateRouteAction,
  type ScheduledPoolRouteAction,
  type ValidatedCaptainStateAction,
  type ValidatedScheduledPoolAction,
  type InAppScheduledReminderEvent,
} from './services/coride-state-and-schedule-handlers';
export {
  dispatchLiveOrSandbox501,
  type CorideLiveExecutorHttpStatus,
  type CorideLiveExecutorOutcome,
  type CorideLiveExecutorPort,
  type CreateTripLiveInput,
  type TransitionTripStatusLiveInput,
  type BoardPassengerLiveInput,
  type DropoffPassengerLiveInput,
  type UpsertLegStatementLiveInput,
  type LockScheduledCaptainLiveInput,
} from './services/coride-live-executor-port';
export {
  validateCreateTripPayload,
  validateTransitionTripStatusPayload,
  validateBoardingActionPayload,
  handleCreateTripRequest,
  handleTransitionTripStatusRequest,
  handleBoardingActionRequest,
  type BoardingRouteAction,
} from './services/coride-lifecycle-handlers';
export {
  CORIDE_RPC_SIGNATURE_MANIFEST,
  mapCorideRpcResultToHttpOutcome,
  createCorideRpcExecutorAdapter,
  type CorideRpcFunctionName,
  type CorideRpcTransportResult,
  type CorideRpcTransport,
  type CorideOsrmLiveVerifier,
  type CorideOsrmAdapterConfig,
  type CorideRpcAdapterDeps,
} from './services/coride-rpc-executor-adapter';
export {
  resolveCorideRpcErrorStatus,
  normalizeCorideRpcPayloadToCamelCase,
} from './services/coride-rpc-response-mapper';
export {
  createCorideLiveRouteDeps,
  type CorideLiveReadQueryPort,
  type CreateCorideLiveRouteDepsInput,
} from './services/coride-live-route-wiring';

import { evaluateDriverTier } from './driver-tier-governance-engine';
import type {
  CaptainRankTier,
  DriverTierEvaluationInput,
  DriverTierEvaluationResult,
  TierGovernanceConfig,
} from './driver-tier-types';
import {
  RANK_V215_APPROVED_CONFIG,
  RANK_V215_ENGINE_VERSION,
  type RankV215UnifiedGovernanceConfig,
} from './rank-v2-unified-config';
import {
  evaluateCaptainUnifiedRankV215,
  type RankV215UnifiedDecision,
  type RankV215UnifiedEvaluationInput,
  type RankV215UnifiedEvaluationResult,
} from './rank-v2-unified-coordinator';
import type { RankV2BilingualMessage, RankV2Tier } from './rank-v2-types';

/** Official Strangler Fig transition modes (always defaults to LEGACY_V1_ONLY). */
export type RankStranglerMode = 'LEGACY_V1_ONLY' | 'SHADOW_COMPARE' | 'V215_ACTIVE';

export const RANK_STRANGLER_ENV_KEY = 'NEXT_PUBLIC_RANK_ENGINE_MODE' as const;
export const RANK_STRANGLER_DEFAULT_MODE: RankStranglerMode = 'LEGACY_V1_ONLY';
export const RANK_STRANGLER_BRIDGE_VERSION = 'V2.17-STRANGLER-BRIDGE' as const;

export interface RankStranglerShadowDiff {
  readonly v1Rank: CaptainRankTier;
  readonly v215Rank: RankV2Tier | 'UNRANKED';
  readonly rankChanged: boolean;
  readonly v1Decision: DriverTierEvaluationResult['decision'];
  readonly v215Decision: RankV215UnifiedDecision;
  readonly decisionChanged: boolean;
  readonly vehicleIsolationVerified: boolean;
  readonly cumulativeLedgerPreserved: number;
}

export interface RankStranglerBridgeInput {
  readonly legacyV1Input: DriverTierEvaluationInput;
  readonly legacyV1ConfigOverride?: Partial<TierGovernanceConfig>;
  readonly unifiedV215Input?: RankV215UnifiedEvaluationInput | null;
  readonly unifiedV215Config?: RankV215UnifiedGovernanceConfig;
}

export interface RankStranglerBridgeOptions {
  readonly mode?: RankStranglerMode | string | null;
}

export interface RankStranglerBridgeResult {
  readonly bridgeVersion: typeof RANK_STRANGLER_BRIDGE_VERSION;
  readonly requestedMode: RankStranglerMode;
  readonly servedEngine: 'V1' | typeof RANK_V215_ENGINE_VERSION;
  readonly servedRank: RankV2Tier | 'UNRANKED';
  readonly servedDecision: string;
  readonly fallbackTriggered: boolean;
  readonly fallbackReason: string | null;
  readonly v1Result: DriverTierEvaluationResult;
  readonly v215Result: RankV215UnifiedEvaluationResult | null;
  readonly shadowDiff: RankStranglerShadowDiff | null;
  readonly explanation: RankV2BilingualMessage;
}

/** Resolves Strangler Fig mode safely; unknown/missing values always return LEGACY_V1_ONLY. */
export function resolveRankStranglerMode(raw?: string | null): RankStranglerMode {
  const candidate =
    typeof raw === 'string'
      ? raw
      : typeof process !== 'undefined' && process?.env
        ? process.env[RANK_STRANGLER_ENV_KEY]
        : undefined;
  const normalized = String(candidate ?? '').trim().toUpperCase();
  if (normalized === 'SHADOW_COMPARE') return 'SHADOW_COMPARE';
  if (normalized === 'V215_ACTIVE') return 'V215_ACTIVE';
  return RANK_STRANGLER_DEFAULT_MODE;
}

function buildShadowDiff(
  v1: DriverTierEvaluationResult,
  v215: RankV215UnifiedEvaluationResult,
): RankStranglerShadowDiff {
  return {
    v1Rank: v1.evaluatedRank,
    v215Rank: v215.nextRank,
    rankChanged: v1.evaluatedRank !== v215.nextRank,
    v1Decision: v1.decision,
    v215Decision: v215.decision,
    decisionChanged: v1.decision !== v215.decision,
    vehicleIsolationVerified: v215.vehicleExcludedFromCaptainRank === true,
    cumulativeLedgerPreserved: v215.cumulativeGrowthPoints,
  };
}

/**
 * Isolated Strangler Fig bridge between live V1 and V2.15-UNIFIED.
 * - LEGACY_V1_ONLY (default): V1 only, zero V2.15 execution.
 * - SHADOW_COMPARE: serves V1 live while computing non-blocking V2.15 diff silently.
 * - V215_ACTIVE: serves V2.15-UNIFIED with automatic fail-safe fallback to V1.
 */
export function evaluateCaptainRankWithStranglerBridge(
  input: RankStranglerBridgeInput,
  options?: RankStranglerBridgeOptions,
): RankStranglerBridgeResult {
  const requestedMode = resolveRankStranglerMode(options?.mode);
  const v1Result = evaluateDriverTier(input.legacyV1Input, input.legacyV1ConfigOverride);

  const serveV1 = (
    fallbackTriggered: boolean,
    fallbackReason: string | null,
    v215Result: RankV215UnifiedEvaluationResult | null,
    shadowDiff: RankStranglerShadowDiff | null,
    explanation: RankV2BilingualMessage = v1Result.explanation,
  ): RankStranglerBridgeResult => ({
    bridgeVersion: RANK_STRANGLER_BRIDGE_VERSION,
    requestedMode,
    servedEngine: 'V1',
    servedRank: v1Result.evaluatedRank,
    servedDecision: v1Result.decision,
    fallbackTriggered,
    fallbackReason,
    v1Result,
    v215Result,
    shadowDiff,
    explanation,
  });

  if (requestedMode === 'LEGACY_V1_ONLY') {
    return serveV1(false, null, null, null);
  }

  if (!input.unifiedV215Input) {
    return serveV1(
      requestedMode === 'V215_ACTIVE',
      'MISSING_V215_INPUT',
      null,
      null,
      requestedMode === 'V215_ACTIVE'
        ? {
            ar: 'تم التراجع الفوري الآمن إلى المحرك الحي V1 لعدم توفر مدخلات V2.15.',
            en: 'Automatic safe fallback to live V1 engine because V2.15 input was not supplied.',
          }
        : v1Result.explanation,
    );
  }

  let v215Result: RankV215UnifiedEvaluationResult;
  try {
    v215Result = evaluateCaptainUnifiedRankV215(
      input.unifiedV215Input,
      { featureEnabled: true },
      input.unifiedV215Config ?? RANK_V215_APPROVED_CONFIG,
    );
  } catch {
    return serveV1(true, 'V215_EVALUATION_EXCEPTION', null, null, {
      ar: 'تم التراجع الفوري الآمن إلى المحرك الحي V1 حمايةً لاستقرار التشغيل.',
      en: 'Automatic safe fallback to live V1 engine triggered to protect runtime stability.',
    });
  }

  const shadowDiff = buildShadowDiff(v1Result, v215Result);

  if (requestedMode === 'SHADOW_COMPARE') {
    return serveV1(false, null, v215Result, shadowDiff);
  }

  if (v215Result.decision === 'ENGINE_DISABLED') {
    return serveV1(true, 'V215_ENGINE_DISABLED', v215Result, shadowDiff, {
      ar: 'تم التراجع الفوري الآمن إلى المحرك الحي V1 لأن المنسّق الموحّد غير مفعّل.',
      en: 'Automatic safe fallback to live V1 engine because unified coordinator was disabled.',
    });
  }

  return {
    bridgeVersion: RANK_STRANGLER_BRIDGE_VERSION,
    requestedMode,
    servedEngine: RANK_V215_ENGINE_VERSION,
    servedRank: v215Result.nextRank,
    servedDecision: v215Result.decision,
    fallbackTriggered: false,
    fallbackReason: null,
    v1Result,
    v215Result,
    shadowDiff,
    explanation: v215Result.explanation,
  };
}

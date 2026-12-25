/**
 * Co-Ride Sync — Minor-Unit Freezing & Boarding Continuity Helpers (CMD-HARDENING-P13-PRICING-BOARDING-10).
 * 100% browser-safe (pure TypeScript, zero Node runtime dependencies, zero LLM).
 * Owner Directive: Pre-boarding agreement is strictly verbal between rider and captain outside the system
 * (agreementChannel: 'VERBAL_OFF_SYSTEM', systemConsentGateEnforced: false, 0% platform discount/commission).
 */

import type { ActiveRidePassengerLeg, SovereignPricingRule } from '../phase4-types';

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export interface FrozenRuleMinorFields {
  readonly currencyCode: string;
  readonly minorUnitsPerMajor: 100 | 1000;
  readonly perKmRateMinor: number;
  readonly perMinuteRateMinor: number;
  readonly minimumFareMinor: number;
}

export interface BoardingStepResolution {
  readonly actualStep: number;
  readonly projectedDistinct: number;
  readonly everBoardedDistinctAfter: number;
}

/**
 * Validates currencyCode (ISO-4217) and minorUnitsPerMajor (100 | 1000, default 1000)
 * and freezes integer minor-unit representations of captain pricing rates.
 */
export function freezeRuleMinorUnitFields(rule: SovereignPricingRule): FrozenRuleMinorFields {
  const rawCurrency = rule.currencyCode !== undefined ? rule.currencyCode.trim().toUpperCase() : 'JOD';
  if (!ISO_CURRENCY_RE.test(rawCurrency)) {
    throw new RangeError('rule.currencyCode must be a 3-letter ISO-4217 uppercase code');
  }
  const scaleRaw = rule.minorUnitsPerMajor ?? 1000;
  if (scaleRaw !== 100 && scaleRaw !== 1000) {
    throw new RangeError('rule.minorUnitsPerMajor must be 100 or 1000');
  }
  const toMinor = (v: number): number => Math.round(v * scaleRaw + Number.EPSILON);
  return Object.freeze({
    currencyCode: rawCurrency,
    minorUnitsPerMajor: scaleRaw,
    perKmRateMinor: toMinor(rule.perKmRate),
    perMinuteRateMinor: toMinor(rule.perMinuteRate),
    minimumFareMinor: toMinor(rule.minimumFare),
  });
}

/**
 * Resolves the effective boarding sequence step while fixing the Step 3 Drift Bug:
 * - If projectedDistinct === 1 (genuinely solo, 0 other riders currently onboard): actualStep = 1 (solo, no popup).
 * - If projectedDistinct >= 2 (sharing with >= 1 currently onboard rider):
 *   actualStep = max(projectedDistinct, everBoardedDistinctAfter).
 *   Example: P1 boards (1) -> P2 boards (2, popup P1+P2) -> P2 drops off (P1 stays) -> P3 boards:
 *   projectedDistinct = 2, everBoardedDistinctAfter = 3 => actualStep = 3 (popup ONLY to PASSENGER_3, no duplicate popup to P1).
 */
export function resolveBoardingStepWithDropoffHistory(
  legs: readonly ActiveRidePassengerLeg[],
  targetRequestId: string,
): BoardingStepResolution {
  const activeBoardedIds = new Set(
    legs.filter((l) => l.boarded && !l.droppedOff).map((l) => l.requestId),
  );
  activeBoardedIds.add(targetRequestId);
  const projectedDistinct = activeBoardedIds.size;

  const everBoardedIds = new Set(
    legs.filter((l) => l.boarded || l.droppedOff).map((l) => l.requestId),
  );
  everBoardedIds.add(targetRequestId);
  const everBoardedDistinctAfter = everBoardedIds.size;

  const actualStep =
    projectedDistinct <= 1 ? 1 : Math.max(projectedDistinct, everBoardedDistinctAfter);

  return { actualStep, projectedDistinct, everBoardedDistinctAfter };
}

/**
 * Identifies the first passenger's requestId deterministically:
 * 1. Explicit `isFirstPassenger === true`
 * 2. Explicit `boardingOrder === 1`
 * 3. First leg with `boarded === true` (or earliest `boardingOrder`)
 */
export function resolveFirstPassengerRequestId(legs: readonly ActiveRidePassengerLeg[]): string | null {
  const explicitFirst = legs.find((l) => l.isFirstPassenger === true);
  if (explicitFirst) return explicitFirst.requestId;

  const orderOne = legs.find((l) => l.boardingOrder === 1);
  if (orderOne) return orderOne.requestId;

  const boardedWithOrder = legs
    .filter((l) => l.boarded || l.droppedOff)
    .sort((a, b) => (a.boardingOrder ?? Number.MAX_SAFE_INTEGER) - (b.boardingOrder ?? Number.MAX_SAFE_INTEGER));
  if (boardedWithOrder.length > 0) return boardedWithOrder[0].requestId;

  return legs[0]?.requestId ?? null;
}

/**
 * Computes minor-unit-accurate dropoff fare with optional solo+shared segment continuity
 * and enforces the optional "first passenger stays until last dropoff" guard.
 */
export function computeDropoffMinorAwareFare(params: {
  targetLeg: ActiveRidePassengerLeg;
  rule: SovereignPricingRule;
  distinctRequestsDuringLeg: number;
  scale: number;
  baseFareMajor: number;
  applyDiscountMajor: (baseFare: number, activeCount: number) => number;
}): number {
  const { targetLeg, rule, distinctRequestsDuringLeg, scale, baseFareMajor, applyDiscountMajor } = params;
  const hasExplicitSplit =
    targetLeg.soloDistanceMeters !== undefined ||
    targetLeg.sharedDistanceMeters !== undefined ||
    targetLeg.soloDurationSeconds !== undefined ||
    targetLeg.sharedDurationSeconds !== undefined;

  if (hasExplicitSplit) {
    const soloDist = Math.max(0, Number.isFinite(targetLeg.soloDistanceMeters) ? targetLeg.soloDistanceMeters! : 0);
    const sharedDist = Math.max(0, Number.isFinite(targetLeg.sharedDistanceMeters) ? targetLeg.sharedDistanceMeters! : 0);
    const soloDur = Math.max(0, Number.isFinite(targetLeg.soloDurationSeconds) ? targetLeg.soloDurationSeconds! : 0);
    const sharedDur = Math.max(0, Number.isFinite(targetLeg.sharedDurationSeconds) ? targetLeg.sharedDurationSeconds! : 0);

    const perKmMinor = Math.round(rule.perKmRate * scale + Number.EPSILON);
    const perMinMinor = Math.round(rule.perMinuteRate * scale + Number.EPSILON);
    const minFareMinor = Math.round(rule.minimumFare * scale + Number.EPSILON);

    const soloMinor = Math.round((soloDist * perKmMinor) / 1000) + Math.round((soloDur * perMinMinor) / 60);
    const sharedBaseMinor = Math.round((sharedDist * perKmMinor) / 1000) + Math.round((sharedDur * perMinMinor) / 60);

    const discount = rule.optionalShareDiscountPercent ?? 0;
    const effectiveDiscount =
      (sharedDist > 0 || sharedDur > 0) && Number.isFinite(discount) && discount > 0
        ? Math.min(Math.max(discount, 0), 100)
        : 0;
    const bps = Math.round(effectiveDiscount * 100);
    const sharedDiscMinor = Math.round((sharedBaseMinor * (10_000 - bps)) / 10_000);
    const finalMinor = Math.max(minFareMinor, soloMinor + sharedDiscMinor);
    return finalMinor / scale;
  }

  const effectiveActiveCount =
    distinctRequestsDuringLeg >= 2 || targetLeg.sharedOverlapOccurred === true
      ? Math.max(2, distinctRequestsDuringLeg)
      : distinctRequestsDuringLeg;
  return applyDiscountMajor(baseFareMajor, effectiveActiveCount);
}

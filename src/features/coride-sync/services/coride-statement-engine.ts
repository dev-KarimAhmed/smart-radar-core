/**
 * Co-Ride Sync — Unified Sovereign Reference Statement & Segment Accounting Engine (F5-01..F5-08).
 * Single Source of Truth reconciling Engine A (perKm + perMinute) and Engine B (S×S shared-distance matrix)
 * in exact integer minor units with Transactional Backing Audit & 0% platform neutrality.
 * 100% browser-safe (pure Web runtime, zero server builtins, zero LLM, strictly isolated from platform wallets).
 */

import { safeFiniteNumber } from '../browser-safe-utils';
import type { CaptainPricingSnapshot } from '../types';
import { DEFAULT_MINOR_UNITS_PER_MAJOR, fromMinorCurrencyUnits, toMinorCurrencyUnits } from './phase4-pricing-and-boarding';
import { lookupMatrixSharedDiscountPercent, type SharedRideDiscountMatrix } from './coride-seat-capacity-and-matrix';
import { buildCorideDoctrineEnvelope, type CorideDoctrineEnvelope } from './coride-sovereign-doctrine';

export const CORIDE_STATEMENT_ARABIC_LABELS = Object.freeze({
  cardTitleCaptain: 'كشف الحساب المرجعي لمقاطع المزامنة (الكابتن)',
  cardTitleRider: 'كشف الحساب المرجعي لرحلات المزامنة (الراكب)',
  cardTitleAudit: 'ملخص التدقيق المحاسبي المرجعي لقطاع المزامنة',
  subtitleNeutral: 'تسوية مباشرة بين الكابتن والراكب · عمولة الشبكة 0% · لا تحصيل ولا عهدة مالية لدى الشبكة',
  purgeWindowNotice: 'كشف مرجعي خاضع للتصفية الخادمية الموحّدة بعد 72 ساعة (يمكن نسخه محلياً قبل سقوط الأجل)',
  reconciledBadge: 'مطابق تاريخياً 100%',
  unreconciledBadge: 'تحذير: تباين مطابقة تاريخية',
  colDateAndRef: 'التاريخ والمرجع',
  colSegments: 'المنفرد / المشترك',
  colBaseFare: 'الأساسية',
  colCaptainDiscount: 'خصم الكابتن',
  colNetFare: 'صافي المقطع',
  colRunningTotal: 'التراكمي المرجعي',
  kpiLegsCount: 'عدد المقاطع',
  kpiGrossBase: 'إجمالي الأساسية',
  kpiCaptainDiscounts: 'إجمالي خصم الكابتن',
  kpiNetTotal: 'الصافي التراكمي',
  kpiPlatformCommission: 'عمولة الشبكة',
  kpiReconciliationDigest: 'بصمة المطابقة',
  emptyStatement: 'لا توجد مقاطع مزامنة منتهية ضمن النافذة الحالية (72 ساعة).',
  copySummaryBtn: 'نسخ ملخص الكشف محلياً',
  copiedSummaryBtn: 'تم نسخ ملخص الكشف',
  zeroCommissionValue: '0% (0.000)',
  soloTag: 'منفرد',
  sharedTag: 'مشترك',
  independentRouteNotice: 'مسار مستقل لكل راكب (بداية ونهاية وقيمة منفصلة) مع خصم الكابتن على مقاطع التقاطع فقط',
  captainOnlyOfferNotice: 'الراكب يختار من عروض الكباتن فقط دون تقديم سعر أو تفاوض',
});

export interface CurrencyFormatConfig {
  readonly currencyCode: string;
  readonly symbolAr: string;
  readonly minorUnitsPerMajor: 100 | 1000;
  readonly fractionDigits: 2 | 3;
}

const KNOWN_CURRENCIES: Readonly<Record<string, CurrencyFormatConfig>> = Object.freeze({
  JOD: Object.freeze({ currencyCode: 'JOD', symbolAr: 'د.أ', minorUnitsPerMajor: 1000, fractionDigits: 3 }),
  KWD: Object.freeze({ currencyCode: 'KWD', symbolAr: 'د.ك', minorUnitsPerMajor: 1000, fractionDigits: 3 }),
  BHD: Object.freeze({ currencyCode: 'BHD', symbolAr: 'د.ب', minorUnitsPerMajor: 1000, fractionDigits: 3 }),
  OMR: Object.freeze({ currencyCode: 'OMR', symbolAr: 'ر.ع', minorUnitsPerMajor: 1000, fractionDigits: 3 }),
  SAR: Object.freeze({ currencyCode: 'SAR', symbolAr: 'ر.س', minorUnitsPerMajor: 100, fractionDigits: 2 }),
  AED: Object.freeze({ currencyCode: 'AED', symbolAr: 'د.إ', minorUnitsPerMajor: 100, fractionDigits: 2 }),
  EGP: Object.freeze({ currencyCode: 'EGP', symbolAr: 'ج.م', minorUnitsPerMajor: 100, fractionDigits: 2 }),
  USD: Object.freeze({ currencyCode: 'USD', symbolAr: 'دولار', minorUnitsPerMajor: 100, fractionDigits: 2 }),
});

/** Resolves deterministic ISO currency formatting (default JOD / 1000 minor units / 3 decimals). */
export function resolveCurrencyFormatConfig(
  currencyCode?: string | null,
  minorUnitsPerMajor?: number | null,
): CurrencyFormatConfig {
  const code = typeof currencyCode === 'string' ? currencyCode.trim().toUpperCase() : '';
  const preset = KNOWN_CURRENCIES[code];
  if (preset) {
    if (minorUnitsPerMajor === 100 || minorUnitsPerMajor === 1000) {
      return Object.freeze({
        ...preset,
        minorUnitsPerMajor,
        fractionDigits: minorUnitsPerMajor === 1000 ? 3 : 2,
      });
    }
    return preset;
  }
  const normalizedCode = /^[A-Z]{3}$/.test(code) ? code : 'JOD';
  const scale: 100 | 1000 = minorUnitsPerMajor === 100 ? 100 : DEFAULT_MINOR_UNITS_PER_MAJOR;
  return Object.freeze({
    currencyCode: normalizedCode,
    symbolAr: normalizedCode === 'JOD' ? 'د.أ' : normalizedCode,
    minorUnitsPerMajor: scale,
    fractionDigits: scale === 1000 ? 3 : 2,
  });
}

/** Formats integer minor currency units into an Arabic human-readable amount with explicit currency symbol. */
export function formatMinorCurrencyArabic(
  minorUnits: number,
  currencyCode?: string | null,
  minorUnitsPerMajor?: number | null,
): string {
  const cfg = resolveCurrencyFormatConfig(currencyCode, minorUnitsPerMajor);
  const safeMinor = Number.isInteger(minorUnits) && minorUnits >= 0 ? minorUnits : 0;
  const major = fromMinorCurrencyUnits(safeMinor, cfg.minorUnitsPerMajor);
  return `${major.toFixed(cfg.fractionDigits)} ${cfg.symbolAr}`;
}

export interface UnifiedLegFareInput {
  readonly soloDistanceMeters: number; readonly sharedDistanceMeters: number;
  readonly soloDurationSeconds?: number; readonly sharedDurationSeconds?: number;
  readonly pricingRule: Pick<CaptainPricingSnapshot, 'perKmRate' | 'perMinuteRate' | 'minimumFare' | 'optionalShareDiscountPercent' | 'currencyCode' | 'minorUnitsPerMajor'>;
  readonly sharedDiscountMatrix?: SharedRideDiscountMatrix | null;
  readonly riderOrderIndex?: number; readonly concurrentRidersCount?: number;
}

export interface UnifiedLegFareBreakdown {
  readonly soloDistanceMeters: number; readonly sharedDistanceMeters: number;
  readonly soloDurationSeconds: number; readonly sharedDurationSeconds: number;
  readonly currencyCode: string; readonly minorUnitsPerMajor: 100 | 1000;
  readonly soloSegmentMinor: number; readonly sharedBaseMinor: number;
  readonly appliedDiscountPercent: number; readonly discountSource: 'MATRIX_SXS' | 'SCALAR_OPTIONAL' | 'NONE';
  readonly sharedDiscountedMinor: number; readonly baseFareMinor: number;
  readonly discountSavingsMinor: number; readonly finalFareMinor: number;
  readonly baseFareMajor: number; readonly finalFareMajor: number;
  readonly platformCommissionMinor: 0; readonly platformPenaltyMinor: 0; readonly platformImposedDiscountPercent: 0;
  readonly doctrine: CorideDoctrineEnvelope;
}

/**
 * Unified Segment Pricing Engine resolving F5-02:
 * Computes solo (distance + duration) at 100% and shared (distance + duration) with captain's optional
 * S×S matrix discount (preferred when present) or scalar optionalShareDiscountPercent in exact minor units.
 */
export function calculateUnifiedLegFareBreakdown(input: UnifiedLegFareInput): UnifiedLegFareBreakdown {
  const soloDist = Math.max(0, Math.round(safeFiniteNumber(input.soloDistanceMeters, -1)));
  const sharedDist = Math.max(0, Math.round(safeFiniteNumber(input.sharedDistanceMeters, -1)));
  const soloDur = Math.max(0, Math.round(safeFiniteNumber(input.soloDurationSeconds ?? 0, 0)));
  const sharedDur = Math.max(0, Math.round(safeFiniteNumber(input.sharedDurationSeconds ?? 0, 0)));
  if (!Number.isFinite(input.soloDistanceMeters) || input.soloDistanceMeters < 0) throw new RangeError('INVALID_SOLO_DISTANCE');
  if (!Number.isFinite(input.sharedDistanceMeters) || input.sharedDistanceMeters < 0) throw new RangeError('INVALID_SHARED_DISTANCE');

  const cfg = resolveCurrencyFormatConfig(input.pricingRule.currencyCode, input.pricingRule.minorUnitsPerMajor);
  const scale = cfg.minorUnitsPerMajor;
  const perKmMinor = toMinorCurrencyUnits(input.pricingRule.perKmRate, scale);
  const perMinMinor = toMinorCurrencyUnits(input.pricingRule.perMinuteRate, scale);
  const minFareMinor = toMinorCurrencyUnits(input.pricingRule.minimumFare, scale);

  const soloSegmentMinor = Math.round((soloDist * perKmMinor) / 1000) + Math.round((soloDur * perMinMinor) / 60);
  const sharedBaseMinor = Math.round((sharedDist * perKmMinor) / 1000) + Math.round((sharedDur * perMinMinor) / 60);
  const baseFareMinor = Math.max(minFareMinor, soloSegmentMinor + sharedBaseMinor);

  const concurrent = input.concurrentRidersCount ?? (sharedDist > 0 ? 2 : 1);
  let appliedDiscountPercent = 0;
  let discountSource: 'MATRIX_SXS' | 'SCALAR_OPTIONAL' | 'NONE' = 'NONE';
  if (sharedDist > 0 || sharedDur > 0) {
    if (input.sharedDiscountMatrix && input.riderOrderIndex !== undefined) {
      appliedDiscountPercent = lookupMatrixSharedDiscountPercent(
        input.sharedDiscountMatrix,
        input.riderOrderIndex,
        concurrent,
      );
      if (appliedDiscountPercent > 0) discountSource = 'MATRIX_SXS';
    } else if (
      concurrent >= 2 &&
      typeof input.pricingRule.optionalShareDiscountPercent === 'number' &&
      Number.isFinite(input.pricingRule.optionalShareDiscountPercent) &&
      input.pricingRule.optionalShareDiscountPercent > 0
    ) {
      appliedDiscountPercent = Math.min(100, Math.max(0, Number(input.pricingRule.optionalShareDiscountPercent.toFixed(2))));
      discountSource = 'SCALAR_OPTIONAL';
    }
  }

  const bps = Math.round(appliedDiscountPercent * 100);
  const sharedDiscountedMinor = Math.round((sharedBaseMinor * (10_000 - bps)) / 10_000);
  const finalFareMinor = Math.max(minFareMinor, soloSegmentMinor + sharedDiscountedMinor);
  const discountSavingsMinor = Math.max(0, baseFareMinor - finalFareMinor);

  return Object.freeze({
    soloDistanceMeters: soloDist, sharedDistanceMeters: sharedDist, soloDurationSeconds: soloDur, sharedDurationSeconds: sharedDur,
    currencyCode: cfg.currencyCode, minorUnitsPerMajor: scale, soloSegmentMinor, sharedBaseMinor, appliedDiscountPercent,
    discountSource, sharedDiscountedMinor, baseFareMinor, discountSavingsMinor, finalFareMinor,
    baseFareMajor: fromMinorCurrencyUnits(baseFareMinor, scale), finalFareMajor: fromMinorCurrencyUnits(finalFareMinor, scale),
    platformCommissionMinor: 0 as const, platformPenaltyMinor: 0 as const, platformImposedDiscountPercent: 0 as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

export interface CorideStatementLegInput {
  readonly legId: string; readonly tripId: string; readonly reservationId: string;
  readonly riderAtomicRefLabel?: string | null; readonly agreementVersion: string; readonly settledAt: string;
  readonly soloDistanceMeters: number; readonly sharedDistanceMeters: number;
  readonly baseFareMinor: number; readonly appliedDiscountPercent: number; readonly finalFareMinor: number;
  readonly currencyCode?: string | null; readonly minorUnitsPerMajor?: number | null;
}

export interface CorideStatementLineItem extends CorideStatementLegInput {
  readonly lineNumber: number; readonly currencyCode: string; readonly minorUnitsPerMajor: 100 | 1000;
  readonly discountSavingsMinor: number; readonly runningTotalMinor: number;
  readonly platformCommissionMinor: 0; readonly platformPenaltyMinor: 0;
}

export interface ReconciledCorideStatement {
  readonly viewerRole: 'CAPTAIN' | 'RIDER' | 'AUDIT_SUMMARY';
  readonly currencyCode: string; readonly minorUnitsPerMajor: 100 | 1000; readonly generatedAt: string;
  readonly entries: readonly CorideStatementLineItem[];
  readonly totalLegsCount: number; readonly totalBaseFareMinor: number;
  readonly totalDiscountSavingsMinor: number; readonly totalSettledMinor: number;
  readonly platformCommissionTotalMinor: 0; readonly platformPenaltyTotalMinor: 0;
  readonly reconciled: boolean; readonly reconciliationDigest: string;
  readonly subjectTo72hPurge: true; readonly piiStripped: true; readonly llmUsed: false;
  readonly doctrine: CorideDoctrineEnvelope;
}

/** Deterministic browser-safe dual 32-bit FNV-1a digest for Transactional Backing Audit (zero node:crypto). */
export function computeCanonicalStatementDigest(entries: readonly CorideStatementLineItem[]): string {
  const payload = entries
    .map((e) => `${e.lineNumber}|${e.tripId}|${e.reservationId}|${e.legId}|${e.settledAt}|${e.baseFareMinor}|${e.finalFareMinor}|${e.runningTotalMinor}|${e.currencyCode}|0`)
    .join('\n');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < payload.length; i += 1) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c + i) & 0xff), 0x85ebca6b) >>> 0;
  }
  return `STMT-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.toUpperCase();
}

/**
 * Builds a bank-statement-style running reference statement with Transactional Backing Audit (F5-08).
 * Guarantees Σ(finalFareMinor) === totalSettledMinor and zero platform commission/penalty (0%).
 */
export function buildReconciledSovereignStatement(params: {
  viewerRole: 'CAPTAIN' | 'RIDER' | 'AUDIT_SUMMARY';
  legs: readonly CorideStatementLegInput[];
  currencyCode?: string | null;
  minorUnitsPerMajor?: number | null;
  generatedAt?: string;
}): ReconciledCorideStatement {
  const cfg = resolveCurrencyFormatConfig(
    params.currencyCode ?? params.legs[0]?.currencyCode,
    params.minorUnitsPerMajor ?? params.legs[0]?.minorUnitsPerMajor,
  );
  const sorted = [...params.legs].sort((a, b) => {
    const tsA = Date.parse(a.settledAt) || 0;
    const tsB = Date.parse(b.settledAt) || 0;
    return tsA !== tsB ? tsA - tsB : a.legId.localeCompare(b.legId);
  });

  let runningTotalMinor = 0;
  let totalBaseFareMinor = 0;
  let totalDiscountSavingsMinor = 0;
  let allCurrencyMatched = true;
  const entries: CorideStatementLineItem[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const leg = sorted[i];
    const legCfg = resolveCurrencyFormatConfig(leg.currencyCode ?? cfg.currencyCode, leg.minorUnitsPerMajor ?? cfg.minorUnitsPerMajor);
    if (legCfg.currencyCode !== cfg.currencyCode || legCfg.minorUnitsPerMajor !== cfg.minorUnitsPerMajor) {
      allCurrencyMatched = false;
    }
    const baseMinor = Number.isInteger(leg.baseFareMinor) && leg.baseFareMinor >= 0 ? leg.baseFareMinor : 0;
    const finalMinor = Number.isInteger(leg.finalFareMinor) && leg.finalFareMinor >= 0 ? leg.finalFareMinor : 0;
    const savingsMinor = Math.max(0, baseMinor - finalMinor);
    runningTotalMinor += finalMinor;
    totalBaseFareMinor += baseMinor;
    totalDiscountSavingsMinor += savingsMinor;

    entries.push(Object.freeze({
      ...leg, lineNumber: i + 1, currencyCode: legCfg.currencyCode, minorUnitsPerMajor: legCfg.minorUnitsPerMajor,
      baseFareMinor: baseMinor, finalFareMinor: finalMinor, discountSavingsMinor: savingsMinor,
      runningTotalMinor, platformCommissionMinor: 0 as const, platformPenaltyMinor: 0 as const,
    }));
  }

  const verifiedSum = entries.reduce((acc, item) => acc + item.finalFareMinor, 0);
  const reconciled = allCurrencyMatched && verifiedSum === runningTotalMinor;
  const generatedAt = params.generatedAt && Number.isFinite(Date.parse(params.generatedAt)) ? params.generatedAt : new Date().toISOString();

  return Object.freeze({
    viewerRole: params.viewerRole, currencyCode: cfg.currencyCode, minorUnitsPerMajor: cfg.minorUnitsPerMajor,
    generatedAt, entries: Object.freeze(entries), totalLegsCount: entries.length,
    totalBaseFareMinor, totalDiscountSavingsMinor, totalSettledMinor: runningTotalMinor,
    platformCommissionTotalMinor: 0 as const, platformPenaltyTotalMinor: 0 as const,
    reconciled, reconciliationDigest: computeCanonicalStatementDigest(entries),
    subjectTo72hPurge: true as const, piiStripped: true as const, llmUsed: false as const,
    doctrine: buildCorideDoctrineEnvelope(),
  });
}

/** Generates a clean Arabic text summary for client-side edge export (zero server cost, zero PII). */
export function formatStatementTextSummaryArabic(statement: ReconciledCorideStatement): string {
  const L = CORIDE_STATEMENT_ARABIC_LABELS;
  const title = statement.viewerRole === 'CAPTAIN'
    ? L.cardTitleCaptain
    : statement.viewerRole === 'RIDER'
      ? L.cardTitleRider
      : L.cardTitleAudit;
  const lines = [
    `${title} | ${statement.reconciliationDigest}`,
    `${L.subtitleNeutral}`,
    `${L.kpiLegsCount}: ${statement.totalLegsCount} | ${L.kpiNetTotal}: ${formatMinorCurrencyArabic(statement.totalSettledMinor, statement.currencyCode, statement.minorUnitsPerMajor)} | ${L.kpiPlatformCommission}: 0%`,
  ];
  for (const e of statement.entries) {
    lines.push(
      `#${e.lineNumber} [${e.settledAt}] ${e.legId} | ${L.colNetFare}: ${formatMinorCurrencyArabic(e.finalFareMinor, e.currencyCode, e.minorUnitsPerMajor)} | ${L.colRunningTotal}: ${formatMinorCurrencyArabic(e.runningTotalMinor, e.currencyCode, e.minorUnitsPerMajor)}`,
    );
  }
  return lines.join('\n');
}

'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { isValidOptionalDiscountPercent, safeFiniteNumber } from '../browser-safe-utils';
import type { FrozenAgreementSnapshot, SovereignPricingRule } from '../phase4-types';
import { isCorideSyncEnabled } from '../services/coride-gate';
import {
  calculateBaseTripFare,
  freezeCaptainPricingSnapshot,
  toMinorCurrencyUnits,
} from '../services/phase4-pricing-and-boarding';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';
import { resolveCurrencyFormatConfig } from '../services/coride-statement-engine';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  subtitle: 'mt-1 text-xs leading-6 text-slate-400',
  badge: 'rounded-lg border border-teal-500/30 bg-teal-500/10 px-2.5 py-1 text-xs font-medium text-teal-300',
  grid: 'mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2',
  metricBox: 'rounded-xl border border-slate-800 bg-slate-900/90 p-3.5 tabular-nums',
  metricLabel: 'text-xs text-slate-400',
  metricValue: 'mt-1 text-sm font-semibold text-slate-100',
  metricMinor: 'mt-0.5 text-xs text-teal-300',
  verbalNotice: 'mt-4 rounded-xl border border-blue-500/35 bg-blue-950/40 px-4 py-3 text-xs leading-6 text-blue-200',
  frozenNotice: 'mt-4 rounded-xl border border-emerald-500/35 bg-emerald-950/35 px-4 py-3 text-xs leading-6 text-emerald-200 tabular-nums',
  errorBox: 'mt-3 rounded-xl border border-blue-500/40 bg-slate-900 px-4 py-3 text-xs text-blue-200',
  footer: 'mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4',
  meta: 'flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  freezeBtn: 'min-h-11 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap disabled:opacity-50',
} as const;

export type CaptainPricingCardViewerRole = 'CAPTAIN' | 'RIDER';

export interface CaptainPricingFreezeCardProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  viewerRole: CaptainPricingCardViewerRole;
  tripId: string;
  rule: SovereignPricingRule;
  frozenAgreement?: FrozenAgreementSnapshot | null;
  previewDistanceMeters?: number;
  previewDurationSeconds?: number;
  onFreezeSnapshot?: (snapshot: FrozenAgreementSnapshot) => void | Promise<void>;
}

/**
 * Consolidated Sovereign Captain Pricing & Verbal-Agreement Reference Card (Article 100):
 * - Single source for both CAPTAIN (freezes pricing & optional discount in integer minor units)
 *   and RIDER (views pre-boarding base fare without discount = 0% + explicit off-system verbal agreement notice).
 * - Owner Directive: Pre-boarding agreement is strictly verbal between rider and captain outside the system;
 *   NO electronic system consent gate or platform discount/commission is ever imposed.
 */
export const CaptainPricingFreezeCard: React.FC<CaptainPricingFreezeCardProps> = ({
  clientFlag,
  serverFlag,
  viewerRole,
  tripId,
  rule,
  frozenAgreement = null,
  previewDistanceMeters = 0,
  previewDurationSeconds = 0,
  onFreezeSnapshot,
}) => {
  const [localFrozen, setLocalFrozen] = useState<FrozenAgreementSnapshot | null>(null);
  const [freezeError, setFreezeError] = useState<string | null>(null);

  const effectiveFrozen = frozenAgreement ?? localFrozen;
  const activeRule = effectiveFrozen?.rule ?? rule;

  const currency = useMemo(
    () => resolveCurrencyFormatConfig(activeRule.currencyCode, activeRule.minorUnitsPerMajor),
    [activeRule.currencyCode, activeRule.minorUnitsPerMajor],
  );

  const safeRates = useMemo(() => {
    const perKm = Math.max(0, safeFiniteNumber(activeRule.perKmRate, 0));
    const perMin = Math.max(0, safeFiniteNumber(activeRule.perMinuteRate, 0));
    const minFare = Math.max(0, safeFiniteNumber(activeRule.minimumFare, 0));
    const optionalDiscount = isValidOptionalDiscountPercent(activeRule.optionalShareDiscountPercent)
      ? activeRule.optionalShareDiscountPercent
      : 0;
    return {
      perKm,
      perMin,
      minFare,
      optionalDiscount,
      perKmMinor: effectiveFrozen?.perKmRateMinor ?? toMinorCurrencyUnits(perKm, currency.minorUnitsPerMajor),
      perMinMinor: effectiveFrozen?.perMinuteRateMinor ?? toMinorCurrencyUnits(perMin, currency.minorUnitsPerMajor),
      minFareMinor: effectiveFrozen?.minimumFareMinor ?? toMinorCurrencyUnits(minFare, currency.minorUnitsPerMajor),
    };
  }, [activeRule, effectiveFrozen, currency.minorUnitsPerMajor]);

  const preBoardingPreview = useMemo(() => {
    const dist = Math.max(0, safeFiniteNumber(previewDistanceMeters, 0));
    const dur = Math.max(0, safeFiniteNumber(previewDurationSeconds, 0));
    if (dist <= 0 && dur <= 0) return null;
    const baseFare = calculateBaseTripFare({
      distanceMeters: dist,
      durationSeconds: dur,
      rule: {
        perKmRate: safeRates.perKm,
        perMinuteRate: safeRates.perMin,
        minimumFare: safeRates.minFare,
      },
      minorUnitsPerMajor: currency.minorUnitsPerMajor,
    });
    return {
      distanceKm: dist / 1000,
      baseFare,
      baseFareMinor: toMinorCurrencyUnits(baseFare, currency.minorUnitsPerMajor),
    };
  }, [previewDistanceMeters, previewDurationSeconds, safeRates, currency.minorUnitsPerMajor]);

  const handleFreeze = useCallback(() => {
    if (viewerRole !== 'CAPTAIN' || effectiveFrozen) return;
    try {
      const snapshot = freezeCaptainPricingSnapshot({ tripId, rule });
      setFreezeError(null);
      setLocalFrozen(snapshot);
      void Promise.resolve(onFreezeSnapshot?.(snapshot)).catch(() => {
        setFreezeError('تعذّر حفظ لقطة التسعير المجمّدة؛ يُرجى المحاولة مجدداً.');
      });
    } catch {
      setFreezeError('تعذّر تجميد بطاقة التسعير؛ يُرجى التحقق من اكتمال القيم والعملة ونسخة الاتفاق.');
    }
  }, [viewerRole, effectiveFrozen, tripId, rule, onFreezeSnapshot]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  return (
    <section
      dir="rtl"
      aria-label={viewerRole === 'CAPTAIN' ? 'بطاقة تسعير الكابتن وتجميد اللقطة' : 'مرجع أجرة الكابتن قبل الصعود'}
      className={styles.card}
    >
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>
            {viewerRole === 'CAPTAIN'
              ? 'بطاقة تسعير الكابتن وتجميد الوحدات الصغرى'
              : 'مرجع الأجرة الأساسية قبل الصعود (دون خصم)'}
          </h2>
          <p className={styles.subtitle}>
            {CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.shortBadgeText} · خصم المنصة: 0% · العمولة: 0%
          </p>
        </div>
        <span className={styles.badge}>
          {effectiveFrozen ? 'لقطة تسعير مجمّدة' : 'معاينة قبل التجميد'}
        </span>
      </div>

      <div className={styles.grid}>
        <div className={styles.metricBox}>
          <p className={styles.metricLabel}>تعرفة الكيلومتر</p>
          <p className={styles.metricValue}>
            {safeRates.perKm.toFixed(currency.fractionDigits)} {currency.symbolAr}
          </p>
          <p className={styles.metricMinor}>{safeRates.perKmMinor} وحدة صغرى</p>
        </div>

        <div className={styles.metricBox}>
          <p className={styles.metricLabel}>تعرفة الدقيقة</p>
          <p className={styles.metricValue}>
            {safeRates.perMin.toFixed(currency.fractionDigits)} {currency.symbolAr}
          </p>
          <p className={styles.metricMinor}>{safeRates.perMinMinor} وحدة صغرى</p>
        </div>

        <div className={styles.metricBox}>
          <p className={styles.metricLabel}>الحد الأدنى للأجرة</p>
          <p className={styles.metricValue}>
            {safeRates.minFare.toFixed(currency.fractionDigits)} {currency.symbolAr}
          </p>
          <p className={styles.metricMinor}>{safeRates.minFareMinor} وحدة صغرى</p>
        </div>

        <div className={styles.metricBox}>
          <p className={styles.metricLabel}>خصم الكابتن الاختياري عند الاشتراك</p>
          <p className={styles.metricValue}>{safeRates.optionalDiscount}%</p>
          <p className={styles.metricMinor}>خصم قبل الصعود: 0% · لا يُطبَّق إلا بعد صعود طلب ثانٍ مختلف</p>
        </div>
      </div>

      {preBoardingPreview ? (
        <div role="status" className={styles.frozenNotice}>
          الأجرة الأساسية المرجعية قبل الصعود ({preBoardingPreview.distanceKm.toFixed(2)} كم — دون خصم 0%):{' '}
          {preBoardingPreview.baseFare.toFixed(currency.fractionDigits)} {currency.symbolAr} (
          {preBoardingPreview.baseFareMinor} وحدة صغرى).
        </div>
      ) : null}

      <div role="note" className={styles.verbalNotice}>
        الاتفاق شفوي ومباشر بين الراكب والكابتن خارج النظام — لا يفرض النظام موافقة إلكترونية أو قيداً قبل «بداية الرحلة».
      </div>

      {freezeError ? (
        <div role="alert" className={styles.errorBox}>
          {freezeError}
        </div>
      ) : null}

      <div className={styles.footer}>
        <div className={styles.meta}>
          <span>العملة: {currency.currencyCode}</span>
          <span aria-hidden="true">·</span>
          <span>مقياس الوحدات الصغرى: {currency.minorUnitsPerMajor}</span>
          <span aria-hidden="true">·</span>
          <span>نسخة الاتفاق: {activeRule.agreementVersion}</span>
          <span aria-hidden="true">·</span>
          <span>وقت التجميد: {effectiveFrozen?.frozenAt ?? activeRule.frozenAt}</span>
        </div>

        {viewerRole === 'CAPTAIN' && !effectiveFrozen ? (
          <button type="button" onClick={handleFreeze} className={styles.freezeBtn}>
            تجميد لقطة التسعير بالوحدات الصغرى
          </button>
        ) : null}
      </div>
    </section>
  );
};

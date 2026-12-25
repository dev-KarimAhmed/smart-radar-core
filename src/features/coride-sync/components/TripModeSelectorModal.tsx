'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { isValidOptionalDiscountPercent } from '../browser-safe-utils';
import { isCorideSyncEnabled, isValidRequestedSeatCount } from '../services/coride-gate';
import {
  computeSequentialRemainingSeats,
  type SequentialSeatAllocation,
} from '../services/coride-seat-capacity-and-matrix';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';
import { shouldStopAcceptingNewRequests } from '../services/phase4-state-and-schedule';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex items-start justify-between gap-4 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  metaRow: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  closeBtn: 'min-h-11 min-w-11 shrink-0 rounded-xl border border-slate-800 bg-slate-900 px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 whitespace-nowrap',
  optionsGrid: 'mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2',
  optionRow: 'flex items-stretch gap-2',
  sharedBtn: 'min-h-12 flex-1 rounded-xl border border-teal-500/40 bg-teal-500/15 px-4 py-3 text-right transition-colors hover:bg-teal-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400',
  privateBtn: 'min-h-12 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-right transition-colors hover:border-blue-500/50 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400',
  optionLabel: 'block text-sm font-semibold text-slate-100 whitespace-nowrap',
  optionHint: 'mt-1 block text-xs text-slate-400',
  helpBtn: 'flex min-h-12 min-w-11 shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-sm font-semibold text-teal-400 transition-colors hover:border-teal-500/50 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400',
  helpBtnActive: 'flex min-h-12 min-w-11 shrink-0 items-center justify-center rounded-xl border border-teal-400 bg-teal-500/20 text-sm font-semibold text-teal-200 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400',
  explanationBox: 'mt-4 rounded-xl border border-slate-800 bg-slate-900/90 p-4 text-xs leading-6 text-slate-300',
  explanationTitle: 'mb-1 text-sm font-semibold text-teal-300',
  neutralNote: 'mt-4 border-t border-slate-800/80 pt-3 text-xs text-slate-400',
} as const;

export type TripModeExplanationTopic = 'SHARED_VS_PRIVATE' | 'DISCOUNT_RULES';

export interface TripModeSelectorModalProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  /** True when trip falls inside captain's short-trip table (auto-sync stays hidden). */
  isShortTripByCaptainTable: boolean;
  /** Optional route distance vs captain shortTripMaxMeters double-guard. */
  tripDistanceMeters?: number;
  captainShortTripMaxMeters?: number | null;
  availablePassengerSeats?: number;
  totalVehicleSeatCapacity?: number;
  reservedAllocations?: readonly SequentialSeatAllocation[];
  tripClosedOrEnded?: boolean;
  captainPausedIntake?: boolean;
  hasSafeValidSegment?: boolean;
  routeFeasibilityMet?: boolean;
  showFullCapacityNotice?: boolean;
  requestedSeats?: number;
  onRequestedSeatsChange?: (nextSeats: number) => void;
  captainOptionalDiscountPercent?: number | null;
  onSelectMode: (mode: 'PRIVATE_TRIP' | 'SHARED_OR_SYNC') => void;
  onOpenExplanation?: (topic: TripModeExplanationTopic) => void;
  onClose?: () => void;
}

/**
 * Dual Fail-Closed Trip Mode Selector with cumulative remaining seats, cancelled 75% cutoff, and (?) disclosures.
 */
export const TripModeSelectorModal: React.FC<TripModeSelectorModalProps> = ({
  clientFlag,
  serverFlag,
  isShortTripByCaptainTable,
  tripDistanceMeters,
  captainShortTripMaxMeters = null,
  availablePassengerSeats,
  totalVehicleSeatCapacity,
  reservedAllocations,
  tripClosedOrEnded = false,
  captainPausedIntake = false,
  hasSafeValidSegment = true,
  routeFeasibilityMet = true,
  showFullCapacityNotice = false,
  requestedSeats = 1,
  onRequestedSeatsChange,
  captainOptionalDiscountPercent = null,
  onSelectMode,
  onOpenExplanation,
  onClose,
}) => {
  const [activeTopic, setActiveTopic] = useState<TripModeExplanationTopic | null>(null);

  useEffect(() => {
    setActiveTopic(null);
  }, [
    clientFlag,
    serverFlag,
    isShortTripByCaptainTable,
    tripDistanceMeters,
    captainShortTripMaxMeters,
    availablePassengerSeats,
    reservedAllocations,
  ]);

  const handleToggleExplanation = useCallback(
    (topic: TripModeExplanationTopic) => {
      setActiveTopic((prev) => (prev === topic ? null : topic));
      onOpenExplanation?.(topic);
    },
    [onOpenExplanation],
  );

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  if (!isValidRequestedSeatCount(requestedSeats)) {
    return null;
  }

  const hasInvalidDistanceMetrics =
    (tripDistanceMeters !== undefined &&
      (!Number.isFinite(tripDistanceMeters) || tripDistanceMeters <= 0)) ||
    (captainShortTripMaxMeters !== null &&
      (!Number.isFinite(captainShortTripMaxMeters) || captainShortTripMaxMeters < 0));
  if (hasInvalidDistanceMetrics) {
    return null;
  }

  const withinCaptainShortRange =
    isShortTripByCaptainTable ||
    (typeof tripDistanceMeters === 'number' &&
      Number.isFinite(tripDistanceMeters) &&
      typeof captainShortTripMaxMeters === 'number' &&
      Number.isFinite(captainShortTripMaxMeters) &&
      captainShortTripMaxMeters > 0 &&
      tripDistanceMeters <= captainShortTripMaxMeters);

  if (withinCaptainShortRange) {
    return null;
  }

  const cumulativeSeatState =
    reservedAllocations !== undefined &&
    typeof totalVehicleSeatCapacity === 'number' &&
    Number.isInteger(totalVehicleSeatCapacity) &&
    totalVehicleSeatCapacity >= 1 &&
    totalVehicleSeatCapacity <= 8
      ? computeSequentialRemainingSeats(totalVehicleSeatCapacity, reservedAllocations)
      : null;

  const effectiveAvailableSeats =
    cumulativeSeatState !== null ? cumulativeSeatState.remainingSeats : availablePassengerSeats;

  const intakeDecision = shouldStopAcceptingNewRequests({
    availableSeats: effectiveAvailableSeats ?? 1,
    tripClosedOrEnded,
    captainPausedIntake,
    hasSafeValidSegment,
    routeFeasibilitySatisfied: routeFeasibilityMet,
  });

  const capacityInvalidOrInsufficient =
    effectiveAvailableSeats !== undefined &&
    (!Number.isInteger(effectiveAvailableSeats) ||
      effectiveAvailableSeats < 1 ||
      effectiveAvailableSeats < requestedSeats ||
      intakeDecision.stopAcceptingNewRequests);
  if (capacityInvalidOrInsufficient) {
    if (!showFullCapacityNotice) return null;
    return (
      <section dir="rtl" role="status" aria-label="حالة امتلاء المقاعد وإغلاق المزامنة" className={styles.card}>
        <div className={styles.header}>
          <div>
            <h2 className={styles.title}>تم إغلاق استقبال طلبات المزامنة الجديدة</h2>
            <p className={styles.optionHint}>
              المقاعد المتبقية التراكمية: {Math.max(0, effectiveAvailableSeats ?? 0)} · الإغلاق الآلي عند 75% ملغى دستورياً ويعتمد الإغلاق حصراً على المقاعد الشاغرة والجدوى التشغيلية.
            </p>
          </div>
          {onClose ? (
            <button type="button" onClick={onClose} className={styles.closeBtn}>
              إغلاق
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  const configuredCap =
    typeof totalVehicleSeatCapacity === 'number' && Number.isInteger(totalVehicleSeatCapacity) && totalVehicleSeatCapacity >= 1
      ? Math.min(8, totalVehicleSeatCapacity)
      : 8;

  const maxSelectableSeats =
    typeof effectiveAvailableSeats === 'number' && Number.isInteger(effectiveAvailableSeats)
      ? Math.min(configuredCap, effectiveAvailableSeats)
      : configuredCap;

  const hasOptionalDiscount =
    isValidOptionalDiscountPercent(captainOptionalDiscountPercent) &&
    captainOptionalDiscountPercent > 0;

  return (
    <section
      dir="rtl"
      role="dialog"
      aria-label="اختيار نمط الرحلة"
      className={styles.card}
    >
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>اختيار نمط الرحلة</h2>
          <div className={styles.metaRow}>
            <span>المقاعد المطلوبة: {requestedSeats}</span>
            {typeof effectiveAvailableSeats === 'number' ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  المقاعد المتبقية المتاحة: {effectiveAvailableSeats}
                  {typeof totalVehicleSeatCapacity === 'number' && Number.isInteger(totalVehicleSeatCapacity) && totalVehicleSeatCapacity >= effectiveAvailableSeats
                    ? ` من ${totalVehicleSeatCapacity}`
                    : ''}
                </span>
              </>
            ) : null}
            {onRequestedSeatsChange ? (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  aria-label="تقليل عدد المقاعد المطلوبة"
                  disabled={requestedSeats <= 1}
                  onClick={() => onRequestedSeatsChange(Math.max(1, requestedSeats - 1))}
                  className={styles.closeBtn}
                >
                  −
                </button>
                <button
                  type="button"
                  aria-label="زيادة عدد المقاعد المطلوبة ضمن المتبقي الفعلي"
                  disabled={requestedSeats >= maxSelectableSeats}
                  onClick={() => onRequestedSeatsChange(Math.min(maxSelectableSeats, requestedSeats + 1))}
                  className={styles.closeBtn}
                >
                  +
                </button>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            <span>خارج نطاق المسافات القصيرة · إغلاق 75% الآلي ملغى</span>
          </div>
        </div>
        {onClose ? (
          <button type="button" onClick={onClose} className={styles.closeBtn}>
            إغلاق
          </button>
        ) : null}
      </div>

      <div className={styles.optionsGrid}>
        <div className={styles.optionRow}>
          <button
            type="button"
            onClick={() => onSelectMode('SHARED_OR_SYNC')}
            className={styles.sharedBtn}
          >
            <span className={styles.optionLabel}>مشتركة / مزامنة</span>
            <span className={styles.optionHint}>
              انضمام ركاب متوافقين على نفس الممر وفق تسعير الكابتن
            </span>
          </button>
          <button
            type="button"
            aria-label="شرح المشتركة والمزامنة"
            aria-expanded={activeTopic === 'SHARED_VS_PRIVATE'}
            onClick={() => handleToggleExplanation('SHARED_VS_PRIVATE')}
            className={activeTopic === 'SHARED_VS_PRIVATE' ? styles.helpBtnActive : styles.helpBtn}
          >
            ?
          </button>
        </div>

        <div className={styles.optionRow}>
          <button
            type="button"
            onClick={() => onSelectMode('PRIVATE_TRIP')}
            className={styles.privateBtn}
          >
            <span className={styles.optionLabel}>خاصة</span>
            <span className={styles.optionHint}>
              حجز المركبة للراكب وحده على المسار الخاص القائم
            </span>
          </button>
          <button
            type="button"
            aria-label="شرح قواعد الخصم"
            aria-expanded={activeTopic === 'DISCOUNT_RULES'}
            onClick={() => handleToggleExplanation('DISCOUNT_RULES')}
            className={activeTopic === 'DISCOUNT_RULES' ? styles.helpBtnActive : styles.helpBtn}
          >
            ?
          </button>
        </div>
      </div>

      {activeTopic === 'SHARED_VS_PRIVATE' ? (
        <div className={styles.explanationBox} role="region" aria-label="توضيح الفارق بين الخاصة والمشتركة">
          <p className={styles.explanationTitle}>الفارق بين الخاصة والمشتركة / المزامنة</p>
          <p>
            الرحلة الخاصة تُنفّذ على المسار القائم للراكب وحده دون مشاركة. أما المشتركة / المزامنة فتتيح
            انضمام ركاب متوافقين على نفس المسار والاتجاه، وتبقى أجرة الراكب الأول كاملة (100%) إذا لم ينضم
            طلب ثانٍ مختلف فعليًا.
          </p>
        </div>
      ) : null}

      {activeTopic === 'DISCOUNT_RULES' ? (
        <div className={styles.explanationBox} role="region" aria-label="توضيح قواعد الخصم الاختياري">
          <p className={styles.explanationTitle}>قواعد الخصم الاختياري وبورصة أسعار الكابتن</p>
          <p>
            لا تفرض شبكة بينكم أي أسعار أو خصومات أو عمولات (0%) ولا تتدخل في فض النزاعات ولا تلزم أو تعاقب أي مستخدم.{' '}
            {hasOptionalDiscount
              ? `حدد الكابتن خصم مشاركة اختياريًا بنسبة ${captainOptionalDiscountPercent}% في موطن تسعيره، يُفعّل فقط عند وجود راكبين أو أكثر من طلبين مختلفين في رحلة نشطة.`
              : 'لم يحدد الكابتن خصم مشاركة اختياريًا لهذه الرحلة، وتُحتسب الأجرة وفق موطن وجدول تسعير الكابتن المعلَن وقت التوافق الذاتي.'}
          </p>
        </div>
      ) : null}

      <p className={styles.neutralNote}>
        {CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.arabicSummary}
      </p>
    </section>
  );
};

export const TripModeSelector = TripModeSelectorModal;
export type TripModeSelectorProps = TripModeSelectorModalProps;

'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CORIDE_MANUAL_SHORT_TRIP_MAX_METERS,
  type ManualShortTripJoinDecision,
  type ManualShortTripJoinInput,
} from '../types';
import { isCorideSyncEnabled } from '../services/coride-gate';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';
import { evaluateManualShortTripJoin } from '../services/osrm-and-manual-join';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  metaRow: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  checklist: 'mt-4 divide-y divide-slate-800/80',
  checkRow: 'flex items-center justify-between gap-3 py-2.5 text-xs',
  checkLabel: 'text-slate-300',
  statusPass: 'shrink-0 font-semibold text-emerald-400 whitespace-nowrap',
  statusFail: 'shrink-0 font-semibold text-slate-500 whitespace-nowrap',
  footer: 'mt-4 flex flex-col gap-3 border-t border-slate-800/80 pt-4 sm:flex-row sm:items-center sm:justify-between',
  neutralNote: 'text-xs leading-5 text-slate-400',
  activateBtn: 'min-h-11 shrink-0 rounded-xl bg-teal-600 px-4 py-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  activateBtnDisabled: 'min-h-11 shrink-0 cursor-not-allowed rounded-xl border border-slate-800 bg-slate-900 px-4 py-2.5 text-xs font-semibold text-slate-500 whitespace-nowrap',
  feedbackBox: 'mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200',
  reasonsBox: 'mt-3 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3 text-xs text-slate-400',
} as const;

export interface ManualShortTripJoinButtonProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  /** Must be true — button appears strictly AFTER the short trip has started. */
  isShortTripStarted: boolean;
  joinInput: ManualShortTripJoinInput;
  onActivateManualJoin?: (
    input: ManualShortTripJoinInput,
    decision: ManualShortTripJoinDecision,
  ) => void | Promise<void>;
}

const FAILURE_REASON_LABELS: Record<string, string> = {
  MASTER_TRIP_NOT_ACTIVE: 'الرحلة الأصلية غير نشطة',
  MISSING_MASTER_ROUTE_REF: 'مرجعية خط الرحلة الأصلية مفقودة',
  MISSING_PASSENGER_REQUEST_ID: 'معرّف طلب الراكب غير مكتمل',
  INVALID_COORDINATES: 'إحداثيات الراكب أو خلية H3 غير صالحة',
  OUTSIDE_150M_CORRIDOR: `الراكب خارج ممر ${CORIDE_MANUAL_SHORT_TRIP_MAX_METERS} مترًا المسموح`,
  DIRECTION_NOT_ALIGNED: 'الاتجاه غير متوافق أو يتطلب رجوعًا للخلف',
  BOTH_CONSENT_AND_ACK_REQUIRED: 'مطلوب موافقة الراكب وإقرار الكابتن وطابع زمني صالح',
  MISSING_IDEMPOTENCY_KEY: 'مفتاح منع التكرار مفقود',
  INVALID_OR_MISSING_IDEMPOTENCY_KEY: 'مفتاح منع التكرار غير صالح أو مفقود',
  H3_CELL_MISMATCH: 'خلية H3 لا تطابق إحداثيات الراكب المرسلة',
  INSUFFICIENT_SEATS: 'لا توجد مقاعد متاحة في الرحلة الأصلية',
  PICKUP_BEYOND_MASTER_ROUTE_END: 'نقطة الالتقاط تتجاوز نهاية مسار الرحلة الأصلية',
  DROPOFF_EXCEEDS_MASTER_ROUTE: 'نقطة النزول تتجاوز ممر أو نهاية الرحلة الأصلية',
  OUTSIDE_CORRIDOR_H3: 'موقع الراكب خارج خلايا H3 لممر الرحلة الأصلية',
  INVALID_CAPTAIN_PROGRESS: 'نسبة تقدم الكابتن على المسار غير صالحة',
};

/**
 * Dual Fail-Closed Manual Short-Trip Join control (150m corridor).
 * Stays hidden until after the short trip starts and master trip is active.
 * Validates all 4 constitutional conditions + H3 coordinate match with 0% system-imposed discounts.
 */
export const ManualShortTripJoinButton: React.FC<ManualShortTripJoinButtonProps> = ({
  clientFlag,
  serverFlag,
  isShortTripStarted,
  joinInput,
  onActivateManualJoin,
}) => {
  const [activated, setActivated] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    setActivated(false);
    setSubmitting(false);
  }, [joinInput.idempotencyKey, joinInput.passengerRequestId, joinInput.tripId]);

  const finalDecision = useMemo(() => evaluateManualShortTripJoin(joinInput), [joinInput]);
  const { allowed, failedConditions } = finalDecision;
  const canPress = allowed && !activated && !submitting;

  const handleActivate = useCallback(() => {
    if (!canPress) return;
    setSubmitting(true);
    const gen = generationRef.current;
    try {
      void Promise.resolve(onActivateManualJoin?.(joinInput, finalDecision))
        .then(() => { if (mountedRef.current && generationRef.current === gen) setActivated(true); })
        .catch(() => { if (mountedRef.current && generationRef.current === gen) setActivated(false); })
        .finally(() => { if (mountedRef.current && generationRef.current === gen) setSubmitting(false); });
    } catch {
      setActivated(false);
      setSubmitting(false);
    }
  }, [canPress, joinInput, finalDecision, onActivateManualJoin]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  if (!isShortTripStarted || !joinInput.isMasterTripActive) {
    return null;
  }

  const condition1Ok =
    !failedConditions.includes('MASTER_TRIP_NOT_ACTIVE') &&
    !failedConditions.includes('MISSING_MASTER_ROUTE_REF') &&
    !failedConditions.includes('MISSING_PASSENGER_REQUEST_ID');
  const condition2Ok =
    !failedConditions.includes('INVALID_COORDINATES') &&
    !failedConditions.includes('H3_CELL_MISMATCH') &&
    !failedConditions.includes('OUTSIDE_150M_CORRIDOR');
  const condition3Ok = !failedConditions.includes('DIRECTION_NOT_ALIGNED');
  const condition4Ok =
    !failedConditions.includes('BOTH_CONSENT_AND_ACK_REQUIRED') &&
    !failedConditions.includes('INVALID_OR_MISSING_IDEMPOTENCY_KEY');

  return (
    <section
      dir="rtl"
      aria-label="التفعيل اليدوي لانضمام الرحلة القصيرة"
      className={styles.card}
    >
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>التفعيل اليدوي للانضمام ضمن {CORIDE_MANUAL_SHORT_TRIP_MAX_METERS} مترًا</h2>
          <div className={styles.metaRow}>
            <span>
              المسافة إلى الممر:{' '}
              {Number.isFinite(joinInput.distanceToMasterCorridorMeters) &&
              joinInput.distanceToMasterCorridorMeters >= 0
                ? `${Math.round(joinInput.distanceToMasterCorridorMeters)} م`
                : 'غير صالحة'}
            </span>
            <span aria-hidden="true">·</span>
            <span>الحد الأقصى: {CORIDE_MANUAL_SHORT_TRIP_MAX_METERS} م</span>
            <span aria-hidden="true">·</span>
            <span>خصومات النظام: 0% · بلا تزامن تلقائي</span>
          </div>
          <div className={styles.metaRow}>
            <span>موقع الإقرار (H3): {joinInput.passengerH3?.trim() ? joinInput.passengerH3.trim().slice(0, 9) : 'غير متوفر'}</span>
            <span aria-hidden="true">·</span>
            <span>الوقت: {Number.isFinite(Date.parse(joinInput.activatedAt)) ? joinInput.activatedAt : 'غير صالح'}</span>
          </div>
        </div>
      </div>

      <div className={styles.checklist}>
        <div className={styles.checkRow}>
          <span className={styles.checkLabel}>1. نشاط الرحلة الأصلية ومرجعية مسارها</span>
          <span className={condition1Ok ? styles.statusPass : styles.statusFail}>
            {condition1Ok ? 'مستوفى' : 'غير مستوفى'}
          </span>
        </div>
        <div className={styles.checkRow}>
          <span className={styles.checkLabel}>
            2. وقوع الراكب داخل ممر {CORIDE_MANUAL_SHORT_TRIP_MAX_METERS} مترًا ومطابقة H3
          </span>
          <span className={condition2Ok ? styles.statusPass : styles.statusFail}>
            {condition2Ok ? 'مستوفى' : 'غير مستوفى'}
          </span>
        </div>
        <div className={styles.checkRow}>
          <span className={styles.checkLabel}>3. توافق الاتجاه الأمامي دون رجوع للخلف</span>
          <span className={condition3Ok ? styles.statusPass : styles.statusFail}>
            {condition3Ok ? 'مستوفى' : 'غير مستوفى'}
          </span>
        </div>
        <div className={styles.checkRow}>
          <span className={styles.checkLabel}>4. موافقة الراكب وإقرار الكابتن ومفتاح منع التكرار</span>
          <span className={condition4Ok ? styles.statusPass : styles.statusFail}>
            {condition4Ok ? 'مستوفى' : 'غير مستوفى'}
          </span>
        </div>
      </div>

      {!allowed && failedConditions.length > 0 ? (
        <div role="status" className={styles.reasonsBox}>
          أسباب تعذر التفعيل:{' '}
          {failedConditions.map((code) => FAILURE_REASON_LABELS[code] ?? code).join(' · ')}
        </div>
      ) : null}

      {activated ? (
        <div role="status" className={styles.feedbackBox}>
          تم تسجيل طلب التفعيل اليدوي للانضمام بنجاح مع 0% خصومات مفروضة من النظام.
        </div>
      ) : null}

      <div className={styles.footer}>
        <p className={styles.neutralNote}>
          يظهر هذا التفعيل اليدوي بعد انطلاق الرحلة القصيرة فقط بتوافق ذاتي بين الطرفين ({CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.shortBadgeText}).
        </p>
        <button
          type="button"
          disabled={!canPress}
          onClick={handleActivate}
          className={canPress ? styles.activateBtn : styles.activateBtnDisabled}
        >
          {activated ? 'تم التفعيل اليدوي (≤ 150 م)' : 'تفعيل الانضمام اليدوي (≤ 150 م)'}
        </button>
      </div>
    </section>
  );
};

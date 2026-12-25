'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CORIDE_SCHEDULED_MAX_HOURS, CORIDE_SCHEDULED_MIN_HOURS } from '../types';
import type { ScheduledPoolLifecycleDecision, ScheduledPoolStage } from '../phase4-types';
import { isCorideSyncEnabled, isValidRequestedSeatCount } from '../services/coride-gate';
import {
  evaluateScheduledPoolTransition,
  resolveScheduledWindowStage,
  validateScheduledPoolEntryWindow,
} from '../services/phase4-state-and-schedule';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  metaRow: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  stagesGrid: 'mt-4 grid grid-cols-1 gap-3 md:grid-cols-3',
  stageBox: 'rounded-xl border border-slate-800 bg-slate-900/70 p-3.5',
  stageBoxActive: 'rounded-xl border border-teal-500/60 bg-teal-500/10 p-3.5',
  stageWindow: 'text-xs font-semibold text-teal-300 tabular-nums',
  stageTitle: 'mt-1 text-sm font-semibold text-slate-100',
  stageDesc: 'mt-1 text-xs leading-5 text-slate-400',
  invariantsRow: 'mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-800/80 pt-3 text-xs text-slate-300 tabular-nums',
  actionsRow: 'mt-4 flex flex-wrap items-center justify-end gap-2',
  confirmBtn: 'min-h-11 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  lockBtn: 'min-h-11 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 whitespace-nowrap',
  disabledBtn: 'min-h-11 cursor-not-allowed rounded-xl border border-slate-800 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-500 whitespace-nowrap',
  statusLine: 'mt-3 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3 text-xs text-slate-300',
} as const;

export interface ScheduledSyncWindowCardProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  minutesUntilDeparture: number;
  requestedSeats?: number;
  isAlreadyInPool?: boolean;
  riderConfirmed: boolean;
  captainLocked: boolean;
  viewerRole?: 'RIDER' | 'CAPTAIN' | 'BOTH';
  onConfirmRider?: (decision: ScheduledPoolLifecycleDecision) => void | Promise<void>;
  onLockCaptain?: (decision: ScheduledPoolLifecycleDecision) => void | Promise<void>;
}

const POOL_STATUS_LABELS: Record<string, string> = {
  POOLED: 'في حوض التجميع المسبق',
  RIDER_CONFIRM_WINDOW: 'نافذة تأكيد الراكب',
  CAPTAIN_LOCK_WINDOW: 'نافذة قفل الكابتن',
  CONFIRMED: 'مؤكد وجاهز للتسعير عند الانطلاق الفعلي',
  CANCELLED: 'ملغى',
  EXPIRED: 'منتهي الصلاحية أو خارج النافذة',
};

function formatLeadTimeArabic(minutesUntilDeparture: number): string {
  if (!Number.isFinite(minutesUntilDeparture) || minutesUntilDeparture < 0) {
    return 'خارج النافذة';
  }
  if (minutesUntilDeparture >= 120) {
    const hours = (minutesUntilDeparture / 60).toFixed(1);
    return `${hours} ساعة`;
  }
  return `${Math.round(minutesUntilDeparture)} دقيقة`;
}

function isStageHighlighted(
  current: ScheduledPoolStage | 'OUT_OF_WINDOW',
  cardStage: 'COLLECTION' | 'RIDER_CONFIRM' | 'CAPTAIN_LOCK',
): boolean {
  if (cardStage === 'COLLECTION') {
    return current === 'POOL_COLLECTION_6_TO_72H';
  }
  if (cardStage === 'RIDER_CONFIRM') {
    return current === 'RIDER_CONFIRMATION_90_TO_60M' || current === 'AWAITING_CAPTAIN_LOCK_WINDOW';
  }
  return current === 'CAPTAIN_LOCK_45_TO_30M' || current === 'READY_FOR_ACTUAL_DEPARTURE';
}

/**
 * Dual Fail-Closed Scheduled Sync Window Card (6–72h -> 90–60m -> 45–30m).
 * Renders the 3 constitutional stages with zero early captain freeze, actual-departure pricing,
 * and unified 72-hour purge governance.
 */
export const ScheduledSyncWindowCard: React.FC<ScheduledSyncWindowCardProps> = ({
  clientFlag,
  serverFlag,
  minutesUntilDeparture,
  requestedSeats = 1,
  isAlreadyInPool = true,
  riderConfirmed,
  captainLocked,
  viewerRole = 'BOTH',
  onConfirmRider,
  onLockCaptain,
}) => {
  const inFlightActionRef = useRef<'confirm' | 'lock' | null>(null);
  const [inFlightAction, setInFlightAction] = useState<'confirm' | 'lock' | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const showRiderAction = viewerRole === 'RIDER' || viewerRole === 'BOTH';
  const showCaptainAction = viewerRole === 'CAPTAIN' || viewerRole === 'BOTH';

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    inFlightActionRef.current = null;
    setInFlightAction(null);
  }, [minutesUntilDeparture, isAlreadyInPool, riderConfirmed, captainLocked, viewerRole]);

  const { withinNewEntryWindow, stage, decision, canConfirmRider, canLockCaptain } = useMemo(() => {
    const within = validateScheduledPoolEntryWindow(minutesUntilDeparture);
    const resolvedStage = resolveScheduledWindowStage(minutesUntilDeparture);
    const evaluated = evaluateScheduledPoolTransition({ minutesUntilDeparture, riderConfirmed, captainLocked });
    const blockedOutsideNewEntry = !isAlreadyInPool && !within;
    return {
      withinNewEntryWindow: within,
      stage: resolvedStage,
      decision: evaluated,
      canConfirmRider: showRiderAction && !blockedOutsideNewEntry && resolvedStage === 'RIDER_CONFIRMATION_90_TO_60M' && !riderConfirmed && inFlightAction !== 'confirm',
      canLockCaptain: showCaptainAction && !blockedOutsideNewEntry && resolvedStage === 'CAPTAIN_LOCK_45_TO_30M' && riderConfirmed && !captainLocked && inFlightAction !== 'lock',
    };
  }, [minutesUntilDeparture, isAlreadyInPool, riderConfirmed, captainLocked, showRiderAction, showCaptainAction, inFlightAction]);

  const handleConfirmRider = useCallback(() => {
    if (!canConfirmRider || inFlightActionRef.current === 'confirm') return;
    inFlightActionRef.current = 'confirm';
    setInFlightAction('confirm');
    const gen = generationRef.current;
    try {
      const nextDecision = evaluateScheduledPoolTransition({ minutesUntilDeparture, riderConfirmed: true, captainLocked });
      const maybePromise = onConfirmRider?.(nextDecision);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        void (maybePromise as Promise<void>)
          .catch(() => undefined)
          .finally(() => {
            if (mountedRef.current && generationRef.current === gen && inFlightActionRef.current === 'confirm') {
              inFlightActionRef.current = null;
              setInFlightAction(null);
            }
          });
      } else {
        inFlightActionRef.current = null;
        setInFlightAction(null);
      }
    } catch (err) {
      setInFlightAction(null);
      inFlightActionRef.current = null;
      throw err;
    }
  }, [canConfirmRider, minutesUntilDeparture, captainLocked, onConfirmRider]);

  const handleLockCaptain = useCallback(() => {
    if (!canLockCaptain || inFlightActionRef.current === 'lock') return;
    inFlightActionRef.current = 'lock';
    setInFlightAction('lock');
    const gen = generationRef.current;
    try {
      const nextDecision = evaluateScheduledPoolTransition({ minutesUntilDeparture, riderConfirmed, captainLocked: true });
      const maybePromise = onLockCaptain?.(nextDecision);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        void (maybePromise as Promise<void>)
          .catch(() => undefined)
          .finally(() => {
            if (mountedRef.current && generationRef.current === gen && inFlightActionRef.current === 'lock') {
              inFlightActionRef.current = null;
              setInFlightAction(null);
            }
          });
      } else {
        inFlightActionRef.current = null;
        setInFlightAction(null);
      }
    } catch (err) {
      setInFlightAction(null);
      inFlightActionRef.current = null;
      throw err;
    }
  }, [canLockCaptain, minutesUntilDeparture, riderConfirmed, onLockCaptain]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag }) || !isValidRequestedSeatCount(requestedSeats)) {
    return null;
  }

  const statusText = !isAlreadyInPool && !withinNewEntryWindow
    ? `خارج نافذة إدخال الحجز المسبق (${CORIDE_SCHEDULED_MIN_HOURS}–${CORIDE_SCHEDULED_MAX_HOURS} ساعة)`
    : stage === 'AWAITING_CAPTAIN_LOCK_WINDOW' && decision.nextPoolStatus === 'RIDER_CONFIRM_WINDOW'
      ? 'مؤكد من الراكب · بانتظار نافذة قفل الكابتن (45–30 دقيقة)'
      : (POOL_STATUS_LABELS[decision.nextPoolStatus] ?? decision.nextPoolStatus);

  return (
    <section
      dir="rtl"
      aria-label="نافذة الحجز المسبق للمزامنة"
      className={styles.card}
    >
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>الحجز المسبق للمزامنة ({CORIDE_SCHEDULED_MIN_HOURS}–{CORIDE_SCHEDULED_MAX_HOURS} ساعة)</h2>
          <div className={styles.metaRow}>
            <span>الزمن المتبقي للانطلاق: {formatLeadTimeArabic(minutesUntilDeparture)}</span>
            <span aria-hidden="true">·</span>
            <span>المقاعد المطلوبة: {requestedSeats}</span>
            <span aria-hidden="true">·</span>
            <span>
              دخول طلب جديد ({CORIDE_SCHEDULED_MIN_HOURS}–{CORIDE_SCHEDULED_MAX_HOURS} ساعة):{' '}
              {withinNewEntryWindow ? 'مسموح' : 'خارج نافذة الإدخال الجديد'}
            </span>
          </div>
        </div>
      </div>

      <div className={styles.stagesGrid}>
        <div
          className={
            isStageHighlighted(stage, 'COLLECTION') ? styles.stageBoxActive : styles.stageBox
          }
        >
          <p className={styles.stageWindow}>
            {CORIDE_SCHEDULED_MIN_HOURS}–{CORIDE_SCHEDULED_MAX_HOURS} ساعة قبل الانطلاق
          </p>
          <h3 className={styles.stageTitle}>1. التجميع المسبق</h3>
          <p className={styles.stageDesc}>
            جمع الطلبات المتوافقة دون تجميد مبكر للكابتن؛ وجود الطلب في الحوض لا يُعد حجزًا مؤكدًا بعد.
          </p>
        </div>

        <div
          className={
            isStageHighlighted(stage, 'RIDER_CONFIRM') ? styles.stageBoxActive : styles.stageBox
          }
        >
          <p className={styles.stageWindow}>90–60 دقيقة قبل الانطلاق</p>
          <h3 className={styles.stageTitle}>2. تأكيد الراكب</h3>
          <p className={styles.stageDesc}>
            يؤكد الراكب رغبته بالموعد ذاتيًا قبل دقيقة 60 دون إلزام أو عقوبة من الشبكة، ويبقى الكابتن حرًا دون حجز مبكر.
          </p>
        </div>

        <div
          className={
            isStageHighlighted(stage, 'CAPTAIN_LOCK') ? styles.stageBoxActive : styles.stageBox
          }
        >
          <p className={styles.stageWindow}>45–30 دقيقة قبل الانطلاق</p>
          <h3 className={styles.stageTitle}>3. قفل الكابتن والتثبيت</h3>
          <p className={styles.stageDesc}>
            توافق ذاتي طوعي بين الكابتن والراكب دون إلزام أو عمولة أو تدخل في النزاعات، وتُحتسب الأجرة وفق تسعير الكابتن عند الانطلاق الفعلي.
          </p>
        </div>
      </div>

      <div className={styles.invariantsRow}>
        <span>التجميد المبكر للكابتن: {decision.freezeCaptainEarly ? 'نعم' : 'ممنوع (لا)'}</span>
        <span aria-hidden="true">·</span>
        <span>خاضع لتصفية 72 ساعة الموحّدة: {decision.subjectTo72hPurge ? 'مفعّل' : 'غير مفعّل'}</span>
        <span aria-hidden="true">·</span>
        <span>
          التسعير عند الانطلاق الفعلي: {decision.pricingComputedAtActualDeparture ? 'مُفعّل عند الانطلاق' : 'مؤجل حتى الانطلاق الفعلي'}
        </span>
      </div>

      <div role="status" className={styles.statusLine}>
        الحالة التشغيلية: {statusText} ·
        تأكيد الراكب: {riderConfirmed ? 'مكتمل' : 'بانتظار التأكيد'} ·
        قفل الكابتن: {captainLocked ? 'مكتمل' : 'غير مقفل بعد'} · {CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.shortBadgeText}
        {stage === 'RIDER_CONFIRMATION_90_TO_60M' && !riderConfirmed
          ? ' · تذكير داخلي (90–60 دقيقة): بوابة تأكيد الراكب مفتوحة الآن داخل النظام (0 تكلفة إشعارات خارجية).'
          : stage === 'CAPTAIN_LOCK_45_TO_30M' && riderConfirmed && !captainLocked
            ? ' · تذكير داخلي (45–30 دقيقة): بوابة قفل الكابتن وتثبيت الحجز مفتوحة الآن داخل النظام (0 تكلفة إشعارات خارجية).'
            : ''}
      </div>

      <div className={styles.actionsRow}>
        {showRiderAction && (
          <button
            type="button"
            disabled={!canConfirmRider}
            onClick={handleConfirmRider}
            className={canConfirmRider ? styles.confirmBtn : styles.disabledBtn}
          >
            تأكيد الراكب (90–60 دقيقة)
          </button>
        )}
        {showCaptainAction && (
          <button
            type="button"
            disabled={!canLockCaptain}
            onClick={handleLockCaptain}
            className={canLockCaptain ? styles.lockBtn : styles.disabledBtn}
          >
            قفل الكابتن وتثبيت الحجز (45–30 دقيقة)
          </button>
        )}
      </div>
    </section>
  );
};

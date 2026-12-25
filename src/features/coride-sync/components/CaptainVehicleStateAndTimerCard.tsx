'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CaptainVehicleState } from '../types';
import type {
  PrivateTripRecoveryConfirmation,
  PrivateTripRecoveryDecision,
  TripEndTimerDecision,
  VehicleTransitionDecision,
} from '../phase4-types';
import { isCorideSyncEnabled } from '../services/coride-gate';
import {
  CORIDE_TRIP_END_PROMPT_MINUTES,
  evaluateOfflinePrivateTripRecovery,
  evaluateTripEndTimerPopup,
} from '../services/coride-operational-controls';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';
import {
  evaluateVehicleStateTransition,
  preserveStateOnDisconnectOrTimeout,
} from '../services/phase4-state-and-schedule';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  metaRow: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  stateBadge: 'rounded-xl border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-300 whitespace-nowrap',
  privateBadge: 'rounded-xl border border-blue-500/40 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-blue-300 whitespace-nowrap',
  sectionBox: 'mt-4 rounded-xl border border-slate-800 bg-slate-900/80 p-4',
  sectionTitle: 'text-sm font-semibold text-slate-100',
  sectionDesc: 'mt-1 text-xs leading-5 text-slate-400',
  actionsRow: 'mt-3 flex flex-wrap items-center gap-2',
  primaryBtn: 'min-h-11 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  secondaryBtn: 'min-h-11 rounded-xl border border-blue-500/40 bg-blue-500/15 px-4 py-2 text-xs font-semibold text-blue-200 transition-colors hover:bg-blue-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 whitespace-nowrap',
  neutralBtn: 'min-h-11 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  disabledBtn: 'min-h-11 cursor-not-allowed rounded-xl border border-slate-800 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-500 whitespace-nowrap',
  checkboxRow: 'mt-3 flex items-center gap-2 text-xs text-slate-200',
  popupBox: 'mt-4 rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-4',
  popupTitle: 'text-sm font-semibold text-emerald-300',
  footerNote: 'mt-4 border-t border-slate-800/80 pt-3 text-xs text-slate-400',
} as const;

const STATE_LABELS_AR: Record<CaptainVehicleState, string> = {
  AVAILABLE: 'متاح للمزامنة',
  RESERVED: 'محجوز (ركاب بانتظار الصعود)',
  ON_TRIP: 'في رحلة نشطة',
  COMPLETED: 'رحلة مكتملة — بانتظار تأكيد الجاهزية',
  OFFLINE_PRIVATE_TRIP: 'رحلة خاصة خارج المنصة (معزول)',
};

export interface CaptainVehicleStateAndTimerCardProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  captainId?: string;
  currentState: CaptainVehicleState;
  activeReservationsCount?: number;
  remainingBoardedPassengers?: number;
  activeTripId?: string | null;
  activePassengerRequestId?: string | null;
  plannedEndAt?: string | null;
  otherActivePassengersCount?: number;
  nowMs?: number;
  onTransitionState?: (decision: VehicleTransitionDecision) => void;
  onRecoverPrivateTrip?: (decision: PrivateTripRecoveryDecision) => void;
  onTripEndChime?: (decision: TripEndTimerDecision) => void;
  onEndPassengerTripFromPopup?: (passengerRequestId: string) => void;
  onKeepTripActiveFromPopup?: (passengerRequestId: string) => void;
}

/**
 * Unified Dual Fail-Closed Captain Vehicle State, OFFLINE_PRIVATE_TRIP Reconnect Recovery,
 * and Foreground 10-Minute End-of-Trip Chime/Popup Controller (Article 100 Consolidated Card).
 */
export const CaptainVehicleStateAndTimerCard: React.FC<CaptainVehicleStateAndTimerCardProps> = ({
  clientFlag,
  serverFlag,
  captainId = 'captain-local',
  currentState,
  activeReservationsCount = 0,
  remainingBoardedPassengers = 0,
  activeTripId = null,
  activePassengerRequestId = null,
  plannedEndAt = null,
  otherActivePassengersCount = 0,
  nowMs,
  onTransitionState,
  onRecoverPrivateTrip,
  onTripEndChime,
  onEndPassengerTripFromPopup,
  onKeepTripActiveFromPopup,
}) => {
  const [readinessConfirmed, setReadinessConfirmed] = useState(false);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => nowMs ?? Date.now());
  const [popupDismissedKey, setPopupDismissedKey] = useState<string | null>(null);
  const chimedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      setLiveNowMs(nowMs);
      return;
    }
    if (!plannedEndAt || !activeTripId || !activePassengerRequestId) return;
    const id = setInterval(() => setLiveNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [nowMs, plannedEndAt, activeTripId, activePassengerRequestId]);

  const effectiveNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : liveNowMs;

  const disconnectGuard = useMemo(
    () => preserveStateOnDisconnectOrTimeout(currentState),
    [currentState],
  );

  const timerDecision = useMemo<TripEndTimerDecision | null>(() => {
    if (!activeTripId || !activePassengerRequestId || !plannedEndAt) return null;
    const refMs = Date.parse(plannedEndAt);
    if (!Number.isFinite(refMs)) return null;
    return evaluateTripEndTimerPopup({
      tripId: activeTripId,
      requestId: activePassengerRequestId,
      deviceReferenceTimeMs: refMs,
      currentTimeMs: effectiveNowMs,
      hasRecordedEnd: currentState !== 'ON_TRIP',
    });
  }, [activeTripId, activePassengerRequestId, plannedEndAt, effectiveNowMs, currentState]);

  const timerKey = activeTripId && activePassengerRequestId ? `${activeTripId}:${activePassengerRequestId}:${plannedEndAt}` : null;

  useEffect(() => {
    if (!timerDecision?.chimeEnabled || !timerDecision.showEndTripPopup || !timerKey) return;
    if (chimedKeyRef.current === timerKey) return;
    chimedKeyRef.current = timerKey;
    onTripEndChime?.(timerDecision);
  }, [timerDecision, timerKey, onTripEndChime]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  const allTransitionOptions: Array<{ target: CaptainVehicleState; label: string; tone: 'primary' | 'secondary' }> = [
    { target: 'ON_TRIP', label: 'بدء الرحلة النشطة', tone: 'primary' },
    { target: 'COMPLETED', label: 'إتمام الرحلة الحالية', tone: 'secondary' },
    { target: 'AVAILABLE', label: 'العودة متاحاً للمزامنة', tone: 'primary' },
    { target: 'OFFLINE_PRIVATE_TRIP', label: 'تفعيل رحلة خاصة خارج المنصة', tone: 'secondary' },
  ];
  const transitionOptions = allTransitionOptions.filter((opt) => opt.target !== currentState);

  const handleTransition = (targetState: CaptainVehicleState) => {
    const decision = evaluateVehicleStateTransition({
      currentState,
      targetState,
      activeReservationsCount,
      remainingBoardedPassengers,
      captainConfirmedReadiness: readinessConfirmed,
      captainExplicitlyEndedPrivateTrip: currentState === 'OFFLINE_PRIVATE_TRIP' && targetState === 'AVAILABLE',
    });
    if (decision.allowed) onTransitionState?.(decision);
  };

  const handlePrivateRecovery = (confirmation: PrivateTripRecoveryConfirmation) => {
    const decision = evaluateOfflinePrivateTripRecovery({
      captainId,
      currentState,
      trigger: 'RECONNECT',
      confirmation,
      activeReservationsCount,
      remainingBoardedPassengers,
      captainConfirmedReadiness: readinessConfirmed,
      recordedAt: new Date(effectiveNowMs).toISOString(),
    });
    onRecoverPrivateTrip?.(decision);
  };

  const showPopup = Boolean(timerDecision?.showEndTripPopup && timerKey && popupDismissedKey !== timerKey);

  return (
    <section dir="rtl" aria-label="حالات المركبة والرحلة الخاصة ومؤقت نهاية المدة" className={styles.card}>
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>حالة المركبة والتحكم التشغيلي</h2>
          <div className={styles.metaRow}>
            <span>حجوزات نشطة: {activeReservationsCount}</span>
            <span aria-hidden="true">·</span>
            <span>ركاب على متن المركبة: {remainingBoardedPassengers}</span>
            <span aria-hidden="true">·</span>
            <span>حماية الانقطاع: {disconnectGuard.autoReturnedToRadar ? 'معطلة' : 'لا عودة أو إلغاء تلقائي'}</span>
          </div>
        </div>
        <span className={currentState === 'OFFLINE_PRIVATE_TRIP' ? styles.privateBadge : styles.stateBadge}>
          {STATE_LABELS_AR[currentState]}
        </span>
      </div>

      {currentState === 'OFFLINE_PRIVATE_TRIP' ? (
        <div className={styles.sectionBox} role="region" aria-label="بوابة استعادة الرحلة الخاصة خارج المنصة">
          <h3 className={styles.sectionTitle}>تأكيد حالة الرحلة الخاصة بعد العودة للاتصال</h3>
          <p className={styles.sectionDesc}>
            لا يُعد انقطاع الاتصال أو انتهاء المهلة إنهاءً تلقائياً للرحلة الخاصة. يرجى تأكيد الحالة صراحة قبل العودة إلى رادار المزامنة.
          </p>
          <label className={styles.checkboxRow}>
            <input
              type="checkbox"
              checked={readinessConfirmed}
              onChange={(e) => setReadinessConfirmed(e.target.checked)}
            />
            <span>أؤكد جاهزيتي الفعلية لاستقبال طلبات المزامنة</span>
          </label>
          <div className={styles.actionsRow}>
            <button
              type="button"
              disabled={!readinessConfirmed || activeReservationsCount > 0}
              onClick={() => handlePrivateRecovery('COMPLETED_OR_ENDED')}
              className={readinessConfirmed && activeReservationsCount === 0 ? styles.primaryBtn : styles.disabledBtn}
            >
              الرحلة الخاصة انتهت — العودة متاحاً
            </button>
            <button
              type="button"
              onClick={() => handlePrivateRecovery('STILL_ONGOING')}
              className={styles.secondaryBtn}
            >
              ما زالت جارية — الإبقاء معزولاً
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.sectionBox}>
          <h3 className={styles.sectionTitle}>الانتقالات التشغيلية المسموحة</h3>
          {currentState === 'COMPLETED' ? (
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={readinessConfirmed}
                onChange={(e) => setReadinessConfirmed(e.target.checked)}
              />
              <span>أؤكد جاهزيتي للعودة متاحاً بعد إتمام الرحلة</span>
            </label>
          ) : null}
          <div className={styles.actionsRow}>
            {transitionOptions.map((opt) => {
              const check = evaluateVehicleStateTransition({
                currentState,
                targetState: opt.target,
                activeReservationsCount,
                remainingBoardedPassengers,
                captainConfirmedReadiness: readinessConfirmed,
              });
              return (
                <button
                  key={opt.target}
                  type="button"
                  disabled={!check.allowed}
                  onClick={() => handleTransition(opt.target)}
                  className={!check.allowed ? styles.disabledBtn : opt.tone === 'primary' ? styles.primaryBtn : styles.secondaryBtn}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showPopup && timerDecision && activePassengerRequestId ? (
        <div role="alertdialog" aria-label="جرس وتنبيه نهاية مدة رحلة الراكب" className={styles.popupBox}>
          <h3 className={styles.popupTitle}>
            جرس التنبيه: انقضت {CORIDE_TRIP_END_PROMPT_MINUTES} دقائق على الموعد المخطط لنهاية الرحلة
          </h3>
          <p className={styles.sectionDesc}>
            التنبيه داخل التطبيق فقط (بدون إنهاء قسري صامت، ولا يُنهي رحلات الركاب الآخرين النشطين: {otherActivePassengersCount}).
          </p>
          <div className={styles.actionsRow}>
            <button
              type="button"
              onClick={() => {
                setPopupDismissedKey(timerKey);
                onEndPassengerTripFromPopup?.(activePassengerRequestId);
              }}
              className={styles.primaryBtn}
            >
              إنهاء رحلة هذا الراكب فقط
            </button>
            <button
              type="button"
              onClick={() => {
                setPopupDismissedKey(timerKey);
                onKeepTripActiveFromPopup?.(activePassengerRequestId);
              }}
              className={styles.neutralBtn}
            >
              الاستمرار دون إنهاء
            </button>
          </div>
        </div>
      ) : null}

      <p className={styles.footerNote}>{CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.arabicSummary}</p>
    </section>
  );
};

'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isValidOptionalDiscountPercent, safeFiniteNumber } from '../browser-safe-utils';
import type {
  ActiveRidePassengerLeg, BoardingPopupRecipientFare, DropoffContinuityDecision,
  FrozenAgreementSnapshot, TripEndTimerDecision, TripStartPopupTarget,
} from '../phase4-types';
import { isCorideSyncEnabled } from '../services/coride-gate';
import {
  applyOptionalShareDiscount, calculateBaseTripFare,
  evaluatePassengerBoardingStart, evaluatePassengerDropoffContinuity,
} from '../services/phase4-pricing-and-boarding';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';
import { resolveCurrencyFormatConfig } from '../services/coride-statement-engine';
import { resolveFirstPassengerRequestId } from '../services/coride-boarding-helpers';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  metaRow: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  list: 'mt-4 divide-y divide-slate-800/80',
  row: 'flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between',
  rowMain: 'min-w-0 flex-1',
  riderLabel: 'text-sm font-semibold text-slate-100',
  riderMeta: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  actions: 'flex shrink-0 items-center gap-2',
  startBtn: 'min-h-11 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  dropoffBtn: 'min-h-11 rounded-xl border border-blue-500/40 bg-blue-600/15 px-4 py-2 text-xs font-semibold text-blue-200 transition-colors hover:bg-blue-600/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 whitespace-nowrap',
  doneText: 'text-xs font-medium text-emerald-400 whitespace-nowrap',
  popupOverlay: 'mt-4 rounded-xl border border-teal-500/50 bg-slate-900 p-4',
  popupHeader: 'flex items-center justify-between gap-3',
  popupTitle: 'text-sm font-semibold text-teal-300',
  popupBody: 'mt-2 space-y-1.5 text-xs leading-6 text-slate-200 tabular-nums',
  popupCloseBtn: 'min-h-11 rounded-lg border border-slate-700 bg-slate-800 px-3 text-xs font-medium text-slate-200 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  chimeNotice: 'mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200',
  dropoffSummary: 'mt-3 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3 text-xs text-slate-300 tabular-nums',
  actionError: 'mt-3 rounded-xl border border-blue-500/40 bg-slate-900 px-4 py-3 text-xs text-blue-200',
} as const;

export interface BoardingPassengerItem extends ActiveRidePassengerLeg {
  displayLabel: string;
}

export interface BoardingSequenceControllerProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  frozenAgreement: FrozenAgreementSnapshot;
  passengers: readonly BoardingPassengerItem[];
  captainConfirmedReadiness?: boolean;
  enforceFirstPassengerStaysUntilLastDropoff?: boolean;
  onStartPassengerTrip?: (requestId: string, decision: TripStartPopupTarget) => void | Promise<void>;
  onDropoffPassenger?: (requestId: string, decision: DropoffContinuityDecision) => void | Promise<void>;
  onCaptainChime?: (step: number) => void;
  onTripEndChime?: (requestId: string) => void;
  tripEndPrompt?: TripEndTimerDecision | null;
  onConfirmEndTripFromPrompt?: (requestId: string) => void;
  onDismissEndTripPrompt?: (requestId: string) => void;
}

function formatPopupTargetsArabic(targets: readonly string[]): string {
  return targets.map((t) => `الراكب ${t.replace('PASSENGER_', '')}`).join(' و');
}

/** Constitutional "Start Trip" Boarding Sequence Controller (1..N passengers, verbal off-system agreement). */
export const BoardingSequenceController: React.FC<BoardingSequenceControllerProps> = ({
  clientFlag, serverFlag, frozenAgreement, passengers, captainConfirmedReadiness = false,
  enforceFirstPassengerStaysUntilLastDropoff = false,
  onStartPassengerTrip, onDropoffPassenger, onCaptainChime, onTripEndChime,
  tripEndPrompt = null, onConfirmEndTripFromPrompt, onDismissEndTripPrompt,
}) => {
  const [activePopup, setActivePopup] = useState<{ decision: TripStartPopupTarget; recipients: (BoardingPopupRecipientFare & { displayLabel: string })[] } | null>(null);
  const [lastChimeStep, setLastChimeStep] = useState<number | null>(null);
  const [lastDropoff, setLastDropoff] = useState<DropoffContinuityDecision | null>(null);
  const [dropoffHistory, setDropoffHistory] = useState<readonly DropoffContinuityDecision[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const inFlightActionRef = useRef<string | null>(null);
  const lastTripEndChimeRequestRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    setActivePopup(null); setLastChimeStep(null); setLastDropoff(null); setDropoffHistory([]); setActionError(null);
    inFlightActionRef.current = null; lastTripEndChimeRequestRef.current = null;
  }, [frozenAgreement.agreementId, frozenAgreement.tripId]);

  useEffect(() => { inFlightActionRef.current = null; }, [passengers]);

  useEffect(() => {
    if (tripEndPrompt?.showEndTripPopup && tripEndPrompt.chimeEnabled) {
      if (lastTripEndChimeRequestRef.current !== tripEndPrompt.requestId) {
        lastTripEndChimeRequestRef.current = tripEndPrompt.requestId;
        onTripEndChime?.(tripEndPrompt.requestId);
      }
    } else if (!tripEndPrompt?.showEndTripPopup) {
      lastTripEndChimeRequestRef.current = null;
    }
  }, [tripEndPrompt?.showEndTripPopup, tripEndPrompt?.chimeEnabled, tripEndPrompt?.requestId, onTripEndChime]);

  const { activeBoardedCount, distinctActiveRequests } = useMemo(() => {
    const active = passengers.filter((p) => p.boarded && !p.droppedOff);
    return { activeBoardedCount: active.length, distinctActiveRequests: new Set(active.map((p) => p.requestId)).size };
  }, [passengers]);

  const safeOptionalDiscount = useMemo(
    () => (isValidOptionalDiscountPercent(frozenAgreement.rule.optionalShareDiscountPercent) ? frozenAgreement.rule.optionalShareDiscountPercent : 0),
    [frozenAgreement.rule.optionalShareDiscountPercent],
  );
  const currency = useMemo(
    () => resolveCurrencyFormatConfig(frozenAgreement.rule.currencyCode, frozenAgreement.rule.minorUnitsPerMajor),
    [frozenAgreement.rule.currencyCode, frozenAgreement.rule.minorUnitsPerMajor],
  );
  const cumulativeDropoffFare = useMemo(
    () => dropoffHistory.reduce((sum, item) => sum + safeFiniteNumber(item.droppedPassengerFare, 0), 0),
    [dropoffHistory],
  );

  const sanitizeLeg = useCallback((leg: BoardingPassengerItem): BoardingPassengerItem => ({
    ...leg,
    distanceMeters: Math.max(0, safeFiniteNumber(leg.distanceMeters, 0)),
    durationSeconds: Math.max(0, safeFiniteNumber(leg.durationSeconds, 0)),
  }), []);

  const firstPassengerId = useMemo(() => resolveFirstPassengerRequestId(passengers), [passengers]);
  const hasPendingUnboarded = useMemo(() => passengers.some((p) => !p.boarded && !p.droppedOff), [passengers]);

  const computeSafeLegBaseFare = useCallback((leg: BoardingPassengerItem): number =>
    calculateBaseTripFare({
      distanceMeters: Math.max(0, safeFiniteNumber(leg.distanceMeters, 0)),
      durationSeconds: Math.max(0, safeFiniteNumber(leg.durationSeconds, 0)),
      rule: frozenAgreement.rule, minorUnitsPerMajor: currency.minorUnitsPerMajor,
    }), [frozenAgreement.rule, currency.minorUnitsPerMajor]);

  const handleStartTrip = useCallback((leg: BoardingPassengerItem) => {
    const actionKey = `start:${leg.requestId}`;
    if (leg.boarded || leg.droppedOff || inFlightActionRef.current === actionKey) return;
    inFlightActionRef.current = actionKey;
    const gen = generationRef.current;
    try {
      const sanitizedPassengers = passengers.map(sanitizeLeg);
      const labelByRequest = new Map(sanitizedPassengers.map((p) => [p.requestId, p.displayLabel]));
      const evaluation = evaluatePassengerBoardingStart({
        legs: sanitizedPassengers, startingRequestId: leg.requestId, frozenAgreement, minorUnitsPerMajor: currency.minorUnitsPerMajor,
      });
      setActionError(null);
      setLastChimeStep(evaluation.actualStep);
      onCaptainChime?.(evaluation.actualStep);
      if (evaluation.popupRecipients.length > 0) {
        setActivePopup({
          decision: evaluation.decision,
          recipients: evaluation.popupRecipients.map((r) => ({ ...r, displayLabel: labelByRequest.get(r.requestId) ?? r.requestId })),
        });
      } else {
        setActivePopup(null);
      }
      void Promise.resolve(onStartPassengerTrip?.(leg.requestId, evaluation.decision))
        .catch(() => { if (mountedRef.current && generationRef.current === gen) setActionError('تعذّر تنفيذ بداية الرحلة لهذا الراكب؛ يُرجى التحقق من حالة التحميل.'); })
        .finally(() => { if (inFlightActionRef.current === actionKey) inFlightActionRef.current = null; });
    } catch {
      inFlightActionRef.current = null;
      setActionError('تعذّر تنفيذ بداية الرحلة لهذا الراكب؛ يُرجى التحقق من حالة التحميل.');
    }
  }, [passengers, sanitizeLeg, frozenAgreement, currency.minorUnitsPerMajor, onCaptainChime, onStartPassengerTrip]);

  const handleDropoff = useCallback((leg: BoardingPassengerItem) => {
    const actionKey = `dropoff:${leg.requestId}`;
    if (!leg.boarded || leg.droppedOff || inFlightActionRef.current === actionKey) return;
    inFlightActionRef.current = actionKey;
    const gen = generationRef.current;
    try {
      const decision = evaluatePassengerDropoffContinuity({
        legs: passengers.map(sanitizeLeg), droppingRequestId: leg.requestId, frozenAgreement,
        captainConfirmedReadiness, minorUnitsPerMajor: currency.minorUnitsPerMajor, enforceFirstPassengerStaysUntilLastDropoff,
      });
      setActionError(null);
      setActivePopup(null);
      setLastDropoff(decision);
      setDropoffHistory((prev) => [...prev, decision]);
      void Promise.resolve(onDropoffPassenger?.(leg.requestId, decision))
        .catch(() => { if (mountedRef.current && generationRef.current === gen) setActionError('تعذّر إنهاء مقطع هذا الراكب؛ يُرجى التحقق من حالة الصعود.'); })
        .finally(() => { if (inFlightActionRef.current === actionKey) inFlightActionRef.current = null; });
    } catch (err) {
      inFlightActionRef.current = null;
      const msg = err instanceof Error && err.message === 'FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF'
        ? 'يبقى الراكب الأول على متن الرحلة حتى إنزال آخر راكب.'
        : 'تعذّر إنهاء مقطع هذا الراكب؛ يُرجى التحقق من حالة الصعود.';
      setActionError(msg);
    }
  }, [passengers, sanitizeLeg, frozenAgreement, captainConfirmedReadiness, currency.minorUnitsPerMajor, enforceFirstPassengerStaysUntilLastDropoff, onDropoffPassenger]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  return (
    <section dir="rtl" aria-label="تتابع بداية الرحلة للركاب" className={styles.card}>
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>تتابع «بداية الرحلة» واستمرارية المقاطع</h2>
          <div className={styles.metaRow}>
            <span>الركاب الصاعدون حاليًا: {activeBoardedCount}</span>
            <span aria-hidden="true">·</span>
            <span>طلبات نشطة مختلفة: {distinctActiveRequests}</span>
            <span aria-hidden="true">·</span>
            <span>
              الخصم الاختياري:{' '}
              {safeOptionalDiscount > 0 ? `${safeOptionalDiscount}%` : '0%'}
            </span>
            <span aria-hidden="true">·</span>
            <span>نسخة الاتفاق: {frozenAgreement.rule.agreementVersion}</span>
            <span aria-hidden="true">·</span>
            <span>تاريخ التجميد: {frozenAgreement.frozenAt}</span>
            <span aria-hidden="true">·</span>
            <span>الاتفاق شفوي بين الراكب والكابتن</span>
          </div>
        </div>
      </div>

      <div className={styles.list}>
        {passengers.map((leg, idx) => {
          const safeDistMeters = Math.max(0, safeFiniteNumber(leg.distanceMeters, 0));
          const baseFare = computeSafeLegBaseFare(leg);
          const effectiveFare = applyOptionalShareDiscount({
            baseFare, optionalDiscountPercent: safeOptionalDiscount > 0 ? safeOptionalDiscount : null,
            activeDistinctRequestsCount: leg.boarded && !leg.droppedOff ? distinctActiveRequests : 1,
            minorUnitsPerMajor: currency.minorUnitsPerMajor,
          });
          const isFirstLocked = enforceFirstPassengerStaysUntilLastDropoff && leg.requestId === firstPassengerId && (activeBoardedCount > 1 || hasPendingUnboarded);

          return (
            <div key={`${leg.requestId}-${idx}`} className={styles.row}>
              <div className={styles.rowMain}>
                <p className={styles.riderLabel}>
                  الراكب {idx + 1} · {leg.displayLabel}
                </p>
                <div className={styles.riderMeta}>
                  <span>المسافة: {(safeDistMeters / 1000).toFixed(2)} كم</span>
                  <span aria-hidden="true">·</span>
                  <span>الأساسية: {baseFare.toFixed(currency.fractionDigits)} {currency.symbolAr}</span>
                  <span aria-hidden="true">·</span>
                  <span>الحالية: {effectiveFare.toFixed(currency.fractionDigits)} {currency.symbolAr}</span>
                </div>
              </div>

              <div className={styles.actions}>
                {!leg.boarded && !leg.droppedOff ? (
                  <button type="button" onClick={() => handleStartTrip(leg)} className={styles.startBtn}>
                    بداية الرحلة
                  </button>
                ) : null}

                {leg.boarded && !leg.droppedOff ? (
                  <button type="button" disabled={isFirstLocked} onClick={() => handleDropoff(leg)} className={styles.dropoffBtn}>
                    {isFirstLocked ? 'يبقى الراكب الأول حتى إنزال آخر راكب' : 'إنهاء مقطع الراكب'}
                  </button>
                ) : null}

                {leg.droppedOff ? <span className={styles.doneText}>تم النزول بأمان</span> : null}
              </div>
            </div>
          );
        })}
      </div>

      {lastChimeStep !== null ? (
        <div role="status" className={styles.chimeNotice}>
          تم تفعيل جرس التنبيه للكابتن عند بداية رحلة الراكب {lastChimeStep}.
          {lastChimeStep === 1 ? ' تبقى قيمة الراكب الأول دون تغيير (100%) حتى صعود طلب ثانٍ مختلف.' : ''}
        </div>
      ) : null}

      {activePopup ? (
        <div role="dialog" aria-label="بوبب تحديث الأجرة المشتركة" className={styles.popupOverlay}>
          <div className={styles.popupHeader}>
            <h3 className={styles.popupTitle}>
              بوبب فوري إلى {formatPopupTargetsArabic(activePopup.decision.popupTargets)}
            </h3>
            <button type="button" onClick={() => setActivePopup(null)} className={styles.popupCloseBtn}>
              فهمت
            </button>
          </div>
          <div className={styles.popupBody}>
            {activePopup.recipients.map((recipient) => (
              <p key={recipient.requestId}>
                {recipient.displayLabel} ({recipient.requestId}): الأساسية{' '}
                {recipient.baseFare.toFixed(currency.fractionDigits)} {currency.symbolAr} · بعد خصم الكابتن الاختياري وفق مسارات
                وإحداثيات الرحلات: {recipient.fareAfterDiscount.toFixed(currency.fractionDigits)} {currency.symbolAr}
              </p>
            ))}
          </div>
        </div>
      ) : null}

      {lastDropoff ? (
        <div role="status" className={styles.dropoffSummary}>
          أجرة المقطع المنتهي: {lastDropoff.droppedPassengerFare.toFixed(currency.fractionDigits)} {currency.symbolAr} ·{' '}
          {lastDropoff.masterTripRemainsActive
            ? `تستمر الرحلة المؤسسة (صاعدون: ${lastDropoff.remainingActivePassengersCount} · حجوزات بانتظار الصعود: ${lastDropoff.pendingUnboardedPassengersCount}) دون إنهاء رحلتهم.`
            : 'تم إنزال آخر راكب وإنهاء المقاطع النشطة؛ يحدّث الكابتن إعلان تفرّغه ذاتيًا عند رغبته.'}
          {dropoffHistory.length > 1
            ? ` · إجمالي المقاطع المنتهية (${dropoffHistory.length}): ${cumulativeDropoffFare.toFixed(currency.fractionDigits)} ${currency.symbolAr}`
            : ''}
        </div>
      ) : null}

      {tripEndPrompt?.showEndTripPopup ? (
        <div role="dialog" aria-label="بوبب التحقق من إنهاء الرحلة بعد 10 دقائق" className={styles.popupOverlay}>
          <div className={styles.popupHeader}>
            <h3 className={styles.popupTitle}>تنبيه 10 دقائق · تأكيد إنهاء المقطع ({tripEndPrompt.requestId})</h3>
            <button type="button" onClick={() => onDismissEndTripPrompt?.(tripEndPrompt.requestId)} className={styles.popupCloseBtn}>
              ما زالت جارية
            </button>
          </div>
          <p className={styles.popupBody}>
            مضت 10 دقائق على الوقت المرجعي للإحداثيات دون تسجيل إنهاء؛ يُرجى التأكيد المباشر (لا يُنهي المقطع تلقائيًا ولا يؤثر على بقية الركاب — {CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.shortBadgeText}).
          </p>
          <div className={styles.actions}>
            <button type="button" onClick={() => onConfirmEndTripFromPrompt?.(tripEndPrompt.requestId)} className={styles.startBtn}>
              تأكيد إنهاء المقطع
            </button>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <div role="alert" className={styles.actionError}>
          {actionError}
        </div>
      ) : null}
    </section>
  );
};

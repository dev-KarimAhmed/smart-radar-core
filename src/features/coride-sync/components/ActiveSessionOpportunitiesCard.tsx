'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CandidateSummaryWithoutPII, CorideTripRecord } from '../types';
import { isCorideSyncEnabled } from '../services/coride-gate';
import { CORIDE_UI_MAX_DISPLAY_OPTIONS, prepareUiDeterministicOptionsDisplay } from '../services/coride-operational-controls';
import {
  rankCandidatesLocallyForCaptain,
  restoreCaptainSessionSnapshot,
  saveCaptainSessionSnapshot,
  type SessionStorageAdapter,
} from '../services/phase3-matcher';

export interface ActiveSessionOsrmUiStatus {
  status: 'IDLE' | 'PENDING' | 'VERIFIED' | 'REJECTED_FAIL_CLOSED';
  reason?: string;
  distanceMeters?: number;
  durationSeconds?: number;
}

export interface ActiveSessionOpportunitiesCardProps {
  clientFlag?: string | null;
  serverFlag?: string | null;
  trip: CorideTripRecord;
  mutualConsentConfirmed: boolean;
  candidates: readonly CandidateSummaryWithoutPII[];
  captainCurrentProgress?: number;
  maxDisplayOptions?: number;
  bindCapToAvailableSeats?: boolean;
  osrmVerificationByCandidate?: Readonly<Record<string, ActiveSessionOsrmUiStatus>>;
  sessionStorageAdapter?: SessionStorageAdapter;
  onRequestOsrmVerify?: (candidate: CandidateSummaryWithoutPII) => Promise<void> | void;
}

const OSRM_REASON_LABELS_AR: Readonly<Record<string, string>> = Object.freeze({
  OSRM_TIMEOUT_SAFE_REJECT: 'تجاوز مهلة OSRM — رُفض تلقائياً بوضع الأمان (Fail-Closed)',
  OSRM_UNAVAILABLE_SAFE_REJECT: 'تعذر الوصول إلى خادم OSRM — رُفض بوضع الأمان دون قبول تلقائي',
  OSRM_INVALID_ROUTE_METRICS: 'بيانات مسار OSRM غير صالحة — رُفض بوضع الأمان',
  OSRM_ROAD_DETOUR_EXCEEDS_LIMIT: 'انحراف الطريق يتجاوز الحد المسموح — رُفض بوضع الأمان',
  OSRM_HEADING_MISMATCH: 'اتجاه الطريق غير متوافق مع المسار — رُفض بوضع الأمان',
  NO_AVAILABLE_SEATS_SCAN_CLOSED: 'اكتملت المقاعد الشاغرة — تم إغلاق المسح مباشرة',
});

/**
 * Single consolidated active-session opportunity card for the captain's device (Article 100 & Protocol 14).
 * Dual Fail-Closed, foreground-only (no background worker), PII-free (<= 9 options), zero LLM,
 * deterministic local H3/geometry ranking, restricted OSRM Fail-Closed status, and immediate closure at 0 seats.
 */
export function ActiveSessionOpportunitiesCard(props: ActiveSessionOpportunitiesCardProps) {
  const {
    clientFlag, serverFlag, trip, mutualConsentConfirmed, candidates,
    captainCurrentProgress = 0, maxDisplayOptions = CORIDE_UI_MAX_DISPLAY_OPTIONS,
    bindCapToAvailableSeats = true, osrmVerificationByCandidate, sessionStorageAdapter, onRequestOsrmVerify,
  } = props;

  const [isForegroundActive, setIsForegroundActive] = useState<boolean>(
    () => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'),
  );
  const [restoredAtIso, setRestoredAtIso] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef<string | null>(null);

  const safeProgress = Number.isFinite(captainCurrentProgress)
    ? Math.max(0, Math.min(1, captainCurrentProgress))
    : 0;
  const availableSeats = Number.isInteger(trip.availablePassengerSeats) ? trip.availablePassengerSeats : 0;
  const routeConfirmed =
    Boolean(trip.route.polyline.trim()) &&
    Array.isArray(trip.route.corridorH3Cells) &&
    trip.route.corridorH3Cells.length > 0;
  const canScanNow =
    isCorideSyncEnabled({ clientFlag, serverFlag }) &&
    mutualConsentConfirmed &&
    routeConfirmed &&
    availableSeats > 0 &&
    isForegroundActive;

  const rankedBatch = useMemo(() => {
    if (!canScanNow) {
      return { scanClosed: availableSeats <= 0, reason: availableSeats <= 0 ? 'NO_AVAILABLE_SEATS_SCAN_CLOSED' as const : 'OK' as const, ranked: [], totalEvaluated: 0, rejectedCount: 0 };
    }
    return rankCandidatesLocallyForCaptain({
      trip, candidates, captainCurrentProgress: safeProgress, maxDisplayOptions, bindCapToAvailableSeats,
    });
  }, [canScanNow, availableSeats, trip, candidates, safeProgress, maxDisplayOptions, bindCapToAvailableSeats]);

  const sanitizedDisplay = useMemo(() => {
    const rawRows = rankedBatch.ranked.map((item, idx) => ({
      displayOrder: idx + 1,
      candidateId: item.candidate.candidateId,
      pickupH3: item.candidate.pickupH3,
      dropoffH3: item.candidate.dropoffH3,
      requestedSeats: item.candidate.requestedSeats,
      score: item.evaluation.score,
      detourMeters: item.evaluation.detourMeters,
      headingDeltaDegrees: item.evaluation.headingDeltaDegrees,
      pickupProgressPercent: Math.round(item.evaluation.pickupProgress * 100),
    }));
    return prepareUiDeterministicOptionsDisplay(rawRows);
  }, [rankedBatch.ranked]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!isCorideSyncEnabled({ clientFlag, serverFlag }) || typeof document === 'undefined') return;
    const handleVisibility = () => {
      const visible = document.visibilityState === 'visible';
      setIsForegroundActive(visible);
      if (!sessionStorageAdapter) return;
      if (!visible) {
        saveCaptainSessionSnapshot(sessionStorageAdapter, {
          tripId: trip.id, captainId: trip.captainId, captainCurrentProgress: safeProgress,
          lastCandidateIds: sanitizedDisplay.options.map((o) => String(o.candidateId)),
          savedAt: new Date().toISOString(),
        });
      } else {
        const restored = restoreCaptainSessionSnapshot(sessionStorageAdapter, trip.captainId);
        if (restored && restored.tripId === trip.id && mountedRef.current) {
          setRestoredAtIso(restored.savedAt);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [clientFlag, serverFlag, sessionStorageAdapter, trip.id, trip.captainId, safeProgress, sanitizedDisplay.options]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) return null;

  const handleVerifyClick = async (candidate: CandidateSummaryWithoutPII) => {
    if (!onRequestOsrmVerify || !canScanNow || inFlightRef.current) return;
    inFlightRef.current = candidate.candidateId;
    setPendingId(candidate.candidateId);
    try {
      await onRequestOsrmVerify(candidate);
    } finally {
      inFlightRef.current = null;
      if (mountedRef.current) setPendingId(null);
    }
  };

  const candidateById = new Map(rankedBatch.ranked.map((r) => [r.candidate.candidateId, r.candidate]));

  return (
    <section
      dir="rtl"
      data-coride-card="active-session-opportunities"
      className="rounded-xl border border-slate-700/80 bg-slate-950 p-4 text-slate-100 shadow-lg"
    >
      <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">فرص المسار النشط — المسح السداسي والترتيب المحلي</h3>
          <p className="mt-0.5 text-xs text-slate-400">
            جلسة نشطة في الواجهة الأمامية فقط (بلا عمل في الخلفية وبلا بيانات شخصية قبل التثبيت)
          </p>
        </div>
        <span className="rounded-md border border-teal-500/40 bg-teal-950/60 px-2.5 py-1 text-xs font-medium text-teal-300">
          الشاغر: {availableSeats} / {trip.passengerSeatCapacity}
        </span>
      </div>

      {!mutualConsentConfirmed || !routeConfirmed ? (
        <div className="mt-3 rounded-lg border border-blue-500/30 bg-slate-900 p-3 text-xs text-slate-200">
          بانتظار موافقة الكابتن وإتمام الاتفاق مع الراكب واعتماد إحداثيات المسار قبل بدء المسح السداسي.
        </div>
      ) : availableSeats <= 0 ? (
        <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-3 text-xs font-medium text-emerald-200">
          اكتملت المقاعد الشاغرة — تم إغلاق المسح السداسي مباشرة.
        </div>
      ) : !isForegroundActive ? (
        <div className="mt-3 rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs text-slate-300">
          تم إيقاف المسح مؤقتاً عند مغادرة الشاشة وحفظ لقطة الجلسة النشطة للاستئناف فور العودة.
        </div>
      ) : (
        <div className="mt-3 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>المعروض ضمن السقف المحدد: {sanitizedDisplay.cappedCount} (الحد الأقصى {sanitizedDisplay.maxUiDisplayOptions})</span>
            {restoredAtIso ? <span className="text-teal-300">تمت استعادة الجلسة النشطة</span> : null}
          </div>

          {sanitizedDisplay.options.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs text-slate-400">
              لا توجد فرص مطابقة لمسار الرحلة واتجاهها ضمن نطاق المسح السداسي الحالي.
            </div>
          ) : (
            <ul className="space-y-2">
              {sanitizedDisplay.options.map((opt) => {
                const cid = String(opt.candidateId);
                const rawCandidate = candidateById.get(cid);
                const osrmState = osrmVerificationByCandidate?.[cid];
                const failLabel = osrmState?.reason ? (OSRM_REASON_LABELS_AR[osrmState.reason] ?? 'رفض آمن عبر OSRM (Fail-Closed)') : 'رفض آمن عبر OSRM (Fail-Closed)';
                return (
                  <li key={cid} className="rounded-lg border border-slate-800 bg-slate-900/90 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-teal-300">فرصة #{String(opt.displayOrder)} — مقاعد مطلوبة: {String(opt.requestedSeats)}</span>
                      <span className="text-xs text-slate-300">التوافق: {String(opt.score)} | انحراف: {String(opt.detourMeters)}م</span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      نطاق H3 تقريبي: {String(opt.pickupH3).slice(0, 9)} → {String(opt.dropoffH3).slice(0, 9)} | موضع الركوب: {String(opt.pickupProgressPercent)}%
                    </div>
                    {osrmState?.status === 'VERIFIED' ? (
                      <div className="mt-2 rounded border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1 text-xs text-emerald-200">
                        تم التحقق الهندسي عبر OSRM — القرار اليدوي للكابتن مطلوب (لا قبول تلقائي)
                      </div>
                    ) : osrmState?.status === 'REJECTED_FAIL_CLOSED' ? (
                      <div className="mt-2 rounded border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs text-slate-200">
                        {failLabel}
                      </div>
                    ) : null}
                    {onRequestOsrmVerify && rawCandidate ? (
                      <button
                        type="button"
                        disabled={pendingId !== null || osrmState?.status === 'PENDING'}
                        onClick={() => void handleVerifyClick(rawCandidate)}
                        className="mt-2 rounded-md border border-blue-500/50 bg-blue-950/70 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-900/70 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {pendingId === cid || osrmState?.status === 'PENDING' ? 'جارٍ التحقق الهندسي عبر OSRM...' : 'تحقق هندسي مقيد عبر OSRM'}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

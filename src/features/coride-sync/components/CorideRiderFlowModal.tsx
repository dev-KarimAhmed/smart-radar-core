'use client';

import React, { useMemo, useState } from 'react';
import { ArrowRight, Car, Check, ChevronDown, Users, X } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { ScheduledSyncWindowCard } from './ScheduledSyncWindowCard';
import { CorideSovereignStatementCard } from './CorideSovereignStatementCard';
import { CorideSyncEntryPill } from './CorideSyncEntryPill';
import { computeMergedCorridorOverlapSettlement } from '../services/coride-overlap-route-engine';
import { buildFilledDiscountMatrix } from './coride-captain-preview-helpers';
import { formatMinorCurrencyArabic, type CorideStatementLegInput } from '../services/coride-statement-engine';

const FLAG = process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;

export function CorideRiderLauncher() {
  const { user } = useAuth();
  const { isArabic, direction } = useDashboardLanguage();
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<'MODE' | 'LIVE' | 'SCHEDULED'>('MODE');
  const [requestedSeats, setRequestedSeats] = useState(1);
  const [rider2Joined, setRider2Joined] = useState(true);
  const [riderConfirmed, setRiderConfirmed] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const currencyCode = user?.currencyEn || 'EGP';
  const minorUnitsPerMajor: 100 | 1000 = currencyCode === 'JOD' ? 1000 : 100;
  const pricingRule = useMemo(
    () => ({ captainId: 'captain-offer-1', perKmRate: 10, perMinuteRate: 0, minimumFare: 20, shortTripMaxMeters: 150, optionalShareDiscountPercent: 20, currencyCode, minorUnitsPerMajor, frozenAt: '2026-12-23T00:00:00.000Z', agreementVersion: 'V1.0' }),
    [currencyCode, minorUnitsPerMajor],
  );

  const discountMatrix = useMemo(() => buildFilledDiscountMatrix(8, 20), []);
  const remainingSeats = Math.max(0, 8 - requestedSeats);
  const effectivePeerJoined = rider2Joined && remainingSeats > 0;

  const overlapResult = useMemo(() => {
    const routes = [
      { requestId: 'req-rider-1', riderId: user?.uid || 'rider-1', riderOrderIndex: 1, routeLinkUrl: 'https://radar.bynkcom.app/route/r1', origin: { lat: 30.0444, lng: 31.2357 }, destination: { lat: 30.1219, lng: 31.4056 }, startCorridorMeters: 0, endCorridorMeters: 10000, durationSeconds: 1200 },
      ...(effectivePeerJoined ? [{ requestId: 'req-rider-2', riderId: 'rider-peer-2', riderOrderIndex: 2, routeLinkUrl: 'https://radar.bynkcom.app/route/r2', origin: { lat: 30.06, lng: 31.27 }, destination: { lat: 30.1, lng: 31.35 }, startCorridorMeters: 2000, endCorridorMeters: 7000, durationSeconds: 600 }] : []),
    ];
    return computeMergedCorridorOverlapSettlement({ tripId: 'coride-preview-trip-1', captainId: 'captain-offer-1', pricingRule, sharedDiscountMatrix: discountMatrix, riderRoutes: routes });
  }, [discountMatrix, effectivePeerJoined, pricingRule, user?.uid]);

  const statementLegs: CorideStatementLegInput[] = useMemo(() => {
    const first = overlapResult.riderSettlements[0];
    if (!first) return [];
    return [
      {
        legId: first.requestId,
        tripId: overlapResult.tripId,
        reservationId: `res-${first.requestId}`,
        riderAtomicRefLabel: first.riderId,
        agreementVersion: 'V1.0',
        settledAt: new Date().toISOString(),
        soloDistanceMeters: first.soloDistanceMeters,
        sharedDistanceMeters: first.sharedDistanceMeters,
        baseFareMinor: first.independentBaseFareMinor * requestedSeats,
        appliedDiscountPercent: first.effectiveWeightedDiscountPercent,
        finalFareMinor: first.finalFareMinor * requestedSeats,
        currencyCode: first.currencyCode,
        minorUnitsPerMajor: first.minorUnitsPerMajor,
      },
    ];
  }, [overlapResult, requestedSeats]);

  if (FLAG !== 'true') return null;

  const fmt = (minor: number) => formatMinorCurrencyArabic(minor, currencyCode, minorUnitsPerMajor);
  const mySettlement = overlapResult.riderSettlements[0];

  return (
    <>
      <CorideSyncEntryPill
        isArabic={isArabic}
        onClick={() => { setStage('MODE'); setOpen(true); }}
        className="fixed bottom-20 end-4 z-[9985] sm:bottom-4"
      />

      {open && (
        <div dir={direction} className="fixed inset-0 z-[9996] flex items-center justify-center bg-black/75 p-3 sm:p-6 backdrop-blur-sm">
          <div className="relative flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[#14B8A6]/35 bg-[#0B0F19] text-white shadow-[0_24px_70px_rgba(0,0,0,0.65)]">
            <div className="flex items-center justify-between border-b border-white/10 bg-[#111827]/95 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#14B8A6]/15 text-[#14F5D5]">
                  <Users className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-sm font-black text-white">{isArabic ? 'المزامنة والتشارك (Co-Ride)' : 'Co-Ride Sync'}</h2>
                  <p className="text-[11px] text-[#14F5D5]">{isArabic ? 'عمولة المنصة 0% · اختَر من عروض الكباتن' : '0% Commission · Captain Offers Only'}</p>
                </div>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-full border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:border-[#14B8A6]/50 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {stage === 'MODE' ? (
                <>
                  <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5 text-xs">
                    <span className="font-bold text-slate-300">{isArabic ? 'عدد المقاعد المطلوبة:' : 'Seats needed:'}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setRequestedSeats(n)}
                          className={`h-8 w-8 rounded-lg text-xs font-black transition cursor-pointer ${
                            requestedSeats === n ? 'bg-[#14B8A6] text-[#041315]' : 'border border-white/10 bg-[#0B0F19] text-slate-300 hover:border-[#14B8A6]/50'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setStage('LIVE')}
                      className="flex flex-col items-start gap-2 rounded-2xl border border-[#14B8A6]/45 bg-[#14B8A6]/12 p-4 text-start transition hover:bg-[#14B8A6]/20 cursor-pointer"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#14B8A6]/20 text-[#14F5D5]">
                        <Users className="h-4 w-4" />
                      </span>
                      <span className="text-sm font-black text-white">{isArabic ? 'رحلة مشتركة / مزامنة' : 'Shared / Sync Ride'}</span>
                      <span className="text-xs leading-relaxed text-slate-300">
                        {isArabic ? 'شارك الطريق مع ركاب في نفس اتجاهك واحصل على خصم الكابتن.' : 'Share the corridor with riders going your way and save.'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => { setOpen(false); window.dispatchEvent(new CustomEvent('rider-open-destination')); }}
                      className="flex flex-col items-start gap-2 rounded-2xl border border-white/10 bg-[#111827]/70 p-4 text-start transition hover:border-white/30 cursor-pointer"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-slate-200">
                        <Car className="h-4 w-4" />
                      </span>
                      <span className="text-sm font-black text-white">{isArabic ? 'رحلة خاصة' : 'Private Ride'}</span>
                      <span className="text-xs leading-relaxed text-slate-400">
                        {isArabic ? 'احجز السيارة بالكامل لك وحدك بالمسار العادي المعتاد.' : 'Book the entire vehicle for yourself only.'}
                      </span>
                    </button>
                  </div>

                  <p className="text-center text-[11px] text-slate-400">
                    {isArabic ? 'الأسعار يحددها الكابتن فقط وتختار العرض الأنسب لك دون عمولة منصة.' : 'Captains set offers; you pick the best one with 0% platform fee.'}
                  </p>
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setStage('LIVE')} className={`rounded-xl px-3.5 py-2 text-xs font-black transition cursor-pointer ${stage === 'LIVE' ? 'bg-[#14B8A6] text-[#041315]' : 'border border-white/10 bg-[#111827] text-slate-300'}`}>
                        {isArabic ? 'مزامنة حية (فوري)' : 'Live Shared'}
                      </button>
                      <button type="button" onClick={() => setStage('SCHEDULED')} className={`rounded-xl px-3.5 py-2 text-xs font-black transition cursor-pointer ${stage === 'SCHEDULED' ? 'bg-[#14B8A6] text-[#041315]' : 'border border-white/10 bg-[#111827] text-slate-300'}`}>
                        {isArabic ? 'مزامنة مجدولة (6–72 ساعة)' : 'Scheduled'}
                      </button>
                    </div>
                    <button type="button" onClick={() => setStage('MODE')} className="inline-flex items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs font-bold text-slate-300 hover:text-white cursor-pointer">
                      <ArrowRight className="h-3.5 w-3.5" />
                      <span>{isArabic ? 'رجوع' : 'Back'}</span>
                    </button>
                  </div>

                  {stage === 'SCHEDULED' && (
                    <ScheduledSyncWindowCard clientFlag={FLAG} serverFlag={FLAG} minutesUntilDeparture={480} requestedSeats={requestedSeats} riderConfirmed={riderConfirmed} captainLocked={false} viewerRole="RIDER" onConfirmRider={() => setRiderConfirmed(true)} />
                  )}

                  <div className="rounded-2xl border border-[#14B8A6]/25 bg-[#14B8A6]/10 p-3.5 text-xs leading-relaxed">
                    <p className="font-black text-[#14F5D5]">
                      {isArabic
                        ? `مثال توضيحي لطلبك (${requestedSeats} ${requestedSeats === 1 ? 'مقعد' : 'مقاعد'}):`
                        : `Sample Calculation for ${requestedSeats} Seat(s):`}
                    </p>
                    <p className="mt-1 text-slate-200">
                      {isArabic
                        ? remainingSeats === 0
                          ? `طلبت 8 مقاعد (كامل السيارة) بسعر ${pricingRule.perKmRate} ${currencyCode}/كم على مسار 10 كم — لا توجد مقاعد متبقية للتشارك (0% خصم).`
                          : effectivePeerJoined
                            ? `بفرض عرض كابتن بسعر ${pricingRule.perKmRate} ${currencyCode}/كم على مسار 10 كم: أول 5 كم بمقاعدك (${requestedSeats}) فقط (0% خصم) + آخر 5 كم بانضمام راكب في المقاعد المتبقية (${remainingSeats}) بخصم ${pricingRule.optionalShareDiscountPercent}%.`
                            : `بفرض عرض كابتن بسعر ${pricingRule.perKmRate} ${currencyCode}/كم على مسار 10 كم بمقاعدك (${requestedSeats}) فقط (بدون راكب إضافي = 0% خصم).`
                        : effectivePeerJoined
                          ? `Sample captain offer at ${pricingRule.perKmRate} ${currencyCode}/km over 10 km: 5 km solo + 5 km shared (${pricingRule.optionalShareDiscountPercent}% off).`
                          : `Sample captain offer at ${pricingRule.perKmRate} ${currencyCode}/km over 10 km solo (0% off).`}
                    </p>
                  </div>

                  {remainingSeats > 0 && (
                    <button type="button" onClick={() => setRider2Joined((v) => !v)} className="flex w-full items-center justify-between rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5 text-xs font-bold text-slate-200 hover:border-[#14B8A6]/50 cursor-pointer">
                      <span>{isArabic ? `محاكاة انضمام راكب في المقاعد المتبقية (${remainingSeats} مقاعد متاحة · تقاطع 5 كم)` : `Simulate peer rider in remaining ${remainingSeats} seat(s) (5 km)`}</span>
                      <span className={`flex h-5 w-5 items-center justify-center rounded-md border ${rider2Joined ? 'border-[#14F5D5] bg-[#14B8A6] text-[#041315]' : 'border-white/25 bg-black/40 text-transparent'}`}>
                        <Check className="h-3.5 w-3.5 stroke-[3]" />
                      </span>
                    </button>
                  )}

                  {mySettlement && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5 space-y-1">
                        <p className="text-[11px] font-bold text-slate-300">
                          {isArabic ? `التكلفة منفرداً (${requestedSeats} ${requestedSeats === 1 ? 'مقعد' : 'مقاعد'})` : `Solo Fare (${requestedSeats} seat(s))`}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {isArabic ? `10 كم × ${pricingRule.perKmRate} ${currencyCode}/كم${requestedSeats > 1 ? ` × ${requestedSeats}` : ''}` : `10 km × ${pricingRule.perKmRate}/km`}
                        </p>
                        <p className="pt-1 text-base font-black text-white">{fmt(mySettlement.independentBaseFareMinor * requestedSeats)}</p>
                      </div>
                      <div className="rounded-2xl border border-[#14B8A6]/40 bg-[#14B8A6]/15 p-3.5 space-y-1">
                        <p className="text-[11px] font-bold text-[#14F5D5]">
                          {isArabic ? `الصافي بالتشارك (${requestedSeats} ${requestedSeats === 1 ? 'مقعد' : 'مقاعد'})` : `Shared Net (${requestedSeats} seat(s))`}
                        </p>
                        <p className="text-[11px] text-slate-300">
                          {isArabic ? (rider2Joined ? `5 كم منفرد + 5 كم بخصم ${pricingRule.optionalShareDiscountPercent}%` : '10 كم منفرد بسعر كامل') : (rider2Joined ? '5 km solo + 5 km shared' : '10 km solo')}
                        </p>
                        <p className="pt-1 text-base font-black text-white">{fmt(mySettlement.finalFareMinor * requestedSeats)}</p>
                        {mySettlement.discountSavingsMinor > 0 && (
                          <p className="text-[11px] font-bold text-[#14F5D5]">
                            {isArabic ? `وفّرت ${fmt(mySettlement.discountSavingsMinor * requestedSeats)}` : `Saved ${fmt(mySettlement.discountSavingsMinor * requestedSeats)}`}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  <button type="button" onClick={() => setShowDetails((v) => !v)} className="flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-xs font-bold text-slate-300 hover:border-[#14B8A6]/40 cursor-pointer">
                    <span>{isArabic ? 'عرض كشف الحساب التفصيلي' : 'Show Full Statement Details'}</span>
                    <ChevronDown className={`h-4 w-4 transition-transform ${showDetails ? 'rotate-180 text-[#14F5D5]' : ''}`} />
                  </button>

                  {showDetails && (
                    <CorideSovereignStatementCard clientFlag={FLAG} serverFlag={FLAG} viewerRole="RIDER" legs={statementLegs} currencyCode={currencyCode} minorUnitsPerMajor={minorUnitsPerMajor} />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

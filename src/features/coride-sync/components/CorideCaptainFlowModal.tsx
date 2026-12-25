'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Users, X } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import type { TariffContext } from '@/features/captain/types/captain-tariff-types';
import { CorideCaptainPreviewTab } from './CorideCaptainPreviewTab';
import { CorideCaptainSetupTab } from './CorideCaptainSetupTab';
import { CorideSyncEntryPill } from './CorideSyncEntryPill';
import { computeMergedCorridorOverlapSettlement } from '../services/coride-overlap-route-engine';
import type { SharedRideDiscountMatrix } from '../services/coride-seat-capacity-and-matrix';
import type { CorideStatementLegInput } from '../services/coride-statement-engine';
import { buildFilledDiscountMatrix, buildSampleCaptainRoutes, loadCaptainCoridePrefs, saveCaptainCoridePrefs } from './coride-captain-preview-helpers';

const FLAG = process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED;

export function CorideCaptainLauncher({ currentTariff, currency, canOperate = false, onOpenPriceSetup }: { currentTariff?: TariffContext; currency?: string; canOperate?: boolean; onOpenPriceSetup?: () => void } = {}) {
  const { user } = useAuth();
  const { isArabic, direction } = useDashboardLanguage();
  const [open, setOpen] = useState(false);
  const hasTariff = Boolean(currentTariff?.pricePerKm && currentTariff.pricePerKm > 0);
  const [tab, setTab] = useState<'SETUP' | 'PREVIEW'>('SETUP');
  const [isAvailable, setIsAvailable] = useState(false);
  const [seatCapacity, setSeatCapacity] = useState(4);
  const [shareDiscount, setShareDiscount] = useState(20);
  const [discountInput, setDiscountInput] = useState('20');
  const [includePeerRider, setIncludePeerRider] = useState(true);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [matrix, setMatrix] = useState<SharedRideDiscountMatrix>(() => buildFilledDiscountMatrix(4, 20));

  useEffect(() => {
    const saved = loadCaptainCoridePrefs(user?.uid);
    if (saved) {
      setIsAvailable(Boolean(saved.isAvailable));
      const seats = [2, 3, 4, 6, 7].includes(saved.seatCapacity) ? saved.seatCapacity : 4;
      const pct = Math.min(100, Math.max(0, Number(saved.shareDiscount) || 0));
      setSeatCapacity(seats);
      setShareDiscount(pct);
      setDiscountInput(String(pct));
      setMatrix(buildFilledDiscountMatrix(seats, pct));
    }
    setPrefsLoaded(true);
  }, [user?.uid]);

  useEffect(() => {
    if (!prefsLoaded) return;
    saveCaptainCoridePrefs(user?.uid, { isAvailable, seatCapacity, shareDiscount });
  }, [isAvailable, prefsLoaded, seatCapacity, shareDiscount, user?.uid]);

  const handleQuickDiscountChange = (pct: number) => {
    setShareDiscount(pct);
    setMatrix(buildFilledDiscountMatrix(seatCapacity, pct));
  };

  const handleSeatCapacityChange = (nextSeats: number) => {
    setSeatCapacity(nextSeats);
    setMatrix(buildFilledDiscountMatrix(nextSeats, shareDiscount));
  };

  const currencyCode = currency || user?.currencyEn || 'EGP';
  const minorUnitsPerMajor: 100 | 1000 = currencyCode === 'JOD' ? 1000 : 100;
  const pricingRule = useMemo(
    () => ({
      captainId: user?.uid || 'captain-1',
      perKmRate: currentTariff?.pricePerKm && currentTariff.pricePerKm > 0 ? currentTariff.pricePerKm : 10,
      perMinuteRate: currentTariff?.pricePerMin ?? 0,
      minimumFare: currentTariff?.baseFare ?? currentTariff?.minBaseFare ?? 20,
      shortTripMaxMeters: 150,
      optionalShareDiscountPercent: shareDiscount,
      currencyCode,
      minorUnitsPerMajor,
      frozenAt: '2026-12-23T00:00:00.000Z',
      agreementVersion: 'V1.0',
    }),
    [currencyCode, currentTariff?.baseFare, currentTariff?.minBaseFare, currentTariff?.pricePerKm, currentTariff?.pricePerMin, minorUnitsPerMajor, shareDiscount, user?.uid],
  );

  const overlapResult = useMemo(
    () =>
      computeMergedCorridorOverlapSettlement({
        tripId: 'coride-cap-trip-1',
        captainId: user?.uid || 'captain-1',
        pricingRule,
        sharedDiscountMatrix: matrix,
        riderRoutes: buildSampleCaptainRoutes(seatCapacity, includePeerRider),
      }),
    [includePeerRider, matrix, pricingRule, seatCapacity, user?.uid],
  );

  const statementLegs: CorideStatementLegInput[] = useMemo(
    () =>
      overlapResult.riderSettlements.map((s) => ({
        legId: s.requestId,
        tripId: overlapResult.tripId,
        reservationId: `res-${s.requestId}`,
        riderAtomicRefLabel: s.riderId,
        agreementVersion: 'V1.0',
        settledAt: new Date().toISOString(),
        soloDistanceMeters: s.soloDistanceMeters,
        sharedDistanceMeters: s.sharedDistanceMeters,
        baseFareMinor: s.independentBaseFareMinor,
        appliedDiscountPercent: s.effectiveWeightedDiscountPercent,
        finalFareMinor: s.finalFareMinor,
        currencyCode: s.currencyCode,
        minorUnitsPerMajor: s.minorUnitsPerMajor,
      })),
    [overlapResult],
  );

  if (FLAG !== 'true') return null;

  return (
    <>
      <CorideSyncEntryPill isArabic={isArabic} active={canOperate && hasTariff && isAvailable} disabled={!canOperate} onClick={() => setOpen(true)} className="fixed bottom-20 end-4 z-[9985] sm:bottom-4" />

      {open && (
        <div dir={direction} className="fixed inset-0 z-[9996] flex items-center justify-center bg-black/75 p-3 sm:p-6 backdrop-blur-sm">
          <div className="relative flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[#14B8A6]/35 bg-[#0B0F19] text-white shadow-[0_24px_70px_rgba(0,0,0,0.65)]">
            <div className="flex items-center justify-between border-b border-white/10 bg-[#111827]/95 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#14B8A6]/15 text-[#14F5D5]">
                  <Users className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-sm font-black text-white">{isArabic ? 'التشارك والمزامنة للكابتن' : 'Captain Co-Ride Sync'}</h2>
                  <p className="text-[11px] text-[#14F5D5]">{isArabic ? 'عمولة المنصة 0% · التسعيرة والخصم بقرارك' : '0% Commission · Your Price & Discount'}</p>
                </div>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-full border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:border-[#14B8A6]/50 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {hasTariff && (
              <div className="flex gap-2 border-b border-white/10 bg-[#0d1322] px-5 py-2.5">
                <button type="button" onClick={() => setTab('SETUP')} className={`flex-1 rounded-xl py-2 text-xs font-black transition cursor-pointer ${tab === 'SETUP' ? 'bg-[#14B8A6] text-[#041315]' : 'text-slate-300 hover:bg-white/5'}`}>
                  {isArabic ? 'إعداد التشارك' : 'Setup'}
                </button>
                <button type="button" onClick={() => setTab('PREVIEW')} className={`flex-1 rounded-xl py-2 text-xs font-black transition cursor-pointer ${tab === 'PREVIEW' ? 'bg-[#14B8A6] text-[#041315]' : 'text-slate-300 hover:bg-white/5'}`}>
                  {isArabic ? 'حاسبة الربح والخصم' : 'Earnings Preview'}
                </button>
              </div>
            )}

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {!hasTariff ? (
                <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-5 text-center space-y-3">
                  <p className="text-sm font-black text-amber-300">
                    {isArabic ? 'اجعل نفسك متاحاً وضع تسعيرتك أولاً' : 'Go Available and Set Your Tariff First'}
                  </p>
                  <p className="text-xs leading-relaxed text-slate-300">
                    {isArabic
                      ? 'تم شحن رصيدك بنجاح، ولكن يلزم تفعيل حالة «متاح» وتحديد سعر الكيلومتر أولاً قبل تفعيل المزامنة والتشارك.'
                      : 'Your balance is ready, please go available and set your per-km tariff before enabling Co-Ride Sync.'}
                  </p>
                  {onOpenPriceSetup && (
                    <button
                      type="button"
                      onClick={() => { setOpen(false); onOpenPriceSetup(); }}
                      className="inline-flex items-center justify-center rounded-xl bg-[#14B8A6] px-5 py-2.5 text-xs font-black text-[#041315] hover:bg-[#14F5D5] cursor-pointer"
                    >
                      {isArabic ? 'تحديد التسعيرة الآن' : 'Set Tariff Now'}
                    </button>
                  )}
                </div>
              ) : tab === 'SETUP' ? (
                <CorideCaptainSetupTab
                  flag={FLAG}
                  isArabic={isArabic}
                  isAvailable={isAvailable}
                  onToggleAvailable={() => setIsAvailable((v) => !v)}
                  seatCapacity={seatCapacity}
                  onSeatCapacityChange={handleSeatCapacityChange}
                  shareDiscount={shareDiscount}
                  discountInput={discountInput}
                  onDiscountInputChange={(raw) => {
                    const digits = raw.replace(/[^0-9]/g, '');
                    if (digits === '') { setDiscountInput(''); handleQuickDiscountChange(0); return; }
                    const num = Math.min(100, Math.max(0, Number(digits)));
                    setDiscountInput(String(num));
                    handleQuickDiscountChange(num);
                  }}
                  onDiscountBlur={() => { if (discountInput === '') setDiscountInput('0'); }}
                  perKmRate={pricingRule.perKmRate}
                  minimumFare={pricingRule.minimumFare}
                  currencyCode={currencyCode}
                  matrix={matrix}
                  onMatrixChange={setMatrix}
                />
              ) : (
                <CorideCaptainPreviewTab
                  flag={FLAG}
                  isArabic={isArabic}
                  seatCapacity={seatCapacity}
                  perKmRate={pricingRule.perKmRate}
                  shareDiscount={shareDiscount}
                  includePeerRider={includePeerRider}
                  onTogglePeerRider={() => setIncludePeerRider((v) => !v)}
                  overlapResult={overlapResult}
                  statementLegs={statementLegs}
                  currencyCode={currencyCode}
                  minorUnitsPerMajor={minorUnitsPerMajor}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

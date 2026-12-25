'use client';

import React, { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { CorideSovereignStatementCard } from './CorideSovereignStatementCard';
import type { MergedCorridorOverlapResult } from '../services/coride-overlap-route-engine';
import { formatMinorCurrencyArabic, type CorideStatementLegInput } from '../services/coride-statement-engine';

interface CorideCaptainPreviewTabProps {
  flag: string | undefined;
  isArabic: boolean;
  seatCapacity: number;
  perKmRate: number;
  shareDiscount: number;
  includePeerRider: boolean;
  onTogglePeerRider: () => void;
  overlapResult: MergedCorridorOverlapResult;
  statementLegs: CorideStatementLegInput[];
  currencyCode: string;
  minorUnitsPerMajor: 100 | 1000;
}

export function CorideCaptainPreviewTab({
  flag,
  isArabic,
  seatCapacity,
  perKmRate,
  shareDiscount,
  includePeerRider,
  onTogglePeerRider,
  overlapResult,
  statementLegs,
  currencyCode,
  minorUnitsPerMajor,
}: CorideCaptainPreviewTabProps) {
  const [showFullStatement, setShowFullStatement] = useState(false);
  const fmt = (minor: number) => formatMinorCurrencyArabic(minor, currencyCode, minorUnitsPerMajor);
  const r1 = overlapResult.riderSettlements[0];
  const extraCount = Math.max(0, seatCapacity - 1);
  const soloCompareMinor = r1?.independentBaseFareMinor ?? 0;
  const extraGainMinor = Math.max(0, overlapResult.totalCaptainNetMinor - soloCompareMinor);

  return (
    <>
      <div className="rounded-2xl border border-[#14B8A6]/25 bg-[#14B8A6]/10 p-3.5 text-xs leading-relaxed">
        <p className="font-black text-[#14F5D5]">
          {isArabic ? `مثال توضيحي على ${seatCapacity} مقاعد وبسعر ${perKmRate} ${currencyCode}/كم` : `Sample on ${seatCapacity} seats at ${perKmRate} ${currencyCode}/km`}
        </p>
        <p className="mt-1 text-slate-200">
          {isArabic
            ? includePeerRider
              ? `بفرض راكب 1 مشواره 10 كم، وانضم معاه ${extraCount} ${extraCount === 1 ? 'راكب إضافي' : 'ركاب إضافيين'} في آخر 5 كم بخصم ${shareDiscount}%:`
              : `بفرض راكب 1 مشواره 10 كم لوحده بسعر ${perKmRate} ${currencyCode}/كم (بدون تشارك = خصم 0%):`
            : includePeerRider
              ? `Suppose Rider 1 travels 10 km, and ${extraCount} extra rider(s) join for the last 5 km at ${shareDiscount}% discount:`
              : `Suppose Rider 1 travels 10 km alone at ${perKmRate} ${currencyCode}/km (0% discount):`}
        </p>
      </div>

      <button
        type="button"
        onClick={onTogglePeerRider}
        className="flex w-full items-center justify-between rounded-2xl border border-white/10 bg-[#111827]/70 p-3 text-xs font-bold text-slate-200 hover:border-[#14B8A6]/50 cursor-pointer"
      >
        <span>{isArabic ? `تجربة امتلاء الـ ${seatCapacity} مقاعد (انضمام ${extraCount} في آخر 5 كم)` : `Simulate all ${seatCapacity} seats filled (5 km overlap)`}</span>
        <span className={`flex h-5 w-5 items-center justify-center rounded-md border ${includePeerRider ? 'border-[#14F5D5] bg-[#14B8A6] text-[#041315]' : 'border-white/25 bg-black/40 text-transparent'}`}>
          <Check className="h-3.5 w-3.5 stroke-[3]" />
        </span>
      </button>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {overlapResult.riderSettlements.map((s, idx) => {
          const appliedSlicePct = s.atomicSlices.find((sl) => sl.concurrentRidersCount >= 2)?.appliedDiscountPercent ?? shareDiscount;
          return (
          <div key={s.requestId} className="rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5 space-y-1">
            <p className="text-[11px] font-bold text-slate-300">
              {isArabic
                ? `الراكب ${idx + 1} (${Math.round(s.totalDistanceMeters / 1000)} كم)`
                : `Rider ${idx + 1} (${Math.round(s.totalDistanceMeters / 1000)} km)`}
            </p>
            <p className="text-[11px] text-slate-400">
              {isArabic
                ? s.soloDistanceMeters > 0 && s.sharedDistanceMeters > 0
                  ? `${Math.round(s.soloDistanceMeters / 1000)} كم لوحده + ${Math.round(s.sharedDistanceMeters / 1000)} كم بخصم ${appliedSlicePct}%`
                  : s.sharedDistanceMeters > 0
                    ? `${Math.round(s.sharedDistanceMeters / 1000)} كم مشتركة بخصم ${appliedSlicePct}%`
                    : `${Math.round(s.soloDistanceMeters / 1000)} كم لوحده بسعر كامل`
                : s.sharedDistanceMeters > 0
                  ? `${Math.round(s.soloDistanceMeters / 1000)} km solo + ${Math.round(s.sharedDistanceMeters / 1000)} km at ${appliedSlicePct}% off`
                  : `${Math.round(s.soloDistanceMeters / 1000)} km solo`}
            </p>
            <p className="pt-1 text-base font-black text-white">{fmt(s.finalFareMinor)}</p>
            {s.discountSavingsMinor > 0 && (
              <p className="text-[11px] text-[#14F5D5]">
                {isArabic ? `بدل ${fmt(s.independentBaseFareMinor)} (وفّر ${fmt(s.discountSavingsMinor)})` : `Instead of ${fmt(s.independentBaseFareMinor)}`}
              </p>
            )}
          </div>
          );
        })}

        <div className="rounded-2xl border border-[#14B8A6]/40 bg-[#14B8A6]/15 p-3.5 space-y-1 sm:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold text-[#14F5D5]">{isArabic ? 'صافي دخلك الإجمالي (0% عمولة)' : 'Total Net Earnings (0% fee)'}</p>
              <p className="text-[11px] text-slate-300">
                {isArabic
                  ? includePeerRider ? `بدل ${fmt(soloCompareMinor)} لو راكب واحد` : 'راكب واحد بدون تشارك'
                  : includePeerRider ? `vs ${fmt(soloCompareMinor)} solo` : 'Single rider'}
              </p>
            </div>
            <div className="text-end">
              <p className="text-lg font-black text-white">{fmt(overlapResult.totalCaptainNetMinor)}</p>
              {extraGainMinor > 0 && (
                <p className="text-[11px] font-bold text-[#14F5D5]">{isArabic ? `+${fmt(extraGainMinor)} ربح إضافي` : `+${fmt(extraGainMinor)} extra`}</p>
              )}
            </div>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setShowFullStatement((v) => !v)}
        className="flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-xs font-bold text-slate-300 hover:border-[#14B8A6]/40 cursor-pointer"
      >
        <span>{isArabic ? 'عرض كشف الحساب التفصيلي' : 'Show Full Statement Details'}</span>
        <ChevronDown className={`h-4 w-4 transition-transform ${showFullStatement ? 'rotate-180 text-[#14F5D5]' : ''}`} />
      </button>

      {showFullStatement && (
        <CorideSovereignStatementCard clientFlag={flag} serverFlag={flag} viewerRole="CAPTAIN" legs={statementLegs} currencyCode={currencyCode} minorUnitsPerMajor={minorUnitsPerMajor} />
      )}
    </>
  );
}

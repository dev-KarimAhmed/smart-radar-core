'use client';

import React from 'react';
import { AppSelect } from '@/shared/components/ui/app-select';
import { SharedRideDiscountAccordion } from './SharedRideDiscountAccordion';
import type { SharedRideDiscountMatrix } from '../services/coride-seat-capacity-and-matrix';

interface CorideCaptainSetupTabProps {
  flag: string | undefined;
  isArabic: boolean;
  isAvailable: boolean;
  onToggleAvailable: () => void;
  seatCapacity: number;
  onSeatCapacityChange: (seats: number) => void;
  shareDiscount: number;
  discountInput: string;
  onDiscountInputChange: (val: string) => void;
  onDiscountBlur: () => void;
  perKmRate: number;
  minimumFare: number;
  currencyCode: string;
  matrix: SharedRideDiscountMatrix;
  onMatrixChange: (m: SharedRideDiscountMatrix) => void;
}

export function CorideCaptainSetupTab({
  flag,
  isArabic,
  isAvailable,
  onToggleAvailable,
  seatCapacity,
  onSeatCapacityChange,
  shareDiscount,
  discountInput,
  onDiscountInputChange,
  onDiscountBlur,
  perKmRate,
  minimumFare,
  currencyCode,
  matrix,
  onMatrixChange,
}: CorideCaptainSetupTabProps) {
  return (
    <>
      <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5">
        <div>
          <p className="text-xs font-black text-white">{isArabic ? 'حالة استقبال التشارك' : 'Sync Availability'}</p>
          <p className="text-[11px] text-slate-400">
            {isAvailable ? (isArabic ? 'متاح لدمج ركاب على نفس مسارك' : 'Available for shared riders') : (isArabic ? 'متوقف مؤقتاً' : 'Paused')}
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleAvailable}
          className={`rounded-xl px-3.5 py-2 text-xs font-black transition cursor-pointer ${
            isAvailable ? 'bg-[#14B8A6]/20 text-[#14F5D5] border border-[#14B8A6]/50' : 'bg-white/5 text-slate-300 border border-white/10'
          }`}
        >
          {isAvailable ? (isArabic ? 'مُفعّل' : 'Active') : (isArabic ? 'متوقف' : 'Paused')}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5 space-y-2">
          <label className="block text-xs font-bold text-slate-300">{isArabic ? 'المقاعد المتاحة بسيارتك' : 'Available Seats'}</label>
          <AppSelect
            value={String(seatCapacity)}
            onValueChange={(val) => onSeatCapacityChange(Number(val))}
            options={[2, 3, 4, 6, 7].map((n) => ({ value: String(n), label: isArabic ? `${n} مقاعد` : `${n} seats` }))}
            className="h-10 border-white/15 bg-[#0B0F19]"
            contentClassName="z-[10000]"
          />
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#111827]/70 p-3.5 space-y-2">
          <label className="block text-xs font-bold text-slate-300">{isArabic ? 'خصم التشارك (من 0% إلى 100%)' : 'Shared Ride Discount (0–100%)'}</label>
          <div className="relative flex items-center">
            <input
              type="text"
              inputMode="numeric"
              value={discountInput}
              onChange={(e) => onDiscountInputChange(e.target.value)}
              onBlur={onDiscountBlur}
              placeholder="0"
              className="h-10 w-full rounded-xl border border-white/15 bg-[#0B0F19] px-3 pe-8 text-xs font-black text-[#14F5D5] outline-none transition focus:border-[#14B8A6]"
            />
            <span className="pointer-events-none absolute end-3 text-xs font-black text-slate-400">%</span>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-[#14B8A6]/25 bg-[#14B8A6]/10 p-3.5 text-xs space-y-1">
        <p className="font-black text-white">
          {isArabic ? `تسعيرتك الحالية: ${perKmRate} ${currencyCode}/كم · الحد الأدنى: ${minimumFare} ${currencyCode}` : `Your Current Tariff: ${perKmRate} ${currencyCode}/km · Min: ${minimumFare} ${currencyCode}`}
        </p>
        <p className="text-[11px] text-[#14F5D5]">
          {isArabic ? 'تُقرأ تلقائياً من تسعيرة حسابك وتُثبّت لكل رحلة عند بدئها.' : 'Synced from your account tariff and locked automatically when a trip starts.'}
        </p>
      </div>

      <SharedRideDiscountAccordion
        key={`matrix-${seatCapacity}-${shareDiscount}`}
        clientFlag={flag}
        serverFlag={flag}
        passengerSeatCapacity={seatCapacity}
        seatCapacityConfirmedAtRegistration={true}
        initialMatrix={matrix}
        defaultOpen={false}
        onMatrixChange={onMatrixChange}
      />
    </>
  );
}

'use client';

import React from 'react';
import { Heart, Link2 } from 'lucide-react';
import type { AdExtraFieldsState } from './ad-upload-submit';

interface AdLinksAndFavoriteFieldsProps {
  isArabic: boolean;
  extra: AdExtraFieldsState;
  onChange: (next: AdExtraFieldsState) => void;
}

export function AdLinksAndFavoriteFields({
  isArabic,
  extra,
  onChange,
}: AdLinksAndFavoriteFieldsProps) {
  const setField = (key: keyof AdExtraFieldsState, val: string) =>
    onChange({ ...extra, [key]: val });

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
        <label className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          <span className="inline-flex items-center gap-1">
            <Link2 className="h-3.5 w-3.5 text-[#14F5D5]" />
            {isArabic ? 'رابط الإعلان / الموقع (اختياري)' : 'Ad / Website Link (optional)'}
          </span>
          <input
            type="url"
            dir="ltr"
            value={extra.adLink}
            onChange={(e) => setField('adLink', e.target.value)}
            placeholder="https://..."
            className="h-10 rounded-xl border border-white/15 bg-black/40 px-3 text-xs text-white placeholder:text-slate-500 focus:border-[#14B8A6] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          <span className="inline-flex items-center gap-1">
            <Heart className="h-3.5 w-3.5 text-[#14F5D5]" />
            {isArabic ? 'بقاء الإعلان في المفضلة' : 'Favorites Retention'}
          </span>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={3650}
              value={extra.favoriteDays}
              onChange={(e) => setField('favoriteDays', e.target.value)}
              placeholder="30"
              className="h-10 w-full rounded-xl border border-white/15 bg-black/40 px-3 text-xs font-black text-white placeholder:text-slate-500 focus:border-[#14B8A6] focus:outline-none"
            />
            <span className="shrink-0 text-xs font-bold text-[#14F5D5]">
              {isArabic ? 'يوم' : 'days'}
            </span>
          </div>
        </label>
      </div>

      <div className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-2">
        <p className="text-[11px] font-bold text-slate-300">
          {isArabic
            ? 'روابط التواصل داخل التفاصيل (اختياري — إذا تُركت فارغة تظهر روابط بينكم الافتراضية تلقائياً)'
            : 'Social & Contact Links (optional — defaults to official Bynkcom links if left empty)'}
        </p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <input
            type="url"
            dir="ltr"
            value={extra.facebookUrl}
            onChange={(e) => setField('facebookUrl', e.target.value)}
            placeholder={isArabic ? 'رابط فيسبوك (اختياري)' : 'Facebook URL (optional)'}
            className="h-9 rounded-lg border border-white/15 bg-[#0B1220] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-[#14B8A6] focus:outline-none"
          />
          <input
            type="tel"
            dir="ltr"
            value={extra.whatsapp}
            onChange={(e) => setField('whatsapp', e.target.value)}
            placeholder={isArabic ? 'رقم واتساب فقط (اختياري)' : 'WhatsApp number only'}
            className="h-9 rounded-lg border border-white/15 bg-[#0B1220] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-[#14B8A6] focus:outline-none"
          />
          <input
            type="url"
            dir="ltr"
            value={extra.instagramUrl}
            onChange={(e) => setField('instagramUrl', e.target.value)}
            placeholder={isArabic ? 'رابط إنستغرام (اختياري)' : 'Instagram URL (optional)'}
            className="h-9 rounded-lg border border-white/15 bg-[#0B1220] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-[#14B8A6] focus:outline-none"
          />
          <input
            type="email"
            dir="ltr"
            value={extra.email}
            onChange={(e) => setField('email', e.target.value)}
            placeholder={isArabic ? 'الإيميل فقط (اختياري)' : 'Email only (optional)'}
            className="h-9 rounded-lg border border-white/15 bg-[#0B1220] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-[#14B8A6] focus:outline-none"
          />
        </div>
      </div>
    </div>
  );
}

'use client';

import React from 'react';

interface AdBilingualFieldsProps {
  isArabic: boolean;
  title: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  onTitleChange: (v: string) => void;
  onTitleEnChange: (v: string) => void;
  onDescriptionArChange: (v: string) => void;
  onDescriptionEnChange: (v: string) => void;
}

export function AdBilingualFields({
  isArabic,
  title,
  titleEn,
  descriptionAr,
  descriptionEn,
  onTitleChange,
  onTitleEnChange,
  onDescriptionArChange,
  onDescriptionEnChange,
}: AdBilingualFieldsProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <input
        type="text"
        value={title}
        onChange={(e) => onTitleChange(e.target.value)}
        placeholder={isArabic ? 'العنوان بالعربي (اختياري)' : 'Arabic title (optional)'}
        className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2.5 text-xs text-white placeholder:text-slate-400 focus:border-[#14B8A6] focus:outline-none"
      />
      <input
        type="text"
        value={titleEn}
        onChange={(e) => onTitleEnChange(e.target.value)}
        dir="ltr"
        placeholder={isArabic ? 'Title in English (optional)' : 'English title (optional)'}
        className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2.5 text-xs text-white placeholder:text-slate-400 focus:border-[#14B8A6] focus:outline-none"
      />
      <textarea
        rows={2}
        value={descriptionAr}
        onChange={(e) => onDescriptionArChange(e.target.value)}
        placeholder={isArabic ? 'الوصف بالعربي (اختياري — يظهر عند فتح الإعلان)' : 'Arabic description (optional)'}
        className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-slate-400 focus:border-[#14B8A6] focus:outline-none resize-none"
      />
      <textarea
        rows={2}
        value={descriptionEn}
        onChange={(e) => onDescriptionEnChange(e.target.value)}
        dir="ltr"
        placeholder={isArabic ? 'Description in English (optional)' : 'English description (optional)'}
        className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-slate-400 focus:border-[#14B8A6] focus:outline-none resize-none"
      />
    </div>
  );
}

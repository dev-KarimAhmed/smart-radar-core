'use client';

import React from 'react';
import { Image as ImageIcon, Video } from 'lucide-react';

interface AdMediaPreviewProps {
  previewUrl: string | null;
  isVideoPreview: boolean;
  isArabic: boolean;
}

export function AdMediaPreview({ previewUrl, isVideoPreview, isArabic }: AdMediaPreviewProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-2">
      <span className="text-[11px] font-bold text-slate-400">
        {isArabic ? 'معاينة البطاقة (904×1280)' : 'Card Preview (904×1280)'}
      </span>
      <div
        className="relative w-full max-w-[200px] overflow-hidden rounded-[22px] border border-[#14B8A6]/30 bg-[#0B0F19] shadow-lg flex items-center justify-center"
        style={{ aspectRatio: '904 / 1280' }}
      >
        {previewUrl ? (
          isVideoPreview ? (
            <video src={previewUrl} controls muted className="h-full w-full object-cover" />
          ) : (
            <img src={previewUrl} alt="Preview" className="h-full w-full object-cover" />
          )
        ) : (
          <div className="flex flex-col items-center gap-2 text-slate-500 p-4 text-center">
            <div className="flex gap-2">
              <ImageIcon className="h-5 w-5" />
              <Video className="h-5 w-5" />
            </div>
            <span className="text-[11px]">
              {isArabic ? 'ستظهر الصورة أو الفيديو هنا' : 'Media preview'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

'use client';

import React from 'react';
import { Check, Pencil, Power, Trash2, Video } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isAdScheduleExpired, type AdTargetingMeta } from '@/features/ads/services/ad-targeting';

export interface PlatformAdRow {
  id: string;
  title: string;
  media_url: string;
  is_video: boolean;
  for_driver: boolean;
  status: string;
  audience: 'rider' | 'captain';
  targeting?: AdTargetingMeta;
}

interface PlatformAdItemCardProps {
  item: PlatformAdRow;
  isArabic: boolean;
  busy: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  onEdit: (item: PlatformAdRow) => void;
  onToggleStatus: (item: PlatformAdRow) => void;
  onDelete: (id: string) => void;
}

export function PlatformAdItemCard({
  item,
  isArabic,
  busy,
  selectable = false,
  selected = false,
  onToggleSelect,
  onEdit,
  onToggleStatus,
  onDelete,
}: PlatformAdItemCardProps) {
  const t = item.targeting || {};
  const isActive = item.status === 'ACTIVE';
  const scheduleExpired = isAdScheduleExpired(t);
  const badgeClass = !isActive
    ? 'bg-red-500/80 text-white'
    : scheduleExpired
      ? 'bg-amber-500 text-[#041315]'
      : 'bg-[#14B8A6] text-[#041315]';
  const badgeText = !isActive
    ? isArabic ? 'متوقف' : 'Paused'
    : scheduleExpired
      ? isArabic ? 'منتهي' : 'Expired'
      : isArabic ? 'نشط' : 'Active';

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-2xl border bg-[#0B1220] transition-colors',
        selected ? 'border-[#14F5D5] ring-1 ring-[#14F5D5]/50' : 'border-white/10',
      )}
    >
      <div className="relative w-full bg-black" style={{ aspectRatio: '904 / 1280' }}>
        {item.is_video ? (
          <video src={`${item.media_url}#t=0.1`} muted playsInline className="h-full w-full object-cover" />
        ) : (
          <img src={item.media_url} alt={item.title} className="h-full w-full object-cover" />
        )}
        {selectable && onToggleSelect && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onToggleSelect(item.id)}
            aria-label={isArabic ? 'تحديد الإعلان' : 'Select ad'}
            className={cn(
              'absolute top-2 start-2 z-10 flex h-6 w-6 items-center justify-center rounded-md border transition cursor-pointer',
              selected
                ? 'border-[#14F5D5] bg-[#14B8A6] text-[#041315]'
                : 'border-white/40 bg-black/65 text-transparent hover:border-[#14F5D5]',
            )}
          >
            <Check className="h-3.5 w-3.5 stroke-[3]" />
          </button>
        )}
        {item.is_video && (
          <span
            className={cn(
              'absolute start-2 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-bold text-[#14F5D5]',
              selectable ? 'bottom-2' : 'top-2',
            )}
          >
            <Video className="h-3 w-3" /> {isArabic ? 'فيديو' : 'Video'}
          </span>
        )}
        <span
          className={cn(
            'absolute top-2 end-2 rounded-full px-2 py-0.5 text-[10px] font-black',
            badgeClass,
          )}
        >
          {badgeText}
        </span>
      </div>

      <div className="flex flex-1 flex-col justify-between gap-2 p-3 text-xs">
        <div>
          <p className="font-bold text-white line-clamp-1">{item.title}</p>
          <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-slate-300">
            {t.country && <span className="rounded bg-white/10 px-1.5 py-0.5">{t.country}</span>}
            {t.region && <span className="rounded bg-white/10 px-1.5 py-0.5">{t.region}</span>}
            {t.targetDate && <span className="rounded bg-white/10 px-1.5 py-0.5">{t.targetDate}</span>}
            {(t.timeFrom || t.timeTo) && (
              <span className="rounded bg-white/10 px-1.5 py-0.5">
                {t.timeFrom || '00:00'} - {t.timeTo || '23:59'}
              </span>
            )}
            {!t.country && !t.region && !t.targetDate && !t.timeFrom && !t.timeTo && (
              <span className="text-slate-500">{isArabic ? 'عام (كل المناطق والأوقات)' : 'Global'}</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-white/10">
          <button
            type="button"
            disabled={busy}
            onClick={() => onEdit(item)}
            className="inline-flex items-center gap-1 rounded-lg border border-[#14B8A6]/35 px-2.5 py-1 text-[11px] font-bold text-[#14F5D5] hover:bg-[#14B8A6]/15 cursor-pointer"
          >
            <Pencil className="h-3 w-3" />
            <span>{isArabic ? 'تعديل' : 'Edit'}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onToggleStatus(item)}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:border-[#14B8A6] cursor-pointer"
          >
            <Power className="h-3 w-3" />
            <span>{isActive ? (isArabic ? 'إيقاف' : 'Pause') : (isArabic ? 'تفعيل' : 'Activate')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onDelete(item.id)}
            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 px-2.5 py-1 text-[11px] font-bold text-red-400 hover:bg-red-500/15 cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
            <span>{isArabic ? 'حذف' : 'Delete'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

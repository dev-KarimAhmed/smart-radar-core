'use client';

import React from 'react';
import { CheckSquare, Loader2, Square, Trash2 } from 'lucide-react';
import { PlatformAdItemCard, type PlatformAdRow } from './platform-ad-item-card';

interface PlatformAdsListSectionProps {
  activeAudience: 'rider' | 'captain';
  isArabic: boolean;
  loading: boolean;
  items: PlatformAdRow[];
  busyId: string | null;
  bulkDeleting: boolean;
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onRequestBulkDelete: (ids: string[]) => void;
  onEdit: (item: PlatformAdRow) => void;
  onToggleStatus: (item: PlatformAdRow) => void;
  onRequestSingleDelete: (item: PlatformAdRow) => void;
}

export function PlatformAdsListSection({
  activeAudience,
  isArabic,
  loading,
  items,
  busyId,
  bulkDeleting,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onRequestBulkDelete,
  onEdit,
  onToggleStatus,
  onRequestSingleDelete,
}: PlatformAdsListSectionProps) {
  const allSelected = items.length > 0 && items.every((item) => selectedIds.includes(item.id));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-black text-white">
          {activeAudience === 'captain'
            ? isArabic ? 'الإعلانات المرفوعة للكابتن' : 'Uploaded Captain Ads'
            : isArabic ? 'الإعلانات المرفوعة للمستخدم' : 'Uploaded Rider Ads'}
          <span className="ms-2 rounded-full bg-white/10 px-2 py-0.5 text-xs text-[#14F5D5]">
            {items.length}
          </span>
        </h3>

        {items.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={bulkDeleting}
              onClick={onToggleSelectAll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-[#14B8A6]/60 hover:text-white cursor-pointer"
            >
              {allSelected ? <CheckSquare className="h-3.5 w-3.5 text-[#14F5D5]" /> : <Square className="h-3.5 w-3.5" />}
              <span>{allSelected ? (isArabic ? 'إلغاء التحديد' : 'Deselect All') : (isArabic ? 'تحديد الكل' : 'Select All')}</span>
            </button>
            {selectedIds.length > 0 && (
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => onRequestBulkDelete(selectedIds)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-bold text-red-300 hover:bg-red-500/25 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{isArabic ? `حذف المحدد (${selectedIds.length})` : `Delete Selected (${selectedIds.length})`}</span>
              </button>
            )}
            <button
              type="button"
              disabled={bulkDeleting}
              onClick={() => onRequestBulkDelete(items.map((item) => item.id))}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-black text-white hover:bg-red-500 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{isArabic ? 'حذف الكل (Delete All)' : 'Delete All'}</span>
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-[#14F5D5]" />
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-2xl border border-white/10 bg-black/25 py-8 text-center text-xs text-slate-400">
          {isArabic ? 'لا توجد إعلانات مرفوعة لهذا القسم حالياً.' : 'No uploaded ads in this section yet.'}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((item) => (
            <PlatformAdItemCard
              key={item.id}
              item={item}
              isArabic={isArabic}
              busy={busyId === item.id || bulkDeleting}
              selectable={items.length > 1}
              selected={selectedIds.includes(item.id)}
              onToggleSelect={onToggleSelect}
              onEdit={onEdit}
              onToggleStatus={onToggleStatus}
              onDelete={() => onRequestSingleDelete(item)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

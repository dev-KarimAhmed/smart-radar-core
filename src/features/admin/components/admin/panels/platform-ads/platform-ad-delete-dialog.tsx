'use client';

import React from 'react';
import { Loader2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { PlatformAdRow } from './platform-ad-item-card';

interface PlatformAdDeleteDialogProps {
  direction: 'rtl' | 'ltr';
  isArabic: boolean;
  busy: boolean;
  pendingSingleAd: PlatformAdRow | null;
  pendingBulkIds: string[];
  onClose: () => void;
  onConfirmSingle: (id: string) => void;
  onConfirmBulk: (ids: string[]) => void;
}

export function PlatformAdDeleteDialog({
  direction,
  isArabic,
  busy,
  pendingSingleAd,
  pendingBulkIds,
  onClose,
  onConfirmSingle,
  onConfirmBulk,
}: PlatformAdDeleteDialogProps) {
  const isBulk = pendingBulkIds.length > 0;
  const open = Boolean(pendingSingleAd) || isBulk;

  const title = isBulk
    ? isArabic ? 'تأكيد حذف الإعلانات المحددة' : 'Confirm Bulk Ad Deletion'
    : isArabic ? 'تأكيد حذف الإعلان' : 'Confirm Ad Deletion';

  const description = isBulk
    ? isArabic
      ? `هل أنت متأكد من حذف ${pendingBulkIds.length} إعلانات؟ لا يمكن التراجع عن هذا الإجراء.`
      : `Are you sure you want to delete ${pendingBulkIds.length} ads? This action cannot be undone.`
    : isArabic
      ? `هل أنت متأكد من حذف الإعلان "${pendingSingleAd?.title || ''}"؟ لا يمكن التراجع عن هذا الإجراء.`
      : `Are you sure you want to delete "${pendingSingleAd?.title || ''}"? This action cannot be undone.`;

  return (
    <AlertDialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !busy) onClose(); }}>
      <AlertDialogContent dir={direction} className="border-white/10 bg-[#0B1220] text-white">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-slate-300">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel
            disabled={busy}
            className="border-white/15 bg-transparent text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            {isArabic ? 'إلغاء' : 'Cancel'}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              if (isBulk) onConfirmBulk(pendingBulkIds);
              else if (pendingSingleAd) onConfirmSingle(pendingSingleAd.id);
            }}
            className="bg-red-600 text-white hover:bg-red-500 cursor-pointer"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : (isArabic ? 'تأكيد الحذف' : 'Delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

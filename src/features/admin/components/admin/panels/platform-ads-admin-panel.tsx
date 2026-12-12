'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Car, Loader2, Megaphone, User } from 'lucide-react';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { useAuth } from '@/hooks/use-auth';
import { supabase } from '@/lib/supabase-client';
import { AD_CAMPAIGNS_QUERY_KEY } from '@/hooks/use-ad-campaigns';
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
import { cn } from '@/lib/utils';
import { AdUploadForm } from './platform-ads/ad-upload-form';
import { PlatformAdItemCard, type PlatformAdRow } from './platform-ads/platform-ad-item-card';

export function PlatformAdsAdminPanel() {
  const { isArabic, direction } = useDashboardLanguage();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [activeAudience, setActiveAudience] = useState<'rider' | 'captain'>('rider');
  const [items, setItems] = useState<PlatformAdRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingAd, setEditingAd] = useState<PlatformAdRow | null>(null);
  const [pendingDeleteAd, setPendingDeleteAd] = useState<PlatformAdRow | null>(null);

  const getHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    const token = data?.session?.access_token;
    return {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(user?.uid ? { 'x-admin-id': user.uid } : {}),
    };
  }, [user?.uid]);

  const fetchAds = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getHeaders();
      const res = await fetch('/api/admin/platform-ads', { headers });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setItems(Array.isArray(data.items) ? data.items : []);
      }
    } finally {
      setLoading(false);
    }
  }, [getHeaders]);

  useEffect(() => {
    void fetchAds();
  }, [fetchAds]);

  const refreshAll = async () => {
    await fetchAds();
    await queryClient.invalidateQueries({ queryKey: AD_CAMPAIGNS_QUERY_KEY });
  };

  const handleToggleStatus = async (item: PlatformAdRow) => {
    setBusyId(item.id);
    try {
      const headers = await getHeaders();
      const nextStatus = item.status === 'ACTIVE' ? 'EXPIRED' : 'ACTIVE';
      const res = await fetch('/api/admin/platform-ads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ id: item.id, status: nextStatus }),
      });
      if (res.ok) await refreshAll();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      const headers = await getHeaders();
      const res = await fetch(`/api/admin/platform-ads?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
      if (res.ok) {
        if (editingAd?.id === id) setEditingAd(null);
        await refreshAll();
      }
    } finally {
      setBusyId(null);
      setPendingDeleteAd(null);
    }
  };

  const filteredItems = items.filter((item) =>
    activeAudience === 'captain' ? Boolean(item.for_driver) : !item.for_driver,
  );

  return (
    <div dir={direction} className="space-y-6 rounded-3xl border border-white/10 bg-[#080F1D]/90 p-4 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#14B8A6]/35 bg-[#14B8A6]/15 text-[#14F5D5]">
            <Megaphone className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-black text-white">
              {isArabic ? 'إدارة ورفع الإعلانات (صور وفيديو)' : 'Platform Ads Manager (Images & Videos)'}
            </h2>
            <p className="text-xs text-slate-400">
              {isArabic
                ? 'ارفع إعلانات مخصصة للمستخدم أو الكابتن مع إمكانية تحديد المنطقة واليوم والساعات.'
                : 'Upload ads for riders or captains with optional geo & schedule targeting.'}
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-2xl border border-white/10 bg-black/40 p-1">
          <button
            type="button"
            onClick={() => {
              setActiveAudience('rider');
              setEditingAd(null);
            }}
            className={cn(
              'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-black transition cursor-pointer',
              activeAudience === 'rider'
                ? 'bg-[#14B8A6] text-[#041315]'
                : 'text-slate-300 hover:text-white',
            )}
          >
            <User className="h-4 w-4" />
            <span>{isArabic ? 'إعلانات المستخدم (الراكب)' : 'Rider Ads'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveAudience('captain');
              setEditingAd(null);
            }}
            className={cn(
              'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-black transition cursor-pointer',
              activeAudience === 'captain'
                ? 'bg-[#14B8A6] text-[#041315]'
                : 'text-slate-300 hover:text-white',
            )}
          >
            <Car className="h-4 w-4" />
            <span>{isArabic ? 'إعلانات الكابتن' : 'Captain Ads'}</span>
          </button>
        </div>
      </div>

      <AdUploadForm
        audience={activeAudience}
        isArabic={isArabic}
        editingAd={editingAd}
        onCancelEdit={() => setEditingAd(null)}
        onUploaded={refreshAll}
        getHeaders={getHeaders}
      />

      <div className="space-y-3">
        <h3 className="text-sm font-black text-white">
          {activeAudience === 'captain'
            ? isArabic ? 'الإعلانات المرفوعة للكابتن' : 'Uploaded Captain Ads'
            : isArabic ? 'الإعلانات المرفوعة للمستخدم' : 'Uploaded Rider Ads'}
          <span className="ms-2 rounded-full bg-white/10 px-2 py-0.5 text-xs text-[#14F5D5]">
            {filteredItems.length}
          </span>
        </h3>

        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-[#14F5D5]" />
          </div>
        ) : filteredItems.length === 0 ? (
          <p className="rounded-2xl border border-white/10 bg-black/25 py-8 text-center text-xs text-slate-400">
            {isArabic ? 'لا توجد إعلانات مرفوعة لهذا القسم حالياً.' : 'No uploaded ads in this section yet.'}
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {filteredItems.map((item) => (
              <PlatformAdItemCard
                key={item.id}
                item={item}
                isArabic={isArabic}
                busy={busyId === item.id}
                onEdit={(target) => {
                  setEditingAd(target);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onToggleStatus={(target) => void handleToggleStatus(target)}
                onDelete={() => setPendingDeleteAd(item)}
              />
            ))}
          </div>
        )}
      </div>

      <AlertDialog open={Boolean(pendingDeleteAd)} onOpenChange={(open) => { if (!open && !busyId) setPendingDeleteAd(null); }}>
        <AlertDialogContent dir={direction} className="border-white/10 bg-[#0B1220] text-white">
          <AlertDialogHeader>
            <AlertDialogTitle>{isArabic ? 'تأكيد حذف الإعلان' : 'Confirm Ad Deletion'}</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-300">
              {isArabic
                ? `هل أنت متأكد من حذف الإعلان "${pendingDeleteAd?.title || ''}"؟ لا يمكن التراجع عن هذا الإجراء.`
                : `Are you sure you want to delete "${pendingDeleteAd?.title || ''}"? This action cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel
              disabled={Boolean(busyId)}
              className="border-white/15 bg-transparent text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              {isArabic ? 'إلغاء' : 'Cancel'}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(busyId)}
              onClick={(e) => {
                e.preventDefault();
                if (pendingDeleteAd) void handleDelete(pendingDeleteAd.id);
              }}
              className="bg-red-600 text-white hover:bg-red-500 cursor-pointer"
            >
              {busyId ? <Loader2 className="h-4 w-4 animate-spin" /> : (isArabic ? 'تأكيد الحذف' : 'Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

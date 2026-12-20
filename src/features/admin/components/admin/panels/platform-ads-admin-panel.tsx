'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Car, Megaphone, User } from 'lucide-react';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { useAuth } from '@/hooks/use-auth';
import { supabase } from '@/lib/supabase-client';
import { AD_CAMPAIGNS_QUERY_KEY } from '@/hooks/use-ad-campaigns';
import { cn } from '@/lib/utils';
import { AdUploadForm } from './platform-ads/ad-upload-form';
import { PlatformAdDeleteDialog } from './platform-ads/platform-ad-delete-dialog';
import { type PlatformAdRow } from './platform-ads/platform-ad-item-card';
import { PlatformAdsListSection } from './platform-ads/platform-ads-list-section';

export function PlatformAdsAdminPanel() {
  const { isArabic, direction } = useDashboardLanguage();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [activeAudience, setActiveAudience] = useState<'rider' | 'captain'>('rider');
  const [items, setItems] = useState<PlatformAdRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [editingAd, setEditingAd] = useState<PlatformAdRow | null>(null);
  const [pendingDeleteAd, setPendingDeleteAd] = useState<PlatformAdRow | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pendingBulkDeleteIds, setPendingBulkDeleteIds] = useState<string[]>([]);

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
        setSelectedIds((prev) => prev.filter((itemId) => itemId !== id));
        await refreshAll();
      }
    } finally {
      setBusyId(null);
      setPendingDeleteAd(null);
    }
  };

  const handleBulkDelete = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBulkDeleting(true);
    try {
      const headers = await getHeaders();
      const res = await fetch('/api/admin/platform-ads', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ ids }),
      });
      if (res.ok) {
        if (editingAd && ids.includes(editingAd.id)) setEditingAd(null);
        setSelectedIds((prev) => prev.filter((itemId) => !ids.includes(itemId)));
        await refreshAll();
      }
    } finally {
      setBulkDeleting(false);
      setPendingBulkDeleteIds([]);
    }
  };

  const filteredItems = items.filter((item) =>
    activeAudience === 'captain' ? Boolean(item.for_driver) : !item.for_driver,
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    const allSelected = filteredItems.length > 0 && filteredItems.every((item) => selectedIds.includes(item.id));
    setSelectedIds(allSelected ? [] : filteredItems.map((item) => item.id));
  };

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
              setSelectedIds([]);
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
              setSelectedIds([]);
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

      <PlatformAdsListSection
        activeAudience={activeAudience}
        isArabic={isArabic}
        loading={loading}
        items={filteredItems}
        busyId={busyId}
        bulkDeleting={bulkDeleting}
        selectedIds={selectedIds}
        onToggleSelect={toggleSelect}
        onToggleSelectAll={toggleSelectAll}
        onRequestBulkDelete={setPendingBulkDeleteIds}
        onEdit={(target) => {
          setEditingAd(target);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onToggleStatus={(target) => void handleToggleStatus(target)}
        onRequestSingleDelete={setPendingDeleteAd}
      />

      <PlatformAdDeleteDialog
        direction={direction}
        isArabic={isArabic}
        busy={Boolean(busyId) || bulkDeleting}
        pendingSingleAd={pendingDeleteAd}
        pendingBulkIds={pendingBulkDeleteIds}
        onClose={() => {
          setPendingDeleteAd(null);
          setPendingBulkDeleteIds([]);
        }}
        onConfirmSingle={(id) => void handleDelete(id)}
        onConfirmBulk={(ids) => void handleBulkDelete(ids)}
      />
    </div>
  );
}

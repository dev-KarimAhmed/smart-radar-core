'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Gauge, Loader2, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { adminFetch } from '../../../lib/admin-api-client';

export function AiDailyLimitsCard() {
  const { isArabic } = useDashboardLanguage();
  const { toast } = useToast();
  const { user } = useAuth();
  const adminId = user?.uid;

  const [riderDailyLimit, setRiderDailyLimit] = useState('30');
  const [captainDailyLimit, setCaptainDailyLimit] = useState('30');
  const [adminDailyLimit, setAdminDailyLimit] = useState('150');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadLimits = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/ai-limits', undefined, adminId);
      const data = await res.json().catch(() => null);
      if (res.ok && data?.limits) {
        setRiderDailyLimit(String(data.limits.riderDailyLimit ?? 30));
        setCaptainDailyLimit(String(data.limits.captainDailyLimit ?? 30));
        setAdminDailyLimit(String(data.limits.adminDailyLimit ?? 150));
      }
    } finally {
      setLoading(false);
    }
  }, [adminId]);

  useEffect(() => {
    void loadLimits();
  }, [loadLimits]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await adminFetch(
        '/api/admin/ai-limits',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            riderDailyLimit: Number(riderDailyLimit),
            captainDailyLimit: Number(captainDailyLimit),
            adminDailyLimit: Number(adminDailyLimit),
          }),
        },
        adminId,
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        toast({
          variant: 'destructive',
          title: isArabic ? 'تعذر حفظ الحدود' : 'Failed to save limits',
          description: data?.error || undefined,
        });
        return;
      }
      toast({
        title: isArabic ? 'تم تحديث حدود الـ AI اليومية' : 'AI daily limits updated',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      className="rounded-2xl border border-[#14B8A6]/25 bg-[#040814]/80 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-[#14F5D5]" />
          <div>
            <h3 className="text-xs sm:text-sm font-black text-white">
              {isArabic ? 'حدود الأسئلة اليومية للمساعد الذكي (AI)' : 'Smart Assistant (AI) Daily Question Limits'}
            </h3>
            <p className="text-[11px] text-slate-400">
              {isArabic
                ? 'حدّد عدد الأسئلة المتاحة يومياً لكل فئة (الحد في الدقيقة ثابت لحماية النظام: 8 للراكب والكابتن، 20 للأدمن).'
                : 'Set daily question quotas per role (per-minute burst limits are fixed: 8/min rider & captain, 20/min admin).'}
            </p>
          </div>
        </div>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-[#14F5D5]" />}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          <span>{isArabic ? 'الراكب (المستخدم) / يوم' : 'Rider / day'}</span>
          <input
            type="number"
            min={1}
            max={5000}
            value={riderDailyLimit}
            onChange={(e) => setRiderDailyLimit(e.target.value)}
            className="h-10 rounded-xl border border-white/15 bg-black/40 px-3 text-xs font-black text-white focus:border-[#14B8A6] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          <span>{isArabic ? 'الكابتن / يوم' : 'Captain / day'}</span>
          <input
            type="number"
            min={1}
            max={5000}
            value={captainDailyLimit}
            onChange={(e) => setCaptainDailyLimit(e.target.value)}
            className="h-10 rounded-xl border border-white/15 bg-black/40 px-3 text-xs font-black text-white focus:border-[#14B8A6] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          <span>{isArabic ? 'الأدمن / يوم' : 'Admin / day'}</span>
          <input
            type="number"
            min={1}
            max={5000}
            value={adminDailyLimit}
            onChange={(e) => setAdminDailyLimit(e.target.value)}
            className="h-10 rounded-xl border border-white/15 bg-black/40 px-3 text-xs font-black text-white focus:border-[#14B8A6] focus:outline-none"
          />
        </label>
      </div>

      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={saving || loading}
          className="h-9 rounded-xl bg-[#14B8A6] px-4 text-xs font-black text-[#041315] hover:bg-[#2DD4BF] cursor-pointer"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1.5" /> : <Save className="h-3.5 w-3.5 me-1.5" />}
          {isArabic ? 'حفظ الحدود اليومية' : 'Save Daily Limits'}
        </Button>
      </div>
    </form>
  );
}

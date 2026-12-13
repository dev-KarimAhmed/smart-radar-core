'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { HelpCircle, Plus, Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { adminFetch } from '../../../lib/admin-api-client';
import {
  QUICK_FAQ_SCOPES_BY_ROLE, type QuickFaqItem, type QuickFaqRole, type QuickFaqScope, type UpdateQuickFaqInput,
} from '@/features/quick-faq/types';
import { QuickFaqAdminItemRow } from './quick-faq-admin-item-row';
import { QuickFaqRoleSelect } from './quick-faq-role-select';
import { AiKnowledgeUploadCard } from './ai-knowledge-upload-card';
import { AiDailyLimitsCard } from './ai-daily-limits-card';

export function QuickFaqAdminPanel() {
  const { isArabic } = useDashboardLanguage();
  const { toast } = useToast();
  const { user } = useAuth();
  const adminId = user?.uid;

  const [role, setRole] = useState<QuickFaqRole>('rider');
  const [scope, setScope] = useState<QuickFaqScope>('general');
  const [items, setItems] = useState<QuickFaqItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [questionAr, setQuestionAr] = useState('');
  const [answerAr, setAnswerAr] = useState('');
  const [questionEn, setQuestionEn] = useState('');
  const [answerEn, setAnswerEn] = useState('');

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch(`/api/admin/quick-faq?role=${role}&scope=${scope}`, undefined, adminId);
      const data = await res.json();
      if (res.ok && Array.isArray(data?.items)) {
        setItems(data.items);
      } else {
        setItems([]);
        toast({
          variant: 'destructive',
          title: isArabic ? 'تعذر تحميل الأسئلة' : 'Failed to load FAQs',
          description: data?.error || undefined,
        });
      }
    } catch {
      toast({ variant: 'destructive', title: isArabic ? 'تعذر تحميل الأسئلة' : 'Failed to load FAQs' });
    } finally {
      setLoading(false);
    }
  }, [role, scope, toast, isArabic, adminId]);

  useEffect(() => { void loadItems(); }, [loadItems]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionAr.trim() || !answerAr.trim()) return;
    setSaving(true);
    try {
      const res = await adminFetch('/api/admin/quick-faq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, scope, questionAr, answerAr, questionEn, answerEn, sortOrder: items.length + 1 }),
      }, adminId);
      if (res.ok) {
        setQuestionAr('');
        setAnswerAr('');
        setQuestionEn('');
        setAnswerEn('');
        toast({ title: isArabic ? 'تمت إضافة السؤال بنجاح' : 'FAQ item added' });
        await loadItems();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (item: QuickFaqItem) => {
    const res = await adminFetch('/api/admin/quick-faq', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, isActive: !item.isActive }),
    }, adminId);
    if (res.ok) await loadItems();
  };

  const handleUpdate = async (id: string, input: UpdateQuickFaqInput): Promise<boolean> => {
    const res = await adminFetch('/api/admin/quick-faq', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...input }),
    }, adminId);
    if (res.ok) {
      toast({ title: isArabic ? 'تم تحديث السؤال بنجاح' : 'FAQ item updated' });
      await loadItems();
      return true;
    }
    toast({ variant: 'destructive', title: isArabic ? 'تعذر تحديث السؤال' : 'Failed to update FAQ' });
    return false;
  };

  const handleDelete = async (id: string) => {
    const res = await adminFetch(`/api/admin/quick-faq?id=${encodeURIComponent(id)}`, { method: 'DELETE' }, adminId);
    if (res.ok) {
      toast({ title: isArabic ? 'تم حذف السؤال' : 'FAQ item deleted' });
      await loadItems();
    }
  };

  const handleRoleChange = (nextRole: QuickFaqRole) => {
    setRole(nextRole);
    const allowed = QUICK_FAQ_SCOPES_BY_ROLE[nextRole].map((s) => s.value);
    if (!allowed.includes(scope)) setScope(allowed[0] || 'general');
  };

  return (
    <Card dir={isArabic ? 'rtl' : 'ltr'} className="rounded-3xl border border-[#14B8A6]/25 bg-[#0B0F19]/90 text-white shadow-2xl">
      <CardHeader className="p-5 pb-3 border-b border-white/10">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#14B8A6]/30 bg-[#14B8A6]/15 text-[#14F5D5]">
            <HelpCircle className="h-5 w-5" />
          </div>
          <div className="text-start">
            <CardTitle className="text-base font-black text-white">
              {isArabic ? 'بوابة المستشار الذكي' : 'Smart Advisor Portal'}
            </CardTitle>
            <CardDescription className="text-xs text-slate-400">
              {isArabic
                ? 'إدارة قاعدة معرفة الذكاء الاصطناعي والأسئلة السريعة الثابتة.'
                : 'Manage AI knowledge base PDFs and static Quick FAQ items.'}
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-5 space-y-6">
        <AiKnowledgeUploadCard isArabic={isArabic} adminId={adminId} />
        <AiDailyLimitsCard />

        <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
            <h3 className="text-xs sm:text-sm font-black text-white">
              {isArabic ? 'الأسئلة السريعة الثابتة' : 'Static Quick FAQs'}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <QuickFaqRoleSelect value={role} onChange={handleRoleChange} isArabic={isArabic} />
              <div className="flex flex-wrap rounded-xl border border-white/10 bg-black/30 p-1 gap-1">
                {QUICK_FAQ_SCOPES_BY_ROLE[role].map((sc) => (
                  <button
                    key={sc.value}
                    type="button"
                    onClick={() => setScope(sc.value)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      scope === sc.value ? 'bg-[#14B8A6] text-[#06111f]' : 'text-slate-300'
                    }`}
                  >
                    {isArabic ? sc.labelAr : sc.labelEn}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <form onSubmit={handleCreate} className="space-y-3 rounded-2xl border border-white/10 bg-black/25 p-4">
          <div className="grid gap-3 md:grid-cols-2">
            <input
              type="text"
              required
              value={questionAr}
              onChange={(e) => setQuestionAr(e.target.value)}
              placeholder={isArabic ? 'السؤال بالعربية الفصحى *' : 'Question (Arabic) *'}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2.5 text-xs text-white"
            />
            <input
              type="text"
              value={questionEn}
              onChange={(e) => setQuestionEn(e.target.value)}
              placeholder={isArabic ? 'السؤال بالإنجليزية (اختياري)' : 'Question (English)'}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2.5 text-xs text-white"
            />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <textarea
              required
              rows={3}
              value={answerAr}
              onChange={(e) => setAnswerAr(e.target.value)}
              placeholder={isArabic ? 'الإجابة بالعربية الفصحى *' : 'Answer (Arabic) *'}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2.5 text-xs text-white"
            />
            <textarea
              rows={3}
              value={answerEn}
              onChange={(e) => setAnswerEn(e.target.value)}
              placeholder={isArabic ? 'الإجابة بالإنجليزية (اختياري)' : 'Answer (English)'}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2.5 text-xs text-white"
            />
          </div>
          <Button
            type="submit"
            disabled={saving}
            className="gap-2 rounded-xl bg-[#14B8A6] text-[#06111f] font-black hover:bg-[#2DD4BF] cursor-pointer"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            <span>{isArabic ? 'إضافة السؤال للقائمة' : 'Add Quick FAQ'}</span>
          </Button>
        </form>

        <div className="space-y-2.5">
          <div className="text-xs font-bold text-slate-400">
            {isArabic ? `الأسئلة المسجلة (${items.length})` : `Saved Items (${items.length})`}
          </div>
          {loading ? (
            <div className="py-8 text-center text-xs text-slate-400">
              {isArabic ? 'جاري التحميل...' : 'Loading...'}
            </div>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {items.map((item) => (
                <QuickFaqAdminItemRow
                  key={item.id}
                  item={item}
                  isArabic={isArabic}
                  onToggleActive={handleToggleActive}
                  onUpdate={handleUpdate}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          )}
        </div>
        </div>
      </CardContent>
    </Card>
  );
}

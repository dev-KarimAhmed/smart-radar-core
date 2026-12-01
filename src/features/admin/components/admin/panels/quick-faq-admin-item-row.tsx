'use client';

import React, { useState } from 'react';
import { Check, Pencil, Trash2, X, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { QuickFaqItem, UpdateQuickFaqInput } from '@/features/quick-faq/types';

interface QuickFaqAdminItemRowProps {
  item: QuickFaqItem;
  isArabic: boolean;
  onToggleActive: (item: QuickFaqItem) => Promise<void>;
  onUpdate: (id: string, input: UpdateQuickFaqInput) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
}

export function QuickFaqAdminItemRow({
  item,
  isArabic,
  onToggleActive,
  onUpdate,
  onDelete,
}: QuickFaqAdminItemRowProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [questionAr, setQuestionAr] = useState(item.questionAr);
  const [questionEn, setQuestionEn] = useState(item.questionEn || '');
  const [answerAr, setAnswerAr] = useState(item.answerAr);
  const [answerEn, setAnswerEn] = useState(item.answerEn || '');

  const startEdit = () => {
    setQuestionAr(item.questionAr);
    setQuestionEn(item.questionEn || '');
    setAnswerAr(item.answerAr);
    setAnswerEn(item.answerEn || '');
    setEditing(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionAr.trim() || !answerAr.trim()) return;
    setSaving(true);
    try {
      const ok = await onUpdate(item.id, {
        questionAr: questionAr.trim(),
        questionEn: questionEn.trim(),
        answerAr: answerAr.trim(),
        answerEn: answerEn.trim(),
      });
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form
        onSubmit={handleSave}
        dir={isArabic ? 'rtl' : 'ltr'}
        className="rounded-2xl border border-[#14B8A6]/40 bg-black/50 p-3.5 space-y-2.5"
      >
        <div className="grid gap-2 md:grid-cols-2">
          <input
            type="text"
            required
            dir="rtl"
            value={questionAr}
            onChange={(e) => setQuestionAr(e.target.value)}
            placeholder={isArabic ? 'السؤال بالعربية الفصحى *' : 'Question (Arabic) *'}
            className="w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white text-start"
          />
          <input
            type="text"
            dir="ltr"
            value={questionEn}
            onChange={(e) => setQuestionEn(e.target.value)}
            placeholder={isArabic ? 'السؤال بالإنجليزية (اختياري)' : 'Question (English)'}
            className="w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white text-start"
          />
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          <textarea
            required
            rows={3}
            dir="rtl"
            value={answerAr}
            onChange={(e) => setAnswerAr(e.target.value)}
            placeholder={isArabic ? 'الإجابة بالعربية الفصحى *' : 'Answer (Arabic) *'}
            className="w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white text-start"
          />
          <textarea
            rows={3}
            dir="ltr"
            value={answerEn}
            onChange={(e) => setAnswerEn(e.target.value)}
            placeholder={isArabic ? 'الإجابة بالإنجليزية (اختياري)' : 'Answer (English)'}
            className="w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white text-start"
          />
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setEditing(false)}
            className="h-8 gap-1 rounded-lg text-xs text-slate-300 hover:bg-white/10 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
            <span>{isArabic ? 'إلغاء' : 'Cancel'}</span>
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={saving}
            className="h-8 gap-1 rounded-lg bg-[#14B8A6] px-3 text-xs font-black text-[#06111f] hover:bg-[#2DD4BF] cursor-pointer"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            <span>{isArabic ? 'حفظ التعديل' : 'Save'}</span>
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div dir={isArabic ? 'rtl' : 'ltr'} className="rounded-2xl border border-white/10 bg-black/30 p-3.5 space-y-1.5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs sm:text-sm font-black text-white text-start">{item.questionAr}</p>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void onToggleActive(item)}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold cursor-pointer ${
              item.isActive ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-700/40 text-slate-400'
            }`}
          >
            <Check className="h-3 w-3" />
            <span>{item.isActive ? (isArabic ? 'مفعّل' : 'Active') : (isArabic ? 'مخفي' : 'Hidden')}</span>
          </button>
          <button
            type="button"
            onClick={startEdit}
            className="rounded-lg p-1.5 text-sky-400 hover:bg-sky-500/15 cursor-pointer"
            title={isArabic ? 'تعديل' : 'Edit'}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void onDelete(item.id)}
            className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
            title={isArabic ? 'حذف' : 'Delete'}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <p className="text-xs text-slate-300 whitespace-pre-line line-clamp-3 text-start">{item.answerAr}</p>
    </div>
  );
}

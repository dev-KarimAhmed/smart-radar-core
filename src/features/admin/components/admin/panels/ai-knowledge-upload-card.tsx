'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { FileUp, FileText, Loader2, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { adminFetch } from '../../../lib/admin-api-client';

interface UploadRecord {
  id: string;
  filename: string;
  sector: string;
  pages_parsed: number;
  chunks_indexed: number;
  created_at: string;
}

interface AiKnowledgeUploadCardProps {
  isArabic: boolean;
  adminId?: string;
}

export function AiKnowledgeUploadCard({ isArabic, adminId }: AiKnowledgeUploadCardProps) {
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [sector, setSector] = useState<'auto' | 'general' | 'rider' | 'captain'>('auto');
  const [uploading, setUploading] = useState(false);
  const [uploads, setUploads] = useState<UploadRecord[]>([]);

  const loadUploads = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/ai-knowledge/upload', undefined, adminId);
      const data = await res.json();
      if (res.ok && Array.isArray(data?.uploads)) {
        setUploads(data.uploads);
      }
    } catch {}
  }, [adminId]);

  useEffect(() => {
    void loadUploads();
  }, [loadUploads]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('sector', sector);

      const res = await adminFetch(
        '/api/admin/ai-knowledge/upload',
        { method: 'POST', body: formData },
        adminId,
      );
      const data = await res.json();
      if (!res.ok) {
        toast({
          variant: 'destructive',
          title: isArabic ? 'تعذر رفع ملف الـ PDF' : 'PDF upload failed',
          description: data?.error || undefined,
        });
        return;
      }

      toast({
        title: isArabic ? 'تم تحديث قاعدة المعرفة بنجاح' : 'Knowledge base updated',
        description: isArabic
          ? `تمت فهرسة ${data.chunks_indexed} مقطعاً من ${data.pages_parsed} صفحة.`
          : `Indexed ${data.chunks_indexed} chunks from ${data.pages_parsed} pages.`,
      });
      setFile(null);
      await loadUploads();
    } finally {
      setUploading(false);
    }
  };

  return (
    <div dir={isArabic ? 'rtl' : 'ltr'} className="rounded-2xl border border-[#14B8A6]/30 bg-[#14B8A6]/5 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-start">
          <FileText className="h-4 w-4 text-[#14F5D5] shrink-0" />
          <div>
            <h3 className="text-xs sm:text-sm font-black text-white">
              {isArabic ? 'قاعدة معرفة الذكاء الاصطناعي (ملف PDF البيزنس)' : 'AI Knowledge Base (Business PDF)'}
            </h3>
            <p className="text-[11px] text-slate-400">
              {isArabic
                ? 'ارفع ملف الـ PDF الخاص بالبيزنس ليقرأ منه المساعد الذكي (Radar RAG System) مباشرة.'
                : 'Upload the business PDF so the Smart Assistant answers directly from it.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1 rounded-xl border border-white/10 bg-black/30 p-1">
          {(['auto', 'general', 'rider', 'captain'] as const).map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setSector(sec)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                sector === sec ? 'bg-[#14B8A6] text-[#06111f]' : 'text-slate-300'
              }`}
            >
              {sec === 'auto'
                ? isArabic ? 'تلقائي' : 'Auto'
                : sec === 'general'
                  ? isArabic ? 'عام' : 'General'
                  : sec === 'rider'
                    ? isArabic ? 'الراكب' : 'Rider'
                    : isArabic ? 'الكابتن' : 'Captain'}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleUpload} className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          accept=".pdf,application/pdf"
          onChange={(e) => setFile(e.target.files?.[0] || null)}
          className="flex-1 min-w-[200px] rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-slate-200 file:me-3 file:rounded-lg file:border-0 file:bg-[#14B8A6]/20 file:px-3 file:py-1 file:text-xs file:font-bold file:text-[#14F5D5] cursor-pointer"
        />
        <Button
          type="submit"
          disabled={!file || uploading}
          className="gap-2 rounded-xl bg-[#14B8A6] text-[#06111f] font-black hover:bg-[#2DD4BF] cursor-pointer"
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
          <span>{isArabic ? 'رفع وفهرسة الـ PDF' : 'Upload & Index PDF'}</span>
        </Button>
      </form>

      {uploads.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <p className="text-[11px] font-bold text-slate-400">
            {isArabic ? 'آخر الملفات المرفوعة:' : 'Recent uploads:'}
          </p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {uploads.slice(0, 4).map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-[11px]"
              >
                <span className="flex items-center gap-1.5 truncate font-bold text-slate-200">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate">{u.filename}</span>
                </span>
                <span className="shrink-0 text-slate-400">
                  {u.chunks_indexed} {isArabic ? 'مقطع' : 'chunks'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

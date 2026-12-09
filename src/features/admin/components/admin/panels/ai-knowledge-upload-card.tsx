'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { FileUp, FileText, Loader2, CheckCircle2, Trash2 } from 'lucide-react';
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
  const [sector, setSector] = useState<'general' | 'rider' | 'captain'>('general');
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploads, setUploads] = useState<UploadRecord[]>([]);

  const loadUploads = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/ai-knowledge/upload', undefined, adminId);
      const data = await res.json();
      if (res.ok && Array.isArray(data?.uploads)) setUploads(data.uploads);
    } catch {}
  }, [adminId]);

  useEffect(() => { void loadUploads(); }, [loadUploads]);

  const activeSectorUpload = uploads.find((u) => u.sector === sector) || null;

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || activeSectorUpload) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('sector', sector);

      const res = await adminFetch('/api/admin/ai-knowledge/upload', { method: 'POST', body: formData }, adminId);
      const data = await res.json();
      if (!res.ok) {
        toast({ variant: 'destructive', title: isArabic ? 'تعذر رفع ملف الـ PDF' : 'PDF upload failed', description: data?.error });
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

  const handleDelete = async () => {
    if (!activeSectorUpload || deleting) return;
    setDeleting(true);
    try {
      const res = await adminFetch(
        `/api/admin/ai-knowledge/upload?sector=${encodeURIComponent(sector)}`,
        { method: 'DELETE' },
        adminId,
      );
      const data = await res.json();
      if (!res.ok) {
        toast({ variant: 'destructive', title: isArabic ? 'تعذر حذف الملف' : 'Delete failed', description: data?.error });
        return;
      }
      toast({ title: isArabic ? 'تم حذف ملف القسم من قاعدة المعرفة' : 'Sector PDF deleted' });
      await loadUploads();
    } finally {
      setDeleting(false);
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
                ? 'ملف PDF واحد لكل قسم (عام / الراكب / الكابتن). يجب حذف الملف الحالي قبل رفع بديل.'
                : 'One PDF per section (General / Rider / Captain). Delete the current file to replace it.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1 rounded-xl border border-white/10 bg-black/30 p-1">
          {(['general', 'rider', 'captain'] as const).map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => { setSector(sec); setFile(null); }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                sector === sec ? 'bg-[#14B8A6] text-[#06111f]' : 'text-slate-300'
              }`}
            >
              {sec === 'general' ? (isArabic ? 'عام' : 'General') : sec === 'rider' ? (isArabic ? 'الراكب' : 'Rider') : isArabic ? 'الكابتن' : 'Captain'}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleUpload} className="flex flex-wrap items-center gap-3">
        <label
          className={`flex flex-1 min-w-[200px] items-center gap-3 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-slate-200 ${
            activeSectorUpload || uploading ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:border-[#14B8A6]/40'
          }`}
        >
          <span className="shrink-0 rounded-lg bg-[#14B8A6]/20 px-3 py-1 text-xs font-bold text-[#14F5D5]">
            {isArabic ? 'اختر ملف' : 'Choose file'}
          </span>
          <span className="truncate text-slate-300">
            {file ? file.name : isArabic ? 'لم يتم اختيار ملف' : 'No file chosen'}
          </span>
          <input
            type="file"
            accept=".pdf,application/pdf"
            disabled={Boolean(activeSectorUpload) || uploading}
            onChange={(e) => setFile(e.target.files?.[0] || null)}
            className="hidden"
          />
        </label>
        <Button
          type="submit"
          disabled={!file || uploading || Boolean(activeSectorUpload)}
          className="gap-2 rounded-xl bg-[#14B8A6] text-[#06111f] font-black hover:bg-[#2DD4BF] cursor-pointer"
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
          <span>{isArabic ? 'رفع وفهرسة الـ PDF' : 'Upload & Index PDF'}</span>
        </Button>
      </form>

      {activeSectorUpload ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-black/35 px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="truncate font-bold text-white">{activeSectorUpload.filename}</span>
            <span className="text-[11px] text-slate-400 shrink-0">
              ({activeSectorUpload.pages_parsed} {isArabic ? 'صفحة' : 'pages'} · {activeSectorUpload.chunks_indexed} {isArabic ? 'مقطع' : 'chunks'})
            </span>
          </div>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={deleting}
            onClick={() => void handleDelete()}
            className="h-8 gap-1.5 rounded-lg text-xs font-bold cursor-pointer"
          >
            {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            <span>{isArabic ? 'حذف الملف' : 'Delete PDF'}</span>
          </Button>
        </div>
      ) : (
        <p className="text-[11px] text-slate-400">
          {isArabic ? 'لا يوجد ملف PDF مرفوع لهذا القسم حالياً.' : 'No PDF uploaded for this section yet.'}
        </p>
      )}
    </div>
  );
}

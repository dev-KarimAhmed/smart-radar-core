'use client';

import React, { useEffect, useState } from 'react';
import { Loader2, Save, Upload, X } from 'lucide-react';
import {
  AD_MAX_IMAGE_MB,
  AD_MAX_VIDEO_MB,
  AD_RECOMMENDED_HEIGHT,
  AD_RECOMMENDED_WIDTH,
  validateAdMediaFile,
  validateAdSchedule,
} from '@/features/ads/services/ad-targeting';
import { AdTargetingFields } from './ad-targeting-fields';
import { AdMediaPreview } from './ad-media-preview';
import { AdBilingualFields } from './ad-bilingual-fields';
import { AdLinksAndFavoriteFields } from './ad-links-and-favorite-fields';
import {
  EMPTY_AD_EXTRA_FIELDS,
  submitPlatformAdForm,
  type AdExtraFieldsState,
} from './ad-upload-submit';
import type { PlatformAdRow } from './platform-ad-item-card';

interface AdUploadFormProps {
  audience: 'rider' | 'captain';
  isArabic: boolean;
  editingAd?: PlatformAdRow | null;
  onCancelEdit?: () => void;
  onUploaded: () => Promise<void>;
  getHeaders: () => Promise<Record<string, string>>;
}

export function AdUploadForm({
  audience,
  isArabic,
  editingAd = null,
  onCancelEdit,
  onUploaded,
  getHeaders,
}: AdUploadFormProps) {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isVideoPreview, setIsVideoPreview] = useState(false);
  const [title, setTitle] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [descriptionAr, setDescriptionAr] = useState('');
  const [descriptionEn, setDescriptionEn] = useState('');
  const [country, setCountry] = useState('');
  const [region, setRegion] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo] = useState('');
  const [extra, setExtra] = useState<AdExtraFieldsState>(EMPTY_AD_EXTRA_FIELDS);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setErrorMsg(null); setSuccessMsg(null); setFile(null);
    setTitle(editingAd?.title || ''); setTitleEn(editingAd?.targeting?.titleEn || '');
    setDescriptionAr(editingAd?.targeting?.descriptionAr || ''); setDescriptionEn(editingAd?.targeting?.descriptionEn || '');
    setCountry(editingAd?.targeting?.country || ''); setRegion(editingAd?.targeting?.region || '');
    setTargetDate(editingAd?.targeting?.targetDate || ''); setTimeFrom(editingAd?.targeting?.timeFrom || '');
    setTimeTo(editingAd?.targeting?.timeTo || ''); setPreviewUrl(editingAd?.media_url || null);
    setIsVideoPreview(Boolean(editingAd?.is_video));
    setExtra({
      adLink: editingAd?.targeting?.adLink || '',
      facebookUrl: editingAd?.targeting?.facebookUrl || '',
      instagramUrl: editingAd?.targeting?.instagramUrl || '',
      whatsapp: editingAd?.targeting?.whatsapp || '',
      email: editingAd?.targeting?.email || '',
      favoriteDays: editingAd?.targeting?.favoriteDays ? String(editingAd.targeting.favoriteDays) : '',
    });
  }, [editingAd]);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const picked = e.target.files?.[0] || null;
    if (!picked) return;

    const check = validateAdMediaFile(picked, isArabic);
    if (!check.ok) {
      setErrorMsg(check.error);
      e.target.value = '';
      return;
    }

    if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    setFile(picked);
    setIsVideoPreview(check.isVideo);
    setPreviewUrl(URL.createObjectURL(picked));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!editingAd && !file) {
      setErrorMsg(isArabic ? 'يرجى اختيار صورة أو فيديو أولاً.' : 'Please select an image or video.');
      return;
    }

    const scheduleCheck = validateAdSchedule(
      { targetDate, timeFrom, timeTo },
      isArabic,
      new Date(),
      editingAd ? (editingAd.targeting || {}) : undefined,
    );
    if (!scheduleCheck.ok) {
      setErrorMsg(scheduleCheck.error);
      return;
    }

    setSubmitting(true);
    try {
      const headers = await getHeaders();
      const result = await submitPlatformAdForm({
        editingAd, audience, file, title, titleEn, descriptionAr, descriptionEn,
        country, region, targetDate, timeFrom, timeTo, extra, isArabic, headers,
      });
      if (!result.ok) { setErrorMsg(result.error); return; }
      if (result.didResetMedia) {
        setFile(null);
        if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
        setPreviewUrl(null);
        setTitle(''); setTitleEn(''); setDescriptionAr(''); setDescriptionEn('');
        setCountry(''); setRegion(''); setTargetDate(''); setTimeFrom(''); setTimeTo('');
        setExtra(EMPTY_AD_EXTRA_FIELDS);
      }
      if (editingAd) onCancelEdit?.();
      setSuccessMsg(result.message);
      await onUploaded();
    } catch {
      setErrorMsg(isArabic ? 'حدث خطأ أثناء الاتصال بالخادم.' : 'Network error.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="grid gap-5 lg:grid-cols-[1fr_220px] rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
      <div className="space-y-4">
        <div className="rounded-xl border border-[#14B8A6]/30 bg-[#14B8A6]/10 p-3 text-xs leading-relaxed text-slate-200 space-y-1">
          <p className="font-bold text-[#14F5D5]">
            {isArabic
              ? `الحد الأقصى: الصورة ${AD_MAX_IMAGE_MB} ميجابايت | الفيديو ${AD_MAX_VIDEO_MB} ميجابايت (MP4 / WEBM)`
              : `Max size: Image ${AD_MAX_IMAGE_MB} MB | Video ${AD_MAX_VIDEO_MB} MB (MP4 / WEBM)`}
          </p>
          <p className="text-[11px] text-slate-300">
            {isArabic
              ? `المقاس المثالي: ${AD_RECOMMENDED_WIDTH} × ${AD_RECOMMENDED_HEIGHT} بكسل (نسبة 3:4 عمودية) ليظهر كاملاً وواضحاً، وأي مقاس آخر يتم ضبطه تلقائياً ليملأ البطاقة بالكامل.`
              : `Recommended size: ${AD_RECOMMENDED_WIDTH} × ${AD_RECOMMENDED_HEIGHT} px (3:4 portrait). Other sizes auto-fill the card cleanly.`}
          </p>
        </div>

        <div className="flex flex-col gap-1.5 text-xs font-bold text-slate-200">
          <span>
            {editingAd
              ? isArabic ? 'تغيير ملف الإعلان (اختياري)' : 'Replace Ad Media (optional)'
              : isArabic ? 'رفع ملف الإعلان (صورة أو فيديو) *' : 'Upload Ad Media (Image or Video) *'}
          </span>
          <label className="flex items-center justify-between gap-3 rounded-xl border border-white/15 bg-black/40 p-2 cursor-pointer hover:border-[#14B8A6]/60 transition">
            <span className="rounded-lg bg-[#14B8A6] px-3.5 py-1.5 text-xs font-black text-[#041315] hover:bg-[#2DD4BF] shrink-0">
              {isArabic ? 'اختر ملفاً' : 'Choose file'}
            </span>
            <span className="truncate text-xs font-normal text-slate-300 flex-1 text-start">
              {file
                ? file.name
                : editingAd
                  ? isArabic ? 'سيتم الاحتفاظ بالملف الحالي' : 'Keeping current media'
                  : isArabic ? 'لم يتم اختيار ملف' : 'No file selected'}
            </span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>
        </div>

        <AdBilingualFields
          isArabic={isArabic}
          title={title}
          titleEn={titleEn}
          descriptionAr={descriptionAr}
          descriptionEn={descriptionEn}
          onTitleChange={setTitle}
          onTitleEnChange={setTitleEn}
          onDescriptionArChange={setDescriptionAr}
          onDescriptionEnChange={setDescriptionEn}
        />

        <AdTargetingFields
          isArabic={isArabic}
          country={country}
          region={region}
          targetDate={targetDate}
          timeFrom={timeFrom}
          timeTo={timeTo}
          onCountryChange={setCountry}
          onRegionChange={setRegion}
          onDateChange={setTargetDate}
          onTimeFromChange={setTimeFrom}
          onTimeToChange={setTimeTo}
        />

        <AdLinksAndFavoriteFields isArabic={isArabic} extra={extra} onChange={setExtra} />

        {errorMsg && <p className="text-xs font-bold text-red-400">{errorMsg}</p>}
        {successMsg && <p className="text-xs font-bold text-[#14F5D5]">{successMsg}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={submitting || (!editingAd && !file)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#14B8A6] px-5 py-2.5 text-xs font-black text-[#041315] transition hover:bg-[#2DD4BF] disabled:opacity-50 cursor-pointer"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : editingAd ? <Save className="h-4 w-4" /> : <Upload className="h-4 w-4" />}
            <span>
              {editingAd
                ? isArabic ? 'حفظ التعديلات' : 'Save Changes'
                : isArabic ? 'رفع ونشر الإعلان' : 'Upload & Publish Ad'}
            </span>
          </button>

          {editingAd && onCancelEdit && (
            <button
              type="button"
              onClick={onCancelEdit}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2.5 text-xs font-bold text-slate-300 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
              <span>{isArabic ? 'إلغاء التعديل' : 'Cancel'}</span>
            </button>
          )}
        </div>
      </div>

      <AdMediaPreview previewUrl={previewUrl} isVideoPreview={isVideoPreview} isArabic={isArabic} />
    </form>
  );
}

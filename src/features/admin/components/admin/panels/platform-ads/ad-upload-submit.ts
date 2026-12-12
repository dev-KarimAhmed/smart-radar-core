import type { PlatformAdRow } from './platform-ad-item-card';

export async function submitPlatformAdForm(params: {
  editingAd: PlatformAdRow | null;
  audience: 'rider' | 'captain';
  file: File | null;
  title: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  country: string;
  region: string;
  targetDate: string;
  timeFrom: string;
  timeTo: string;
  isArabic: boolean;
  headers: Record<string, string>;
}): Promise<{ ok: true; message: string; didResetMedia: boolean } | { ok: false; error: string }> {
  const {
    editingAd,
    audience,
    file,
    title,
    titleEn,
    descriptionAr,
    descriptionEn,
    country,
    region,
    targetDate,
    timeFrom,
    timeTo,
    isArabic,
    headers,
  } = params;

  if (editingAd && !file) {
    const res = await fetch('/api/admin/platform-ads', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        id: editingAd.id,
        title,
        targeting: { country, region, targetDate, timeFrom, timeTo, titleEn, descriptionAr, descriptionEn },
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      return { ok: false, error: data?.error || (isArabic ? 'تعذر تحديث الإعلان.' : 'Update failed.') };
    }
    return {
      ok: true,
      message: isArabic ? 'تم تحديث بيانات الإعلان بنجاح.' : 'Ad updated successfully.',
      didResetMedia: false,
    };
  }

  const formData = new FormData();
  if (file) formData.append('file', file);
  formData.append('audience', editingAd ? editingAd.audience : audience);
  if (title.trim()) formData.append('title', title.trim());
  if (titleEn.trim()) formData.append('titleEn', titleEn.trim());
  if (descriptionAr.trim()) formData.append('descriptionAr', descriptionAr.trim());
  if (descriptionEn.trim()) formData.append('descriptionEn', descriptionEn.trim());
  if (country.trim()) formData.append('country', country.trim());
  if (region.trim()) formData.append('region', region.trim());
  if (targetDate.trim()) formData.append('targetDate', targetDate.trim());
  if (timeFrom.trim()) formData.append('timeFrom', timeFrom.trim());
  if (timeTo.trim()) formData.append('timeTo', timeTo.trim());

  const res = await fetch('/api/admin/platform-ads', { method: 'POST', headers, body: formData });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success) {
    return { ok: false, error: data?.error || (isArabic ? 'تعذر رفع الإعلان.' : 'Upload failed.') };
  }

  if (editingAd) {
    await fetch(`/api/admin/platform-ads?id=${encodeURIComponent(editingAd.id)}`, {
      method: 'DELETE',
      headers,
    }).catch(() => undefined);
  }

  return {
    ok: true,
    message: isArabic
      ? editingAd
        ? 'تم تعديل الإعلان بنجاح.'
        : `تم نشر الإعلان بنجاح لـ ${audience === 'captain' ? 'الكباتن' : 'المستخدمين'}.`
      : 'Ad saved successfully.',
    didResetMedia: true,
  };
}

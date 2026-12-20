import type { PlatformAdRow } from './platform-ad-item-card';

export interface AdExtraFieldsState {
  adLink: string;
  facebookUrl: string;
  instagramUrl: string;
  whatsapp: string;
  email: string;
  favoriteDays: string;
}

export const EMPTY_AD_EXTRA_FIELDS: AdExtraFieldsState = {
  adLink: '',
  facebookUrl: '',
  instagramUrl: '',
  whatsapp: '',
  email: '',
  favoriteDays: '',
};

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
  extra: AdExtraFieldsState;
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
    extra,
    isArabic,
    headers,
  } = params;

  const favDaysNum = Number(extra.favoriteDays);
  const favoriteDays = Number.isFinite(favDaysNum) && favDaysNum >= 1 ? Math.floor(favDaysNum) : undefined;

  if (editingAd && !file) {
    const res = await fetch('/api/admin/platform-ads', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        id: editingAd.id,
        title,
        targeting: {
          country,
          region,
          targetDate,
          timeFrom,
          timeTo,
          titleEn,
          descriptionAr,
          descriptionEn,
          adLink: extra.adLink,
          facebookUrl: extra.facebookUrl,
          instagramUrl: extra.instagramUrl,
          whatsapp: extra.whatsapp,
          email: extra.email,
          favoriteDays,
        },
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
  if (extra.adLink.trim()) formData.append('adLink', extra.adLink.trim());
  if (extra.facebookUrl.trim()) formData.append('facebookUrl', extra.facebookUrl.trim());
  if (extra.instagramUrl.trim()) formData.append('instagramUrl', extra.instagramUrl.trim());
  if (extra.whatsapp.trim()) formData.append('whatsapp', extra.whatsapp.trim());
  if (extra.email.trim()) formData.append('email', extra.email.trim());
  if (favoriteDays !== undefined) formData.append('favoriteDays', String(favoriteDays));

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

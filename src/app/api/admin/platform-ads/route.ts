import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp } from '@/shared/server/api-auth-guard';
import {
  AD_MAX_IMAGE_BYTES,
  AD_MAX_IMAGE_MB,
  AD_MAX_VIDEO_BYTES,
  AD_MAX_VIDEO_MB,
  ALLOWED_AD_IMAGE_TYPES,
  ALLOWED_AD_VIDEO_TYPES,
  decodeAdTargeting,
} from '@/features/ads/services/ad-targeting';
import {
  ADS_BUCKET,
  buildValidatedTargeting,
  deletePlatformAdsByIds,
  ensurePlatformAdsBucket,
  requirePlatformAdsAdmin,
  validatePlatformAdBuffer,
} from './platform-ads-helpers';

export const dynamic = 'force-dynamic';

function checkAdminAdsRateLimit(req: Request, action: string, maxReq: number) {
  return consumeRateLimit(`platform-ads:${action}:${getClientIp(req)}`, maxReq, 60_000);
}

async function authorizeAdminAds(req: Request, action: string, maxReq: number) {
  const rl = checkAdminAdsRateLimit(req, action, maxReq);
  if (!rl.allowed) {
    return { ok: false as const, res: NextResponse.json({ success: false, error: 'تم تجاوز حد الطلبات.' }, { status: 429 }) };
  }
  const caller = await requirePlatformAdsAdmin(req);
  if (!caller) {
    return { ok: false as const, res: NextResponse.json({ success: false, error: 'غير مصرح لك بالوصول.' }, { status: 401 }) };
  }
  return { ok: true as const, caller };
}

export async function GET(req: Request) {
  const auth = await authorizeAdminAds(req, 'get', 60);
  if (!auth.ok) return auth.res;

  const { data, error } = await supabaseAdmin
    .from('ad_campaigns')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) {
    console.error('[platform-ads GET]', error.message);
    return NextResponse.json({ success: false, error: 'تعذر جلب الإعلانات حالياً.' }, { status: 500 });
  }

  const items = (data || []).map((row) => ({
    ...row,
    audience: row.for_driver ? 'captain' : 'rider',
    targeting: decodeAdTargeting(row.target_district),
  }));

  return NextResponse.json({ success: true, items });
}

export async function POST(req: Request) {
  const auth = await authorizeAdminAds(req, 'write', 20);
  if (!auth.ok) return auth.res;
  const caller = auth.caller;

  const formData = await req.formData().catch(() => null);
  if (!formData) {
    return NextResponse.json({ success: false, error: 'بيانات الطلب غير صالحة.' }, { status: 400 });
  }

  const file = formData.get('file');
  if (!(file instanceof File) || file.size <= 0) {
    return NextResponse.json({ success: false, error: 'يرجى اختيار ملف صورة أو فيديو.' }, { status: 400 });
  }

  const isImage = ALLOWED_AD_IMAGE_TYPES.has(file.type);
  const isVideo = ALLOWED_AD_VIDEO_TYPES.has(file.type);
  if (!isImage && !isVideo) {
    return NextResponse.json(
      { success: false, error: 'نوع الملف غير مدعوم. المسموح: JPG/PNG/WEBP/GIF أو MP4/WEBM.' },
      { status: 400 },
    );
  }
  if (isImage && file.size > AD_MAX_IMAGE_BYTES) {
    return NextResponse.json(
      { success: false, error: `حجم الصورة يتجاوز الحد الأقصى (${AD_MAX_IMAGE_MB} ميجابايت).` },
      { status: 400 },
    );
  }
  if (isVideo && file.size > AD_MAX_VIDEO_BYTES) {
    return NextResponse.json(
      { success: false, error: `حجم الفيديو يتجاوز الحد الأقصى (${AD_MAX_VIDEO_MB} ميجابايت).` },
      { status: 400 },
    );
  }

  const audience = String(formData.get('audience') || 'rider') === 'captain' ? 'captain' : 'rider';
  const rawTitle = String(formData.get('title') || '').trim();
  const title = rawTitle || (audience === 'captain' ? 'إعلان الكباتن' : 'إعلان المنصة');
  const whatsapp = String(formData.get('whatsapp') || '').trim() || null;
  const phone = String(formData.get('phone') || '').trim() || null;
  const adLink = String(formData.get('adLink') || '').trim() || null;

  const getF = (k: string) => formData.get(k);
  const targetingResult = buildValidatedTargeting({
    country: getF('country'), region: getF('region'), targetDate: getF('targetDate'),
    timeFrom: getF('timeFrom'), timeTo: getF('timeTo'), titleEn: getF('titleEn'),
    descriptionAr: getF('descriptionAr'), descriptionEn: getF('descriptionEn'),
    adLink: getF('adLink'), facebookUrl: getF('facebookUrl'), instagramUrl: getF('instagramUrl'),
    whatsapp: getF('whatsapp'), email: getF('email'), favoriteDays: getF('favoriteDays'),
  });
  if (!targetingResult.ok) {
    return NextResponse.json({ success: false, error: targetingResult.error }, { status: 400 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const bufferCheck = validatePlatformAdBuffer({
    buffer,
    declaredMime: file.type,
    isImage,
    isVideo,
  });
  if (!bufferCheck.ok) {
    return NextResponse.json({ success: false, error: bufferCheck.error }, { status: 400 });
  }

  await ensurePlatformAdsBucket();
  const ext = (file.name.split('.').pop() || (isVideo ? 'mp4' : 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '');
  const storagePath = `${audience}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;

  const { error: uploadErr } = await supabaseAdmin.storage
    .from(ADS_BUCKET)
    .upload(storagePath, buffer, { contentType: file.type, upsert: false });

  if (uploadErr) {
    console.error('[platform-ads upload]', uploadErr.message);
    return NextResponse.json({ success: false, error: 'فشل رفع الملف إلى وحدة التخزين.' }, { status: 500 });
  }

  const { data: urlData } = supabaseAdmin.storage.from(ADS_BUCKET).getPublicUrl(storagePath);
  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('ad_campaigns')
    .insert({
      advertiser_id: caller.id,
      title,
      media_url: urlData?.publicUrl,
      target_district: targetingResult.encoded,
      impressions_requested: 100000,
      is_video: isVideo,
      for_driver: audience === 'captain',
      status: 'ACTIVE',
      whatsapp_link: whatsapp,
      phone_link: phone,
      location_url: adLink,
    })
    .select('*')
    .single();

  if (insertErr) {
    console.error('[platform-ads insert]', insertErr.message);
    await supabaseAdmin.storage.from(ADS_BUCKET).remove([storagePath]).catch(() => undefined);
    return NextResponse.json({ success: false, error: 'فشل حفظ بيانات الإعلان.' }, { status: 500 });
  }

  return NextResponse.json(
    {
      success: true,
      item: { ...inserted, audience, targeting: decodeAdTargeting(inserted.target_district) },
    },
    { status: 201 },
  );
}

export async function PATCH(req: Request) {
  const auth = await authorizeAdminAds(req, 'write', 20);
  if (!auth.ok) return auth.res;

  const body = await req.json().catch(() => null);
  const id = String(body?.id || '').trim();
  if (!id) {
    return NextResponse.json({ success: false, error: 'معرف الإعلان مطلوب.' }, { status: 400 });
  }

  const updates: Record<string, unknown> = {};
  if (body?.status === 'ACTIVE' || body?.status === 'EXPIRED') updates.status = body.status;
  if (typeof body?.title === 'string') updates.title = body.title.trim() || 'إعلان المنصة';

  if (body?.targeting && typeof body.targeting === 'object') {
    const { data: existing } = await supabaseAdmin
      .from('ad_campaigns')
      .select('target_district')
      .eq('id', id)
      .maybeSingle();
    const previous = decodeAdTargeting(existing?.target_district);
    const targetingResult = buildValidatedTargeting(body.targeting, previous);
    if (!targetingResult.ok) {
      return NextResponse.json({ success: false, error: targetingResult.error }, { status: 400 });
    }
    updates.target_district = targetingResult.encoded;
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ success: false, error: 'لا توجد بيانات للتحديث.' }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from('ad_campaigns')
    .update(updates)
    .eq('id', id)
    .select('*')
    .single();

  if (error) {
    console.error('[platform-ads PATCH]', error.message);
    return NextResponse.json({ success: false, error: 'تعذر تحديث الإعلان.' }, { status: 500 });
  }
  return NextResponse.json({
    success: true,
    item: { ...data, audience: data.for_driver ? 'captain' : 'rider', targeting: decodeAdTargeting(data.target_district) },
  });
}

export async function DELETE(req: Request) {
  const auth = await authorizeAdminAds(req, 'write', 20);
  if (!auth.ok) return auth.res;

  const { searchParams } = new URL(req.url);
  const singleId = (searchParams.get('id') || '').trim();
  const queryIds = (searchParams.get('ids') || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const body = await req.json().catch(() => null);
  const bodyIds = Array.isArray(body?.ids)
    ? body.ids.map((v: unknown) => String(v || '').trim()).filter(Boolean)
    : [];

  const targetIds = singleId ? [singleId] : queryIds.length > 0 ? queryIds : bodyIds;
  const result = await deletePlatformAdsByIds(targetIds);
  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  }
  return NextResponse.json({ success: true, deletedCount: result.deletedCount });
}

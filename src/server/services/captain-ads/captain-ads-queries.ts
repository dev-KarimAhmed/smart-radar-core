import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getVerifiedUser } from '@/shared/server/api-auth-guard';
import { isUuid } from './captain-ads-validator';
import { resolveAdImageUrl } from './captain-ads-media';

async function hasAuthorizedCaptainAdRelation(
  riderId: string,
  captainId: string,
): Promise<boolean> {
  const [tripRes, favRes, reqRes] = await Promise.all([
    supabaseAdmin
      .from('ride_requests')
      .select('id')
      .eq('rider_id', riderId)
      .eq('accepted_captain_id', captainId)
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('rider_favorite_captains')
      .select('captain_id')
      .eq('rider_id', riderId)
      .eq('captain_id', captainId)
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('ride_requests')
      .select('id')
      .eq('rider_id', riderId)
      .in('status', ['PENDING', 'RECEIVING_OFFERS', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'TRIP_ACTIVE'])
      .limit(5),
  ]);

  if (tripRes.data || favRes.data) return true;

  const activeReqIds = (reqRes.data || []).map((r) => String(r.id)).filter(Boolean);
  if (activeReqIds.length === 0) return false;

  const { data: bidMatch } = await supabaseAdmin
    .from('ride_offers')
    .select('id')
    .eq('captain_id', captainId)
    .in('request_id', activeReqIds)
    .limit(1)
    .maybeSingle();

  return Boolean(bidMatch);
}

/**
 * جلب جميع إعلانات الكابتن من الباك إند
 * محصور لصاحب الحساب، المشرف، أو راكب مرتبط فعلياً بعرض/رحلة/مفضلة مع الكابتن (F-022)
 */
export async function handleGetCaptainAds(req: Request, searchParams: URLSearchParams): Promise<NextResponse> {
  const caller = await getVerifiedUser(req, { allowSuspended: true });
  if (!caller) {
    return NextResponse.json(
      { success: false, error: 'authentication_required' },
      { status: 401 }
    );
  }

  const captainId = (searchParams.get('captainId') || '').trim();

  if (!captainId) {
    return NextResponse.json(
      { success: false, error: 'captain_id_is_required' },
      { status: 400 }
    );
  }

  // إذا لم يكن المعرف UUID صالحاً (مثل معرفات الاختبار التجريبية)، يتم إرجاع مصفوفة فارغة بنجاح
  if (!isUuid(captainId)) {
    return NextResponse.json({ success: true, ads: [] });
  }

  const canSeePaused = caller.role === 'ADMIN' || caller.id === captainId;
  if (!canSeePaused) {
    if (caller.role !== 'RIDER') {
      return NextResponse.json(
        { success: false, error: 'forbidden_captain_ads_access' },
        { status: 403 }
      );
    }

    const allowed = await hasAuthorizedCaptainAdRelation(caller.id, captainId);
    if (!allowed) {
      return NextResponse.json(
        { success: false, error: 'forbidden_captain_ads_access' },
        { status: 403 }
      );
    }
  }

  // الاستعلام من جدول captain_ads في Supabase بأعمدة العرض فقط
  let adsQuery = supabaseAdmin
    .from('captain_ads')
    .select('id, captain_id, seat_number, seat_label, image_url, caption, status, created_at, updated_at')
    .eq('captain_id', captainId);

  if (!canSeePaused) {
    adsQuery = adsQuery.eq('status', 'ACTIVE');
  }

  const { data: rows, error: fetchErr } = await adsQuery.order('seat_number', { ascending: true });

  if (fetchErr) {
    console.error('[Captain Ads API] Supabase GET query error:', fetchErr);
    return NextResponse.json(
      { success: false, error: 'captain_ads_fetch_failed' },
      { status: 500 }
    );
  }

  const formatted = await Promise.all(
    (rows || []).map(async (r) => ({
      id: r.id,
      captainId: r.captain_id,
      seatNumber: r.seat_number,
      seatLabel: r.seat_label || 'إعلان ترويجي',
      imageUrl: await resolveAdImageUrl(r.image_url, r.captain_id),
      caption: r.caption || undefined,
      status: r.status || 'ACTIVE',
      createdAt: new Date(r.created_at).getTime(),
      updatedAt: new Date(r.updated_at).getTime(),
    }))
  );

  return NextResponse.json({ success: true, ads: formatted });
}

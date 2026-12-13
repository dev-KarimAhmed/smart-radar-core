import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp } from '@/shared/server/api-auth-guard';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = consumeRateLimit(`ads-active:ip:${ip}`, 60, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } },
      );
    }

    const { data, error } = await supabaseAdmin
      .from('ad_campaigns')
      .select(
        'id,title,media_url,target_district,impressions_requested,impressions_delivered,is_premium,whatsapp_link,phone_link,location_url,status,created_at,is_video,for_driver',
      )
      .eq('status', 'ACTIVE')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      console.error('[ads/active GET]', error.message);
      return NextResponse.json({ success: false, error: 'failed_to_load_ads' }, { status: 500 });
    }

    return NextResponse.json(
      { success: true, items: data || [] },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err: any) {
    console.error('[ads/active GET unexpected]', err?.message || err);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

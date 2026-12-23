import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp } from '@/shared/server/api-auth-guard';
import { toPublicActiveAdItem } from '@/features/ads/server/ad-campaigns-dual-adapter.server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const ipLimit = consumeRateLimit(`ads:active:ip:${getClientIp(req)}`, 120, 60_000);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSeconds) } },
      );
    }

    const { data, error } = await supabaseAdmin
      .from('ad_campaigns')
      .select('*')
      .eq('status', 'ACTIVE')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      console.error('[Active Ads GET Error]:', error.message);
      return NextResponse.json({ success: false, error: 'ads_fetch_failed' }, { status: 500 });
    }

    const items = (data || []).map((row) => toPublicActiveAdItem(row as Record<string, unknown>));

    return NextResponse.json(
      { success: true, items },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    console.error('[Active Ads Unexpected Error]:', err);
    return NextResponse.json(
      { success: false, error: 'internal_server_error' },
      { status: 500 },
    );
  }
}

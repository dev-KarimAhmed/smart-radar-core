import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp } from '@/shared/server/api-auth-guard';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`early-launch:visit:${ip}`, 60, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } }
      );
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const shareCode = String(body?.shareCode || '').trim();

    if (!shareCode || shareCode.length > 40) {
      return NextResponse.json({ success: false, error: 'invalid_share_code' }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin.rpc('increment_early_launch_lead_visit', {
      p_share_code: shareCode,
    });

    if (error) {
      const { data: existing } = await supabaseAdmin
        .from('early_launch_ad_leads')
        .select('id, visitor_count')
        .eq('share_code', shareCode)
        .maybeSingle();

      if (existing) {
        const nextCount = Number(existing.visitor_count || 0) + 1;
        await supabaseAdmin
          .from('early_launch_ad_leads')
          .update({ visitor_count: nextCount, updated_at: new Date().toISOString() })
          .eq('id', existing.id);
        return NextResponse.json({ success: true, visitorCount: nextCount });
      }

      console.warn('[Early Launch Visit RPC fallback error]:', error);
      return NextResponse.json({ success: false, error: 'visit_update_failed' }, { status: 500 });
    }

    return NextResponse.json({ success: true, visitorCount: Number(data ?? 0) });
  } catch (err) {
    console.error('[Early Launch Visit API Error]:', err);
    return NextResponse.json(
      { success: false, error: 'unexpected_error' },
      { status: 500 },
    );
  }
}

import { NextResponse } from 'next/server';
import { getAdminRank, verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp } from '@/shared/server/api-auth-guard';
import { parseLinksAdminAction } from './links-admin-actions';
import { screenCampaign } from './screen-campaign';

export const dynamic = 'force-dynamic';

// إدارة قطاع الروابط: للمشرف العام فقط. The database functions behind it are service_role only.
async function authorize(req: Request, max: number) {
  if (!consumeRateLimit(`admin-links:${req.method}:${getClientIp(req)}`, max, 60_000).allowed) {
    return { response: NextResponse.json({ success: false, error: 'rate_limit_exceeded' }, { status: 429 }) };
  }
  const admin = await verifyAdminCaller(req);
  if (!admin) return { response: NextResponse.json({ success: false, error: 'unauthorized' }, { status: 401 }) };
  if (getAdminRank(admin) !== 'GENERAL_ADMIN') {
    return { response: NextResponse.json({ success: false, error: 'general_admin_only' }, { status: 403 }) };
  }
  return { admin };
}

export async function GET(req: Request) {
  const { response } = await authorize(req, 60);
  if (response) return response;
  const { data, error } = await supabaseAdmin.rpc('links_admin_get_state');
  if (error) {
    console.error('[admin/links GET]', error.message);
    return NextResponse.json({ success: false, error: 'failed_to_load' }, { status: 500 });
  }
  // Null until migration 20261224090000 is applied; the rest of the panel keeps working.
  const rank = await supabaseAdmin.rpc('links_admin_get_rank_state');
  const campaigns = await withClicks(data?.campaigns ?? []);
  return NextResponse.json({ ...data, campaigns, rank: rank.error ? null : rank.data }, { headers: { 'Cache-Control': 'no-store' } });
}

// The state function returns sent and viewed only; clicks are counted here (at most 100 campaigns).
function withClicks<T extends { id: string }>(campaigns: T[]) {
  return Promise.all(campaigns.map(async (campaign) => {
    const { count, error } = await supabaseAdmin.from('links_deliveries')
      .select('id', { count: 'exact', head: true }).eq('campaign_id', campaign.id).not('clicked_at', 'is', null);
    return { ...campaign, clicked: error ? null : count ?? 0 };
  }));
}

export async function POST(req: Request) {
  const { response, admin } = await authorize(req, 30);
  if (response) return response;
  const body = await req.json().catch(() => null);
  if (body?.action === 'screen') return screen(String(body.campaignId), String(admin.id));
  const call = parseLinksAdminAction(body, String(admin.id));
  if (!call) return NextResponse.json({ success: false, error: 'invalid_request' }, { status: 400 });
  const { data, error } = await supabaseAdmin.rpc(call.fn, call.args);
  if (error) {
    console.error('[admin/links POST]', call.fn, error.message);
    // 23514 = a CHECK constraint refused the number (e.g. zero where one or more is required).
    const code = error.code === '23514' ? 'value_out_of_range' : 'action_failed';
    return NextResponse.json({ success: false, error: code }, { status: 400 });
  }
  return NextResponse.json(data);
}

async function screen(campaignId: string, actorId: string) {
  const ad = await supabaseAdmin.from('links_campaigns').select('title,body,link_url').eq('id', campaignId).maybeSingle();
  if (ad.error || !ad.data) return NextResponse.json({ success: false, error: 'campaign_not_found' }, { status: 404 });
  const result = await screenCampaign(ad.data);
  if ('error' in result) return NextResponse.json({ success: false, error: result.error }, { status: 503 });
  const { data, error } = await supabaseAdmin.rpc('links_admin_record_screening', {
    p_actor: actorId, p_campaign_id: campaignId, p_verdict: result.verdict, p_notes: result.notes });
  if (error) return NextResponse.json({ success: false, error: 'action_failed' }, { status: 400 });
  return NextResponse.json(data);
}

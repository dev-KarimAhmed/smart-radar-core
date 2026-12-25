import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getVerifiedUser } from '@/shared/server/api-auth-guard';
import { parseAdvertiserCampaign } from './campaign-input';

export const dynamic = 'force-dynamic';

const COLUMNS = 'id,title,media_url,status,impressions_requested,impressions_count,clicks_count,created_at';
const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

// بوابة المعلن على مسار الحملات الحقيقي (ad_campaigns). Closed while the links sector flag is off.
async function authorize(req: Request, max: number) {
  const user = await getVerifiedUser(req);
  if (!user) return { response: fail('unauthorized', 401) };
  if (user.role !== 'ADVERTISER') return { response: fail('advertiser_only', 403) };
  if (!consumeRateLimit(`advertiser-campaigns:${req.method}:${user.id}`, max, 60_000).allowed) {
    return { response: fail('rate_limit_exceeded', 429) };
  }
  const flag = await supabaseAdmin.rpc('links_sector_enabled');
  if (flag.error || flag.data !== true) return { response: fail('sector_disabled', 403) };
  return { user };
}

export async function GET(req: Request) {
  const { response, user } = await authorize(req, 60);
  if (response) return response;
  const { data, error } = await supabaseAdmin
    .from('ad_campaigns')
    .select(COLUMNS)
    .eq('advertiser_id', user.id)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return fail('failed_to_load', 500);
  return NextResponse.json({ success: true, items: data }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  const { response, user } = await authorize(req, 5);
  if (response) return response;
  const row = parseAdvertiserCampaign(await req.json().catch(() => null), user.id);
  if (!row) return fail('invalid_campaign', 400);
  const { error } = await supabaseAdmin.from('ad_campaigns').insert(row);
  if (error) {
    console.error('[advertiser/campaigns POST]', error.message);
    return fail('action_failed', 500);
  }
  return NextResponse.json({ success: true }, { status: 201 });
}

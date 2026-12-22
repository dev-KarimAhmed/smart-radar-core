import { NextResponse } from 'next/server';
import { getAdminRank, verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { consumeRateLimit, getClientIp } from '@/shared/server/api-auth-guard';
import { parseLinksAdminAction } from './links-admin-actions';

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
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  const { response, admin } = await authorize(req, 30);
  if (response) return response;
  const call = parseLinksAdminAction(await req.json().catch(() => null), String(admin.id));
  if (!call) return NextResponse.json({ success: false, error: 'invalid_request' }, { status: 400 });
  const { data, error } = await supabaseAdmin.rpc(call.fn, call.args);
  if (error) {
    console.error('[admin/links POST]', call.fn, error.message);
    return NextResponse.json({ success: false, error: 'action_failed' }, { status: 400 });
  }
  return NextResponse.json(data);
}

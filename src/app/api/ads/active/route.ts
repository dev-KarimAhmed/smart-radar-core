import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { data, error } = await supabaseAdmin
      .from('ad_campaigns')
      .select(
        'id,title,media_url,target_district,impressions_requested,impressions_delivered,is_premium,whatsapp_link,phone_link,location_url,status,created_at,is_video,for_driver',
      )
      .eq('status', 'ACTIVE')
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { success: true, items: data || [] },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'internal_server_error' },
      { status: 500 },
    );
  }
}

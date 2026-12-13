import { NextResponse } from 'next/server';
import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import {
  getAiDailyLimits,
  saveAiDailyLimits,
} from '@/features/quick-faq/services/ai-daily-limits.server';

export const dynamic = 'force-dynamic';

async function requireAdminCaller(req: Request) {
  const verified = await verifyAdminCaller(req);
  if (verified) return verified;

  if (process.env.NODE_ENV !== 'production') {
    const adminId = (req.headers.get('x-admin-id') || '').trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(adminId);
    if (isUuid) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', adminId)
        .maybeSingle();
      if (profile && String(profile.role || '').toUpperCase() === 'ADMIN') {
        return profile;
      }
    }
  }
  return null;
}

export async function GET(req: Request) {
  const caller = await requireAdminCaller(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'غير مصرح لك بالوصول.' }, { status: 401 });
  }

  const limits = await getAiDailyLimits();
  return NextResponse.json({
    success: true,
    limits,
    perMinuteFixed: { guest: 4, rider: 8, captain: 8, admin: 20 },
  });
}

export async function PUT(req: Request) {
  const caller = await requireAdminCaller(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'غير مصرح لك بالوصول.' }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const riderDailyLimit = Number(body?.riderDailyLimit);
  const captainDailyLimit = Number(body?.captainDailyLimit);
  const adminDailyLimit = Number(body?.adminDailyLimit);

  if (
    !Number.isFinite(riderDailyLimit) || riderDailyLimit < 1 ||
    !Number.isFinite(captainDailyLimit) || captainDailyLimit < 1 ||
    !Number.isFinite(adminDailyLimit) || adminDailyLimit < 1
  ) {
    return NextResponse.json(
      { success: false, error: 'يرجى إدخال أرقام صحيحة (1 على الأقل) لكل فئة.' },
      { status: 400 },
    );
  }

  const limits = await saveAiDailyLimits({
    riderDailyLimit,
    captainDailyLimit,
    adminDailyLimit,
  });

  return NextResponse.json({ success: true, limits });
}

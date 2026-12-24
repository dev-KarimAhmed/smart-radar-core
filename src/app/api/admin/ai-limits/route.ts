import { NextResponse } from 'next/server';
import { verifyAssistantContentAdmin } from '@/lib/admin-auth-verifier';
import {
  getAiDailyLimits,
  saveAiDailyLimits,
} from '@/features/quick-faq/services/ai-daily-limits.server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const caller = await verifyAssistantContentAdmin(req);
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
  const caller = await verifyAssistantContentAdmin(req);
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

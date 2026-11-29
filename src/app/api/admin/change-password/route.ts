import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { consumeRateLimit } from '@/shared/server/api-auth-guard';
import { validatePasswordStrength } from '@/shared/utils/password-policy';

export async function POST(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) {
    return NextResponse.json({ success: false, error: 'غير مصرح: يجب تسجيل الدخول بحساب مشرف' }, { status: 401 });
  }

  const rate = consumeRateLimit(`admin:pwchange:${admin.id}`, 10, 15 * 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: 'محاولات كثيرة متتالية لتغيير كلمة المرور. يرجى المحاولة لاحقاً.' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'بيانات غير صالحة' }, { status: 400 });
  }

  const { newPassword } = body || {};
  const pwCheck = validatePasswordStrength(newPassword, { isAdmin: true, lang: 'ar' });
  if (!pwCheck.ok) {
    return NextResponse.json(
      { success: false, error: pwCheck.error || 'كلمة مرور المشرف غير مستوفية لشروط القوة' },
      { status: 400 }
    );
  }

  try {
    // 1. Update user password in Supabase Auth
    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(admin.id, {
      password: newPassword,
    });

    if (authErr) throw authErr;

    return NextResponse.json({
      success: true,
      message: 'تم تغيير كلمة المرور بنجاح.',
    });
  } catch (err: any) {
    console.error('[Admin Change Password Error]:', err);
    return NextResponse.json({
      success: false,
      error: err.message || 'حدث خطأ أثناء تحديث كلمة المرور',
    }, { status: 500 });
  }
}


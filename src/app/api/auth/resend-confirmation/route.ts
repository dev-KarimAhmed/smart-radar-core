import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { sendAccountConfirmationEmail, resolveEmailLanguage } from '@/server/services/email-service';
import { consumeRateLimit, getClientIp, getSafeAppOrigin } from '@/shared/server/api-auth-guard';
import { isSaudiPhoneNumber, SAUDI_RESTRICTION_MESSAGES } from '@/core/logic/saudi-restriction';

function genericResendMessage(lang: 'ar' | 'en'): string {
  return lang === 'en'
    ? 'If this account exists and requires confirmation, a new verification message has been sent to the registered email.'
    : 'إذا كان الحساب مسجلاً وبانتظار التفعيل، فقد تم إرسال رسالة التأكيد إلى البريد الإلكتروني المسجل.';
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const ipRate = consumeRateLimit(`resend:ip:${ip}`, 10, 15 * 60_000);
    if (!ipRate.allowed) {
      return NextResponse.json(
        { success: false, error: 'محاولات كثيرة متتالية. يرجى المحاولة بعد قليل.' },
        { status: 429, headers: { 'Retry-After': String(ipRate.retryAfterSeconds) } }
      );
    }

    const body = await req.json();
    const rawEmail = String(body.email || '').trim().toLowerCase();
    const rawPhone = String(body.phone || '').trim().replace(/[\s()-]/g, '');
    const providedUserId = String(body.userId || '').trim();
    const reqLang: 'ar' | 'en' = body.lang === 'en' ? 'en' : 'ar';

    if (isSaudiPhoneNumber(rawPhone)) {
      return NextResponse.json(
        { success: false, error: SAUDI_RESTRICTION_MESSAGES.ar.phoneRejected },
        { status: 400 }
      );
    }

    if (!providedUserId && !rawEmail && !rawPhone) {
      return NextResponse.json(
        { success: false, error: 'يرجى تقديم البريد الإلكتروني أو رقم الهاتف.' },
        { status: 400 }
      );
    }

    const targetKey = providedUserId || rawPhone || rawEmail;
    const cooldownRate = consumeRateLimit(`resend:cooldown:${targetKey}`, 1, 60_000);
    if (!cooldownRate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: reqLang === 'en'
            ? `Please wait ${cooldownRate.retryAfterSeconds} seconds before requesting another email.`
            : `يرجى الانتظار ${cooldownRate.retryAfterSeconds} ثانية قبل إعادة الإرسال.`,
        },
        { status: 429, headers: { 'Retry-After': String(cooldownRate.retryAfterSeconds) } }
      );
    }

    const targetRate = consumeRateLimit(`resend:target:${targetKey}`, 3, 15 * 60_000);
    if (!targetRate.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: reqLang === 'en'
            ? 'Too many confirmation requests for this account. Please try again later.'
            : 'تم تجاوز الحد المسموح لطلبات إعادة الإرسال. حاول لاحقاً.',
        },
        { status: 429, headers: { 'Retry-After': String(targetRate.retryAfterSeconds) } }
      );
    }

    // 1. Locate user in profiles or auth.users
    let targetEmail = rawEmail;
    let targetName = 'عزيزنا المستخدم';
    let targetUserId: string | null = providedUserId || null;
    let profilePreferredLang: string | null = null;

    if (rawEmail) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, preferred_language')
        .ilike('email', rawEmail)
        .maybeSingle();

      if (profile) {
        targetName = profile.full_name || targetName;
        targetEmail = profile.email || targetEmail;
        if (profile.preferred_language) profilePreferredLang = profile.preferred_language;
        if (!targetUserId) targetUserId = profile.id;
      }
    } else if (rawPhone) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, preferred_language')
        .eq('phone', rawPhone)
        .maybeSingle();

      if (profile && profile.email) {
        targetName = profile.full_name || targetName;
        targetEmail = profile.email;
        if (profile.preferred_language) profilePreferredLang = profile.preferred_language;
        if (!targetUserId) targetUserId = profile.id;
      }
    }

    let authUser: any = null;

    if (targetUserId) {
      const { data: userData } = await supabaseAdmin.auth.admin.getUserById(targetUserId);
      if (userData?.user) {
        authUser = userData.user;
      }
    }

    if (!authUser) {
      const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 100 });
      authUser = usersData?.users?.find(
        (u) =>
          (targetEmail && u.email?.toLowerCase() === targetEmail.toLowerCase()) ||
          (targetEmail && String(u.user_metadata?.email || '').toLowerCase() === targetEmail.toLowerCase()) ||
          (rawPhone && u.phone === rawPhone) ||
          (rawPhone && String(u.user_metadata?.phone || '') === rawPhone)
      );
    }

    if (!authUser) {
      return NextResponse.json({
        success: true,
        message: genericResendMessage(reqLang),
      });
    }

    if (authUser.email) {
      targetEmail = authUser.email;
    }
    if (authUser.user_metadata?.full_name) {
      targetName = authUser.user_metadata.full_name;
    }

    if (!targetEmail || targetEmail.endsWith('@bynkcom.internal') || authUser.email_confirmed_at) {
      return NextResponse.json({
        success: true,
        message: genericResendMessage(reqLang),
      });
    }

    // 2. Generate new 6-digit OTP code & 15-minute expiration
    const newOtpCode = crypto.randomInt(100000, 1000000).toString();
    const newOtpExpiresAt = Date.now() + 15 * 60 * 1000;

    const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
      user_metadata: {
        ...authUser.user_metadata,
        email_otp_code: newOtpCode,
        email_otp_expires_at: newOtpExpiresAt,
      },
    });

    if (updateErr) {
      console.warn('[Resend-Confirmation] Failed to update user metadata with new OTP:', updateErr);
    }

    // Resolve language
    const lang = resolveEmailLanguage({
      explicitLang: body.lang || body.preferredLanguage,
      profileLang: profilePreferredLang || authUser?.user_metadata?.preferred_language,
      cookieHeader: req.headers.get('cookie'),
      customHeader: req.headers.get('x-dashboard-language'),
      acceptLanguage: req.headers.get('accept-language'),
    });

    // 3. Generate confirmation link using trusted origin allowlist
    const reqOrigin = getSafeAppOrigin(req);

    const redirectTo = `${reqOrigin}/auth/confirm?lang=${lang}`;

    let confirmUrl = '';
    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: targetEmail,
      options: {
        redirectTo,
      },
    });

    if (!linkErr && linkData?.properties?.action_link) {
      confirmUrl = linkData.properties.action_link;
    } else {
      confirmUrl = `${redirectTo}&email=${encodeURIComponent(targetEmail)}&uid=${encodeURIComponent(authUser.id)}`;
    }

    // 4. Send email via Resend
    const emailRes = await sendAccountConfirmationEmail({
      to: targetEmail,
      userName: targetName,
      confirmUrl,
      otpCode: newOtpCode,
      lang,
    });

    if (!emailRes.success) {
      console.warn('[Resend-Confirmation] Email dispatch error:', emailRes.error);
      return NextResponse.json({
        success: false,
        error: lang === 'en'
          ? 'Failed to send confirmation email at this time. Please try again shortly.'
          : 'تعذر إرسال البريد الإلكتروني حالياً. يرجى المحاولة بعد قليل.',
      }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: genericResendMessage(lang),
    });
  } catch (error: any) {
    console.error('[Resend-Confirmation API Error]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'حدث خطأ غير متوقع أثناء إعادة الإرسال.' },
      { status: 500 }
    );
  }
}

import type { Request, Response } from 'express';
import { resolveEmailLanguage } from '../../services/email-service';
import { isSaudiPhoneNumber, SAUDI_RESTRICTION_MESSAGES } from '../../../core/logic/saudi-restriction';
import { consumeRateLimit, getClientIp } from '../../../shared/server/api-auth-guard';
import {
  serviceConfig,
  serviceHeaders,
  phoneDigits,
  auditReset,
  resolveAppOrigin,
} from './password-reset-config';
import { findAuthUserByPhone, findAuthUserByEmail } from './password-reset-lookup';
import { generateRecoveryLink, dispatchRecoveryEmail } from './password-reset-delivery';

function buildGenericResetAcceptedMessage(lang: 'ar' | 'en'): string {
  return lang === 'en'
    ? 'If your phone number and email match a registered account, password recovery instructions have been sent to the registered email address.'
    : 'إذا كانت البيانات المدخلة مطابقة لحساب مسجل، فسيتم إرسال تعليمات استعادة كلمة المرور إلى البريد الإلكتروني المسجل.';
}

export async function handlePasswordResetRequest(req: Request, res: Response) {
  const config = serviceConfig();
  if (!config) {
    return res.status(503).json({ success: false, error: 'خدمة استرجاع كلمة المرور غير متاحة حالياً.' });
  }

  const ip = getClientIp(req);
  const ipRate = consumeRateLimit(`pwreset:ip:${ip}`, 10, 15 * 60_000);
  if (!ipRate.allowed) {
    res.setHeader('Retry-After', String(ipRate.retryAfterSeconds));
    return res.status(429).json({
      success: false,
      error: 'محاولات كثيرة متتالية لاستعادة كلمة المرور. يرجى المحاولة بعد قليل.',
    });
  }

  if (isSaudiPhoneNumber(req.body?.phone)) {
    return res.status(400).json({ success: false, error: SAUDI_RESTRICTION_MESSAGES.ar.phoneRejected });
  }

  let digits = phoneDigits(req.body?.phone);
  if (digits.startsWith('966')) {
    return res.status(400).json({ success: false, error: SAUDI_RESTRICTION_MESSAGES.ar.phoneRejected });
  }
  const claimedEmail = String(req.body?.email ?? '').trim().toLowerCase();
  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claimedEmail);

  // If phone is missing from body, check if caller has a Bearer token (authenticated user in settings)
  const authHeader = req.headers['authorization'];
  if (digits.length < 8 && authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    try {
      const userRes = await fetch(`${config.url}/auth/v1/user`, {
        headers: {
          apikey: config.serviceKey,
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(4_000),
      });
      if (userRes.ok) {
        const authUser = (await userRes.json()) as { phone?: string };
        if (authUser?.phone) {
          digits = phoneDigits(authUser.phone);
        }
      }
    } catch {
      // ignore
    }
  }

  if (digits.length < 8) {
    return res.status(400).json({
      success: false,
      error: 'يرجى إدخال رقم الهاتف المسجل به الحساب (8 أرقام على الأقل).',
    });
  }

  if (!isEmailValid) {
    return res.status(400).json({
      success: false,
      error: 'يرجى إدخال بريد إلكتروني صحيح.',
    });
  }

  const cooldownRate = consumeRateLimit(`pwreset:cooldown:${digits}`, 1, 60_000);
  if (!cooldownRate.allowed) {
    res.setHeader('Retry-After', String(cooldownRate.retryAfterSeconds));
    return res.status(429).json({
      success: false,
      error: `يرجى الانتظار ${cooldownRate.retryAfterSeconds} ثانية قبل إرسال طلب جديد.`,
    });
  }

  const accountRate = consumeRateLimit(`pwreset:acct:${digits}`, 3, 15 * 60_000);
  if (!accountRate.allowed) {
    res.setHeader('Retry-After', String(accountRate.retryAfterSeconds));
    return res.status(429).json({
      success: false,
      error: 'تم تجاوز الحد المسموح لطلبات الاسترجاع لهذا الحساب. حاول لاحقاً.',
    });
  }

  const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : null;
  const customHeader = typeof req.headers['x-dashboard-language'] === 'string' ? req.headers['x-dashboard-language'] : null;
  const acceptLanguage = typeof req.headers['accept-language'] === 'string' ? req.headers['accept-language'] : null;

  const fallbackLang = resolveEmailLanguage({
    explicitLang: req.body?.lang || req.body?.preferredLanguage,
    cookieHeader,
    customHeader,
    acceptLanguage,
  });

  try {
    // 1. Strict lookup by phone number — never fallback to search by email!
    const user = await findAuthUserByPhone(config, digits);

    if (!user) {
      await auditReset(config, {
        profile_id: null,
        action: 'PASSWORD_RESET_ACCOUNT_NOT_FOUND',
        detail: { digits, claimedEmail },
      });
      return res.json({
        success: true,
        emailSent: true,
        message: buildGenericResetAcceptedMessage(fallbackLang),
      });
    }

    // 2. Strict Email Verification
    const registeredEmail = (user.email ?? '').trim().toLowerCase();

    // Check if the claimed email belongs to another registered account
    const emailOwner = await findAuthUserByEmail(config, claimedEmail);
    if (emailOwner && emailOwner.id !== user.id) {
      await auditReset(config, {
        profile_id: user.id,
        action: 'PASSWORD_RESET_EMAIL_MISMATCH_ANOTHER_ACCOUNT',
        detail: { digits, claimedEmail, registeredEmail, ownerId: emailOwner.id },
      });
      return res.json({
        success: true,
        emailSent: true,
        message: buildGenericResetAcceptedMessage(fallbackLang),
      });
    }

    // If the account has a registered email, it must match the claimed email exactly
    if (registeredEmail && registeredEmail !== claimedEmail) {
      await auditReset(config, {
        profile_id: user.id,
        action: 'PASSWORD_RESET_EMAIL_MISMATCH',
        detail: { digits, claimedEmail, registeredEmail },
      });
      return res.json({
        success: true,
        emailSent: true,
        message: buildGenericResetAcceptedMessage(fallbackLang),
      });
    }

    // If the account has no registered email at all
    if (!registeredEmail) {
      await auditReset(config, {
        profile_id: user.id,
        action: 'PASSWORD_RESET_NO_REGISTERED_EMAIL',
        detail: { digits },
      });
      return res.json({
        success: true,
        emailSent: true,
        message: buildGenericResetAcceptedMessage(fallbackLang),
      });
    }

    const targetEmail = registeredEmail;

    // Sync auth.users email if needed
    try {
      await fetch(`${config.url}/auth/v1/admin/users/${user.id}`, {
        method: 'PUT',
        headers: serviceHeaders(config.serviceKey),
        body: JSON.stringify({ email: targetEmail, email_confirm: true }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch (err) {
      console.warn('[password-reset] Failed to sync auth.users email:', err);
    }

    const lang = resolveEmailLanguage({
      explicitLang: req.body?.lang || req.body?.preferredLanguage,
      profileLang: (user as any)?.preferred_language || (user as any)?.user_metadata?.preferred_language,
      cookieHeader,
      customHeader,
      acceptLanguage,
    });

    const origin = resolveAppOrigin(req);
    const redirectTo = `${origin}/reset-password?lang=${lang}`;

    const { actionLink, emailOtp } = await generateRecoveryLink(config, targetEmail, redirectTo);
    const emailSent = await dispatchRecoveryEmail(config, targetEmail, redirectTo, actionLink, emailOtp, lang);

    await auditReset(config, {
      profile_id: user.id,
      action: 'EMAIL_RECOVERY_SENT',
      detail: { route: 'email', targetEmail, redirectTo, actionLinkGenerated: Boolean(actionLink), emailSent },
    });

    if (!emailSent) {
      return res.status(500).json({
        success: false,
        error: lang === 'en'
          ? 'Failed to send password reset email at this time. Please try again later or contact support (Bynkcominfo@gmail.com).'
          : 'تعذّر إرسال بريد استعادة كلمة المرور في الوقت الحالي. يرجى المحاولة لاحقاً أو التواصل مع الدعم الفني (Bynkcominfo@gmail.com).',
      });
    }

    return res.json({
      success: true,
      emailSent: true,
      message: buildGenericResetAcceptedMessage(lang),
    });
  } catch (error) {
    console.error('[password-reset/request]', error);
    return res.status(500).json({
      success: false,
      error: 'حدث خطأ غير متوقع أثناء معالجة طلب الاسترجاع. يرجى المحاولة لاحقاً.',
    });
  }
}

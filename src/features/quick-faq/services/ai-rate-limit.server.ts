import { consumeRateLimit } from '@/shared/server/api-auth-guard';
import { getAiDailyLimits, type AiDailyLimitsConfig } from './ai-daily-limits.server';

const ONE_MINUTE_MS = 60_000;
const ONE_DAY_MS = 24 * 60 * 60_000;

export interface AiRateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  windowType: 'burst' | 'daily';
  message: string;
}

function getTierLimits(
  role: string | null | undefined,
  isAuthenticated: boolean,
  dailyLimits: AiDailyLimitsConfig,
) {
  const upper = String(role || '').toUpperCase();
  if (upper === 'ADMIN') {
    return { perMinute: 20, perDay: dailyLimits.adminDailyLimit };
  }
  if (upper === 'CAPTAIN' || upper === 'DRIVER') {
    return { perMinute: 8, perDay: dailyLimits.captainDailyLimit };
  }
  if (isAuthenticated) {
    return { perMinute: 8, perDay: dailyLimits.riderDailyLimit };
  }
  return { perMinute: 4, perDay: 8 };
}

/**
 * ChatGPT-style two-tier rate limiter (burst per-minute + configurable daily fair-use quota).
 * Keys by userId when authenticated (prevents shared-WiFi false positives) and by IP for guests.
 */
export async function checkAiAssistantRateLimit(params: {
  userId?: string | null;
  role?: string | null;
  ip: string;
}): Promise<AiRateLimitDecision> {
  const isAuthenticated = Boolean(params.userId);
  const subjectKey = isAuthenticated ? `user:${params.userId}` : `guest:${params.ip}`;
  const dailyLimits = await getAiDailyLimits();
  const { perMinute, perDay } = getTierLimits(params.role, isAuthenticated, dailyLimits);

  const burst = consumeRateLimit(`ai-chat:${subjectKey}:min`, perMinute, ONE_MINUTE_MS);
  if (!burst.allowed) {
    return {
      allowed: false,
      limit: perMinute,
      remaining: 0,
      retryAfterSeconds: burst.retryAfterSeconds,
      windowType: 'burst',
      message: `تم إرسال عدة رسائل متتالية بسرعة. يرجى الانتظار ${burst.retryAfterSeconds} ثانية ثم المحاولة مجدداً (أو تصفح «أسئلة سريعة» فوراً).`,
    };
  }

  const daily = consumeRateLimit(`ai-chat:${subjectKey}:day`, perDay, ONE_DAY_MS);
  if (!daily.allowed) {
    const hoursLeft = Math.max(1, Math.ceil(daily.retryAfterSeconds / 3600));
    return {
      allowed: false,
      limit: perDay,
      remaining: 0,
      retryAfterSeconds: daily.retryAfterSeconds,
      windowType: 'daily',
      message: isAuthenticated
        ? `لقد وصلت إلى الحد اليومي العادل (${perDay} سؤالاً/24 ساعة). يمكنك الاستمرار في استخدام «أسئلة سريعة» مجاناً أو المحاولة بعد نحو ${hoursLeft} ساعة.`
        : `لقد وصلت إلى الحد المجاني للزوار (${perDay} أسئلة/يوم). سجّل الدخول للحصول على حصة يومية أعلى (${30} سؤالاً) أو استخدم «أسئلة سريعة».`,
    };
  }

  return {
    allowed: true,
    limit: perDay,
    remaining: daily.remaining,
    retryAfterSeconds: 0,
    windowType: 'daily',
    message: '',
  };
}

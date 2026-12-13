import { getServerSupabaseAdmin } from '@/shared/server/api-auth-guard';

export interface AiDailyLimitsConfig {
  riderDailyLimit: number;
  captainDailyLimit: number;
  adminDailyLimit: number;
}

export const AI_LIMITS_CONFIG_MARKER = '__AI_DAILY_LIMITS_CONFIG__';

export const DEFAULT_AI_DAILY_LIMITS: AiDailyLimitsConfig = {
  riderDailyLimit: 30,
  captainDailyLimit: 30,
  adminDailyLimit: 150,
};

const CACHE_TTL_MS = 5_000;
const globalForAiLimits = globalThis as typeof globalThis & {
  __radarAiDailyLimitsCache?: { value: AiDailyLimitsConfig; expiresAt: number } | null;
};

function clampLimit(val: unknown, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.min(5000, Math.floor(num));
}

function parseLimits(raw: string): AiDailyLimitsConfig {
  try {
    const parsed = JSON.parse(raw);
    return {
      riderDailyLimit: clampLimit(parsed?.riderDailyLimit, DEFAULT_AI_DAILY_LIMITS.riderDailyLimit),
      captainDailyLimit: clampLimit(parsed?.captainDailyLimit, DEFAULT_AI_DAILY_LIMITS.captainDailyLimit),
      adminDailyLimit: clampLimit(parsed?.adminDailyLimit, DEFAULT_AI_DAILY_LIMITS.adminDailyLimit),
    };
  } catch {
    return { ...DEFAULT_AI_DAILY_LIMITS };
  }
}

export async function getAiDailyLimits(): Promise<AiDailyLimitsConfig> {
  const cached = globalForAiLimits.__radarAiDailyLimitsCache;
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  try {
    const admin = getServerSupabaseAdmin();
    const { data } = await admin
      .from('quick_faq_items')
      .select('id, answer_ar')
      .eq('question_ar', AI_LIMITS_CONFIG_MARKER)
      .limit(1)
      .maybeSingle();

    const value = data?.answer_ar ? parseLimits(String(data.answer_ar)) : { ...DEFAULT_AI_DAILY_LIMITS };
    globalForAiLimits.__radarAiDailyLimitsCache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  } catch {
    return { ...DEFAULT_AI_DAILY_LIMITS };
  }
}

export async function saveAiDailyLimits(input: Partial<AiDailyLimitsConfig>): Promise<AiDailyLimitsConfig> {
  const current = await getAiDailyLimits();
  const next: AiDailyLimitsConfig = {
    riderDailyLimit: clampLimit(input.riderDailyLimit ?? current.riderDailyLimit, DEFAULT_AI_DAILY_LIMITS.riderDailyLimit),
    captainDailyLimit: clampLimit(input.captainDailyLimit ?? current.captainDailyLimit, DEFAULT_AI_DAILY_LIMITS.captainDailyLimit),
    adminDailyLimit: clampLimit(input.adminDailyLimit ?? current.adminDailyLimit, DEFAULT_AI_DAILY_LIMITS.adminDailyLimit),
  };

  const admin = getServerSupabaseAdmin();
  const { data: existing } = await admin
    .from('quick_faq_items')
    .select('id')
    .eq('question_ar', AI_LIMITS_CONFIG_MARKER)
    .limit(1)
    .maybeSingle();

  const serialized = JSON.stringify(next);
  if (existing?.id) {
    const { error } = await admin
      .from('quick_faq_items')
      .update({ answer_ar: serialized, is_active: false, updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await admin.from('quick_faq_items').insert({
      role: 'rider',
      scope: 'general',
      question_ar: AI_LIMITS_CONFIG_MARKER,
      answer_ar: serialized,
      question_en: AI_LIMITS_CONFIG_MARKER,
      answer_en: serialized,
      sort_order: -9999,
      is_active: false,
    });
    if (error) throw new Error(error.message);
  }

  globalForAiLimits.__radarAiDailyLimitsCache = { value: next, expiresAt: Date.now() + CACHE_TTL_MS };
  return next;
}

import { getServerSupabaseAdmin } from '@/shared/server/api-auth-guard';
import {
  isValidQuickFaqScope,
  type CreateQuickFaqInput,
  type QuickFaqItem,
  type QuickFaqRole,
  type QuickFaqScope,
  type UpdateQuickFaqInput,
} from '../types';

function mapRow(row: Record<string, any>): QuickFaqItem {
  return {
    id: String(row.id),
    role: (row.role === 'captain' ? 'captain' : 'rider') as QuickFaqRole,
    scope: isValidQuickFaqScope(row.scope) ? row.scope : 'general',
    questionAr: String(row.question_ar || ''),
    answerAr: String(row.answer_ar || ''),
    questionEn: String(row.question_en || ''),
    answerEn: String(row.answer_en || ''),
    sortOrder: Number(row.sort_order) || 0,
    isActive: row.is_active !== false,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

export async function listQuickFaqItems(params?: {
  role?: QuickFaqRole;
  scope?: QuickFaqScope;
  includeInactive?: boolean;
}): Promise<QuickFaqItem[]> {
  const admin = getServerSupabaseAdmin();
  let query = admin
    .from('quick_faq_items')
    .select('*')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (params?.role) query = query.eq('role', params.role);
  if (params?.scope) query = query.eq('scope', params.scope);
  if (!params?.includeInactive) query = query.eq('is_active', true);

  const { data, error } = await query;
  if (error || !Array.isArray(data)) {
    throw new Error(error?.message || 'Failed to fetch quick_faq_items from Supabase');
  }

  return data
    .filter((row) => String(row.question_ar || '') !== '__AI_DAILY_LIMITS_CONFIG__')
    .map(mapRow);
}

export async function createQuickFaqItem(input: CreateQuickFaqInput): Promise<QuickFaqItem> {
  const admin = getServerSupabaseAdmin();
  const payload = {
    role: input.role,
    scope: input.scope,
    question_ar: input.questionAr.trim(),
    answer_ar: input.answerAr.trim(),
    question_en: (input.questionEn || '').trim(),
    answer_en: (input.answerEn || '').trim(),
    sort_order: Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0,
    is_active: input.isActive !== false,
  };

  const { data, error } = await admin.from('quick_faq_items').insert(payload).select('*').single();
  if (error || !data) {
    throw new Error(error?.message || 'Failed to create quick_faq_item in Supabase');
  }
  return mapRow(data);
}

export async function updateQuickFaqItem(id: string, patch: UpdateQuickFaqInput): Promise<QuickFaqItem | null> {
  const admin = getServerSupabaseAdmin();
  const dbPatch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (patch.role !== undefined) dbPatch.role = patch.role;
  if (patch.scope !== undefined) dbPatch.scope = patch.scope;
  if (patch.questionAr !== undefined) dbPatch.question_ar = patch.questionAr.trim();
  if (patch.answerAr !== undefined) dbPatch.answer_ar = patch.answerAr.trim();
  if (patch.questionEn !== undefined) dbPatch.question_en = patch.questionEn.trim();
  if (patch.answerEn !== undefined) dbPatch.answer_en = patch.answerEn.trim();
  if (patch.sortOrder !== undefined) dbPatch.sort_order = patch.sortOrder;
  if (patch.isActive !== undefined) dbPatch.is_active = patch.isActive;

  const { data, error } = await admin.from('quick_faq_items').update(dbPatch).eq('id', id).select('*').single();
  if (error || !data) return null;
  return mapRow(data);
}

export async function deleteQuickFaqItem(id: string): Promise<boolean> {
  const admin = getServerSupabaseAdmin();
  const { error } = await admin.from('quick_faq_items').delete().eq('id', id);
  return !error;
}

export async function seedQuickFaqItems(
  itemsToSeed: CreateQuickFaqInput[],
  targetRole?: QuickFaqRole,
): Promise<{
  target: 'supabase';
  count: number;
}> {
  const admin = getServerSupabaseAdmin();
  const rolesToReplace = targetRole
    ? [targetRole]
    : Array.from(new Set(itemsToSeed.map((item) => item.role)));

  const rows = itemsToSeed.map((item, index) => ({
    role: item.role,
    scope: item.scope,
    question_ar: item.questionAr.trim(),
    answer_ar: item.answerAr.trim(),
    question_en: (item.questionEn || '').trim(),
    answer_en: (item.answerEn || '').trim(),
    sort_order: item.sortOrder ?? index + 1,
    is_active: item.isActive !== false,
  }));

  for (const r of rolesToReplace) {
    const { error: delError } = await admin.from('quick_faq_items').delete().eq('role', r);
    if (delError) {
      throw new Error(delError.message);
    }
  }

  const { error: insError } = await admin.from('quick_faq_items').insert(rows);
  if (insError) {
    throw new Error(insError.message);
  }

  return {
    target: 'supabase',
    count: rows.length,
  };
}

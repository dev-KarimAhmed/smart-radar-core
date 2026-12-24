/**
 * Verification, Language, Tier, and Trip Unfreeze Actions for Admin Users API.
 */

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { insertDualNotification } from './users-shared';
import { isValidRankV2Tier } from '@/shared/server/rank-route-utils';

export { handleUpdateStatus } from './users-status-update';

export async function handleUpdateLanguage(body: any, userId: string) {
  const targetLang = String(body.language || 'ar').toLowerCase() === 'en' ? 'en' : 'ar';
  const { error: langErr } = await supabaseAdmin
    .from('profiles')
    .update({
      preferred_language: targetLang,
      updated_at: new Date().toISOString(),
    })
    .eq('id', userId);

  if (langErr) throw langErr;

  return NextResponse.json({
    success: true,
    userId,
    preferred_language: targetLang,
    message: targetLang === 'en' ? 'تم ضبط لغة الكابتن إلى الإنجليزية بنجاح.' : 'تم ضبط لغة الكابتن إلى العربية بنجاح.',
  });
}

export async function handleUpdateTier(body: any, userId: string, adminActorId?: string) {
  const tier = String(body.tier).toUpperCase();
  if (!isValidRankV2Tier(tier)) {
    return NextResponse.json({ success: false, error: 'الرتبة غير صحيحة' }, { status: 400 });
  }

  const reason = typeof body.reason === 'string' && body.reason.trim().length > 0
    ? body.reason.trim().slice(0, 160)
    : 'ADMIN_MANUAL_OVERRIDE';

  const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc('admin_set_captain_tier_atomic', {
    p_target_user_id: userId,
    p_new_tier: tier,
    p_reason: reason,
    p_admin_actor_id: adminActorId || null,
  });

  if (rpcErr || !rpcResult) {
    console.error('[Admin API] admin_set_captain_tier_atomic failed:', rpcErr);
    return NextResponse.json(
      {
        success: false,
        error: 'تعذر تحديث الرتبة ذرياً؛ تأكد من تطبيق الهجرة #18 (20261222050000).',
      },
      { status: 503 },
    );
  }

  try {
    await supabaseAdmin.auth.admin.updateUserById(userId, {
      user_metadata: { tier, rank: tier },
    });
  } catch (authErr) {
    console.warn('[Admin API] update_tier auth metadata update skipped:', authErr);
  }

  const tierNames: Record<string, string> = {
    DIAMOND: 'الماسية 💠',
    PLATINUM: 'البلاتينية 💎',
    GOLD: 'الذهبية 🥇',
    BRONZE: 'البرونزية 🥉',
    SILVER: 'الفضية 🥈',
  };

  await insertDualNotification({
    id: `notif_tier_${userId}_${Date.now()}`,
    user_id: userId,
    title: `تحديث الرتبة التشغيلية: ${tierNames[tier] || tier} 🏆`,
    description: `تم تحديث رتبتك التشغيلية من قبل الإدارة إلى (${tierNames[tier] || tier}) وتوثيق القرار في سجل التدقيق المعتمد.`,
    type: 'admin_message',
    is_read: false,
    created_at: new Date().toISOString(),
  });

  return NextResponse.json({ success: true, message: `تم تحديث الرتبة ذرياً إلى ${tier}`, audit: rpcResult });
}

export async function handleForceClearTrip(userId: string) {
  const { error } = await supabaseAdmin
    .from('profiles')
    .update({
      status: 'IDLE',
      updated_at: new Date().toISOString(),
    })
    .eq('id', userId);

  if (error) throw error;

  await supabaseAdmin
    .from('ride_requests')
    .update({
      status: 'CANCELLED',
      updated_at: new Date().toISOString(),
    })
    .eq('captain_id', userId)
    .in('status', ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS', 'PICKED_UP', 'STARTED']);

  await insertDualNotification({
    id: `notif_clear_trip_${userId}_${Date.now()}`,
    user_id: userId,
    title: 'فك تعليق الرحلة ⚡',
    description: 'تم فك تعليق رحلتك من قبل الإدارة وإعادتك لوضع الجاهزية (IDLE) لاستقبال طلبات جديدة.',
    type: 'admin_message',
    is_read: false,
    created_at: new Date().toISOString(),
  });

  return NextResponse.json({ success: true, message: 'تم فك تعليق الرحلة وإعادة الكابتن المعلن لوضع الجاهزية (IDLE).' });
}

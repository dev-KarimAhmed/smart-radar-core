import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { grantNewCaptainWelcomeCredit } from '@/features/captain/services/captain-welcome-credit';
import { getVerifiedUser } from '@/shared/server/api-auth-guard';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const requestedStatus = String(body.status || '').toLowerCase().trim();

    if (requestedStatus !== 'active' && requestedStatus !== 'idle') {
      return NextResponse.json({ success: false, error: 'invalid_captain_status' }, { status: 400 });
    }

    const caller = await getVerifiedUser(req, { allowSuspended: true });
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }

    if (caller.role !== 'CAPTAIN' && caller.role !== 'DRIVER') {
      return NextResponse.json({ success: false, error: 'only_captains_can_update_status' }, { status: 403 });
    }

    const uid = caller.id;
    const isAccountSuspended =
      caller.status === 'SUSPENDED' ||
      (Array.isArray(caller.rankAuditLog) && caller.rankAuditLog.includes('ACCOUNT_SUSPENDED'));

    if (isAccountSuspended && requestedStatus === 'active') {
      return NextResponse.json({ success: false, error: 'captain_account_suspended' }, { status: 403 });
    }

    const targetStatusUpper = requestedStatus.toUpperCase();

    if (requestedStatus === 'active') {
      try {
        await grantNewCaptainWelcomeCredit(uid);
      } catch {}

      const { data: wallet } = await supabaseAdmin
        .from('wallet_accounts')
        .select('paid_minutes_remaining, bonus_minutes_remaining, time_bundle_expires_at')
        .eq('profile_id', uid)
        .maybeSingle();

      const totalMinutes =
        Math.max(0, Number(wallet?.paid_minutes_remaining || 0)) +
        Math.max(0, Number(wallet?.bonus_minutes_remaining || 0));
      const isExpired =
        Boolean(wallet?.time_bundle_expires_at) &&
        new Date(String(wallet?.time_bundle_expires_at)).getTime() <= Date.now();

      if (totalMinutes <= 0 || isExpired) {
        let hasActiveFreeTrial = false;

        try {
          const { data: profilePkg, error: profilePkgErr } = await supabaseAdmin
            .from('profiles')
            .select('ad_package_active, ad_package_expires_at')
            .eq('id', uid)
            .maybeSingle();

          if (!profilePkgErr && profilePkg?.ad_package_active) {
            const expMs = profilePkg.ad_package_expires_at
              ? new Date(String(profilePkg.ad_package_expires_at)).getTime()
              : Number.POSITIVE_INFINITY;
            if (!Number.isNaN(expMs) && expMs > Date.now()) {
              hasActiveFreeTrial = true;
            }
          }
        } catch {}

        if (!hasActiveFreeTrial) {
          try {
            const { data: authData } = await supabaseAdmin.auth.admin.getUserById(uid);
            const meta = (authData?.user?.user_metadata || {}) as Record<string, unknown>;
            if (meta.ad_package_active === true) {
              const expMs = meta.ad_package_expires_at
                ? new Date(String(meta.ad_package_expires_at)).getTime()
                : Number.POSITIVE_INFINITY;
              if (!Number.isNaN(expMs) && expMs > Date.now()) {
                hasActiveFreeTrial = true;
              }
            }
          } catch {}
        }

        if (!hasActiveFreeTrial) {
          return NextResponse.json(
            { success: false, error: 'captain_time_bundle_required' },
            { status: 403 }
          );
        }
      }

      if (wallet) {
        await supabaseAdmin
          .from('wallet_accounts')
          .update({
            last_minute_tick_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('profile_id', uid);
      }
    }

    const { error: updateErr } = await supabaseAdmin
      .from('profiles')
      .update({
        status: targetStatusUpper,
        updated_at: new Date().toISOString(),
      })
      .eq('id', uid);

    if (updateErr) {
      console.error('[captain/set-status] profile update error:', updateErr);
      return NextResponse.json({ success: false, error: 'status_update_failed' }, { status: 500 });
    }

    if (requestedStatus === 'idle') {
      await supabaseAdmin
        .from('ride_offers')
        .update({ status: 'CANCELLED' })
        .eq('captain_id', uid)
        .neq('status', 'ACCEPTED');
      await supabaseAdmin
        .from('ride_offers')
        .delete()
        .eq('captain_id', uid)
        .neq('status', 'ACCEPTED');
    }

    return NextResponse.json({
      success: true,
      status: requestedStatus,
      profile_id: uid,
      has_active_bundle: true,
    });
  } catch (err) {
    console.error('[captain/set-status] unexpected error:', err);
    return NextResponse.json({ success: false, error: 'internal_error' }, { status: 500 });
  }
}

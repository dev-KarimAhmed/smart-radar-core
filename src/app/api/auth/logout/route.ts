import { NextResponse } from 'next/server';
import {
  consumeRateLimit,
  getClientIp,
  getServerSupabaseAdmin,
  getVerifiedUser,
} from '@/shared/server/api-auth-guard';
import { clearActiveSession } from '../login/login-session-guard';

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rate = consumeRateLimit(`logout:ip:${ip}`, 30, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
      );
    }

    const caller = await getVerifiedUser(req, { allowSuspended: true });
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }

    let body: Record<string, unknown> = {};
    const text = await req.text().catch(() => '');
    if (text) {
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }

    const requestedUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (requestedUserId && requestedUserId !== caller.id) {
      return NextResponse.json({ success: false, error: 'forbidden_user_mismatch' }, { status: 403 });
    }

    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const releaseOnly = Boolean(body.releaseOnly);
    const adminClient = getServerSupabaseAdmin();
    const activeDeviceId =
      typeof caller.rawUser?.user_metadata?.active_device_id === 'string'
        ? caller.rawUser.user_metadata.active_device_id.trim()
        : '';

    // Clear the single-device lock only if it belongs to this device or no device filter is active
    if (!activeDeviceId || !deviceId || activeDeviceId === deviceId) {
      await clearActiveSession({
        adminClient,
        userId: caller.id,
        deviceId: deviceId || undefined,
      });
    }

    // Revoke the caller's current Supabase session token server-side unless this is a tab-close lock release
    if (!releaseOnly) {
      await adminClient.auth.admin.signOut(caller.token, 'local').catch(() => {});
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Auth Logout API Error]:', error);
    return NextResponse.json({ success: false, error: 'internal_server_error' }, { status: 500 });
  }
}

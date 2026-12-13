import { NextResponse } from 'next/server';
import {
  consumeRateLimit,
  extractJwtSessionId,
  getClientIp,
  getVerifiedUserResult,
  getServerSupabaseAdmin,
} from '@/shared/server/api-auth-guard';
import {
  clearActiveSession,
  claimActiveSession,
  normalizeSafeDeviceId,
} from '@/app/api/auth/login/login-session-guard';

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const ipLimit = consumeRateLimit(`heartbeat:ip:${ip}`, 120, 60_000);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { active: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSeconds) } },
      );
    }

    const authResult = await getVerifiedUserResult(req, { allowSuspended: true });
    if (authResult.status === 'transient_error') {
      return NextResponse.json(
        { active: true, transient: true, error: 'auth_upstream_unavailable' },
        { status: 503 },
      );
    }
    if (authResult.status !== 'ok') {
      return NextResponse.json({ active: false, error: 'authentication_required' }, { status: 401 });
    }
    const caller = authResult.user;

    const body = await req.json().catch(() => ({}));
    const requestedUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (requestedUserId && requestedUserId !== caller.id) {
      return NextResponse.json({ active: false, error: 'forbidden_user_mismatch' }, { status: 403 });
    }

    const deviceId = normalizeSafeDeviceId(body.deviceId);
    if (!deviceId) {
      return NextResponse.json({ active: false, error: 'missing_or_invalid_device_id' }, { status: 400 });
    }

    const userLimit = consumeRateLimit(`heartbeat:user:${caller.id}`, 30, 60_000);
    if (!userLimit.allowed) {
      return NextResponse.json(
        { active: false, error: 'rate_limit_exceeded' },
        { status: 429, headers: { 'Retry-After': String(userLimit.retryAfterSeconds) } },
      );
    }

    const adminClient = getServerSupabaseAdmin();
    const userId = caller.id;
    const nowIso = new Date().toISOString();
    const existingMeta = (caller.rawUser?.user_metadata || {}) as Record<string, unknown>;
    let currentActiveDevice: string | null = null;
    try {
      const { data: profile } = await adminClient
        .from('profiles')
        .select('id, active_device_id')
        .eq('id', userId)
        .maybeSingle();

      if (profile?.active_device_id) {
        currentActiveDevice = String(profile.active_device_id).trim();
      }
    } catch {}

    if (!currentActiveDevice && typeof existingMeta.active_device_id === 'string' && existingMeta.active_device_id.trim()) {
      currentActiveDevice = existingMeta.active_device_id.trim();
    }

    const tokenSessionId = caller.sessionId ?? extractJwtSessionId(caller.token);

    if (Boolean(body.release)) {
      if (!currentActiveDevice || currentActiveDevice === deviceId) {
        await clearActiveSession({ adminClient, userId, deviceId });
      }
      return NextResponse.json({ active: false, released: true });
    }

    // Atomically claim lock if currently unclaimed (CAS)
    if (!currentActiveDevice) {
      const claim = await claimActiveSession({
        adminClient,
        userId,
        deviceId,
        sessionId: tokenSessionId,
      });
      if (!claim.success) {
        return NextResponse.json({ active: false, conflict: true });
      }
      return NextResponse.json({ active: true, claimed: true });
    }

    // Active device matches -> refresh last_seen_at in profiles only (avoids GoTrue Admin rate limits)
    if (currentActiveDevice === deviceId) {
      await adminClient
        .from('profiles')
        .update({ last_seen_at: nowIso })
        .eq('id', userId);

      return NextResponse.json({ active: true });
    }

    // Different device holds the active session
    return NextResponse.json({ active: false, conflict: true });
  } catch (error) {
    console.error('[Session Heartbeat Error]:', error);
    return NextResponse.json({ active: false, error: 'heartbeat_error' }, { status: 500 });
  }
}

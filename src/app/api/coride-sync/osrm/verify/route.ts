import { NextResponse } from 'next/server';
import { isCorideSyncEnabledFromEnv } from '@/features/coride-sync/contract';
import { handleOsrmVerifyRequest } from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * POST /api/coride-sync/osrm/verify
 * Captain-only Dual Fail-Closed endpoint bridging active-session verification
 * to the restricted server-side OSRM adapter (501 SANDBOX_MODE_LIVE_DB_UNBOUND).
 */
export async function POST(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleOsrmVerifyRequest(req, {
    env: process.env,
    getClientIp,
    consumeRateLimit,
    verifyUser: getVerifiedUserResult,
  });

  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: outcome.headers,
  });
}

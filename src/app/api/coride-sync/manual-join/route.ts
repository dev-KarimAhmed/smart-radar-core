import { NextResponse } from 'next/server';
import { isCorideSyncEnabledFromEnv } from '@/features/coride-sync/contract';
import { handleManualShortTripJoinRequest } from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * POST /api/coride-sync/manual-join
 * Captain-only Dual Fail-Closed App Router endpoint for 150m Manual Short-Trip Join.
 * Enforces all 4 constitutional conditions, H3 coordinate consistency, Idempotency-Key,
 * zero system-imposed discounts, IP+UID rate limiting, bounded JSON body (413),
 * Cache-Control: no-store, and live DB sandbox isolation (501 SANDBOX_MODE_LIVE_DB_UNBOUND — CR-CORIDE-03).
 */
export async function POST(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleManualShortTripJoinRequest(req, {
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

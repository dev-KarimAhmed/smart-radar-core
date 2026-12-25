import { NextResponse } from 'next/server';
import { isCorideSyncEnabledFromEnv } from '@/features/coride-sync/contract';
import { handleReleaseReservationRequest } from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * POST /api/coride-sync/reservations/release
 * Dual Fail-Closed App Router endpoint for atomic seat release/cancellation.
 * Enforces dual flags (403), IP+UID rate limiting (429 + Retry-After), JWT + role check,
 * Idempotency-Key, bounded JSON body (413), strict payload validation (400),
 * Cache-Control: no-store, and live DB sandbox isolation (501 SANDBOX_MODE_LIVE_DB_UNBOUND — CR-CORIDE-03).
 */
export async function POST(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleReleaseReservationRequest(req, {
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

import { NextResponse } from 'next/server';
import {
  CORIDE_SYNC_FEATURE_FLAG_ENV,
  isCorideSyncEnabledFromEnv,
} from '@/features/coride-sync/contract';
import { handleStatementRequest } from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * GET /api/coride-sync/statement
 * Dual Fail-Closed read-only reference statement route (72h window, 0% neutrality, Sandbox 501).
 */
export async function GET(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED', flags: CORIDE_SYNC_FEATURE_FLAG_ENV },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleStatementRequest(req, {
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

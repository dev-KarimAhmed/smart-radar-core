import { NextResponse } from 'next/server';
import { isCorideSyncEnabledFromEnv } from '@/features/coride-sync/contract';
import {
  handleScheduledPoolActionRequest,
  handleScheduledPoolRequest,
} from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * POST / PATCH /api/coride-sync/scheduled-pool
 * Dual Fail-Closed App Router endpoint for the 6-72h constitutional scheduled sync pool:
 * - POST: Enqueue new 6-72h scheduled request (subject to unified 72h purge rule).
 * - PATCH: Execute 90-60m rider confirmation, 45-30m captain lock, penalty-free cancel, or in-app reminder promotion.
 */
export async function POST(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleScheduledPoolRequest(req, {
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

export async function PATCH(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleScheduledPoolActionRequest(req, {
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


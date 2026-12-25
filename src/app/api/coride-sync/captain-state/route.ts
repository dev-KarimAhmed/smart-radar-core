import { NextResponse } from 'next/server';
import { isCorideSyncEnabledFromEnv } from '@/features/coride-sync/contract';
import { handleCaptainStateRequest } from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * POST /api/coride-sync/captain-state
 * Dual Fail-Closed App Router endpoint for:
 * - Captain vehicle state transitions (AVAILABLE / RESERVED / ON_TRIP / COMPLETED / OFFLINE_PRIVATE_TRIP)
 * - OFFLINE_PRIVATE_TRIP reconnect recovery confirmation (no auto-return or silent cancellation)
 * - 10-minute trip-end non-forced chime/popup audit check
 */
export async function POST(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleCaptainStateRequest(req, {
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

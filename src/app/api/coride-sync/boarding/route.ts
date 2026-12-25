import { NextResponse } from 'next/server';
import { isCorideSyncEnabledFromEnv } from '@/features/coride-sync/contract';
import { handleBoardingActionRequest } from '@/features/coride-sync/server-contract';
import {
  consumeRateLimit,
  getClientIp,
  getVerifiedUserResult,
} from '@/shared/server/api-auth-guard';

/**
 * POST /api/coride-sync/boarding
 * Dual Fail-Closed App Router endpoint for captain boarding, dropoff, and leg statement persistence:
 * - BOARD_PASSENGER -> b17 coride_board_passenger_atomic (VERBAL_OFF_SYSTEM, 0% commission)
 * - DROPOFF_PASSENGER -> b17 coride_dropoff_passenger_atomic (first-passenger-stays-until-last guard)
 * - UPSERT_LEG_STATEMENT -> b14 coride_upsert_leg_statement_atomic (72h unified purge window)
 */
export async function POST(req: Request) {
  if (!isCorideSyncEnabledFromEnv(process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'CORIDE_SYNC_DISABLED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const outcome = await handleBoardingActionRequest(req, {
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

import { NextRequest, NextResponse } from 'next/server';
import { runSovereign72hPurge } from '@/server/cron/purge-72h-ledger';
import { isAuthorizedCronOrAdmin } from '@/shared/server/cron-auth';

export const dynamic = 'force-dynamic';

/**
 * Endpoint for triggering the 72-hour sovereign database purge on demand or via cron.
 * GET /api/cron/purge-72h
 * POST /api/cron/purge-72h
 */
export async function GET(req: NextRequest) {
  try {
    const authorized = await isAuthorizedCronOrAdmin(req);
    if (!authorized) {
      return NextResponse.json(
        { success: false, error: 'unauthorized_cron_access' },
        { status: 401 }
      );
    }

    const result = await runSovereign72hPurge();
    return NextResponse.json({
      success: true,
      message: '72h sovereign purge executed successfully',
      data: result,
    });
  } catch (error: any) {
    console.error('[Cron Purge 72h Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Purge failed' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}

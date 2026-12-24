import { NextResponse } from 'next/server';
import {
  getAdminAllowedPermissions,
  getAdminAllowedSectors,
  getAdminGeoScope,
  getAdminRank,
  verifyAdminCaller,
} from '@/lib/admin-auth-verifier';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/**
 * Tells the browser whether the signed-in account is really an admin, read from
 * public.profiles. The admin screens open on this answer, never on user_metadata,
 * which the user can edit through auth.updateUser.
 */
export async function GET(req: Request) {
  const admin = await verifyAdminCaller(req);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: Admin privileges required' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    {
      success: true,
      session: {
        id: admin.id,
        rank: getAdminRank(admin),
        allowedSectors: getAdminAllowedSectors(admin),
        allowedPermissions: getAdminAllowedPermissions(admin),
        geoScope: getAdminGeoScope(admin),
      },
    },
    { headers: NO_STORE_HEADERS },
  );
}

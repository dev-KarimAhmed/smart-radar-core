import { timingSafeCompare, extractBearerToken } from '@/shared/server/api-auth-guard';
import { verifyAdminCaller } from '@/lib/admin-auth-verifier';

export async function isAuthorizedCronOrAdmin(req: Request): Promise<boolean> {
  const bearer = extractBearerToken(req);
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const headerSecret = req.headers.get('x-cron-secret')?.trim() || '';
    const candidate = bearer || headerSecret;
    if (candidate && timingSafeCompare(candidate, cronSecret)) {
      return true;
    }
  }

  // Require an explicit Bearer token before delegating to admin verification so dev fallbacks
  // cannot authorize unauthenticated cron calls.
  if (!bearer) {
    return false;
  }

  const admin = await verifyAdminCaller(req);
  return Boolean(admin);
}

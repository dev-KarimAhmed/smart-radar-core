import { supabase } from '@/lib/supabase-client';
import { getCaptainAdPackage, type CaptainAdPackage } from './captain-ads-package';

/**
 * Synchronizes Launch Package (30-day free month) status from Supabase `profiles`
 * (with `auth.users.user_metadata` fallback) so status stays accurate across devices.
 */
export async function syncCaptainAdPackageFromDb(
  captainId: string,
): Promise<CaptainAdPackage | null> {
  if (!captainId || captainId === 'current_captain') return null;

  let activeFlag = false;
  let subscribedAt: string | undefined;
  let expiresAt: string | undefined;

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('ad_package_active, ad_package_subscribed_at, ad_package_expires_at')
      .eq('id', captainId)
      .maybeSingle();

    if (!error && data) {
      activeFlag = Boolean(data.ad_package_active);
      subscribedAt = data.ad_package_subscribed_at || undefined;
      expiresAt = data.ad_package_expires_at || undefined;
    }
  } catch {
    // Column may not exist yet before migration runs; fall through to auth metadata.
  }

  if (!activeFlag && !subscribedAt) {
    try {
      const { data: authData } = await supabase.auth.getUser();
      const meta = (authData?.user?.user_metadata || {}) as Record<string, unknown>;
      if (meta.ad_package_active === true || typeof meta.ad_package_subscribed_at === 'string') {
        activeFlag = Boolean(meta.ad_package_active);
        subscribedAt = typeof meta.ad_package_subscribed_at === 'string' ? meta.ad_package_subscribed_at : undefined;
        expiresAt = typeof meta.ad_package_expires_at === 'string' ? meta.ad_package_expires_at : undefined;
      }
    } catch {
      // Non-fatal fallback
    }
  }

  if (!activeFlag && !subscribedAt) return null;

  return getCaptainAdPackage(captainId, {
    ad_package_active: activeFlag,
    ad_package_subscribed_at: subscribedAt,
    ad_package_expires_at: expiresAt,
  });
}

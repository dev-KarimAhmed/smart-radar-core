import { supabase } from '@/lib/supabase-client';

const LAST_ACTIVITY_SYNC_KEY = 'radar_rider_last_activity_sync';
const ACTIVITY_SYNC_INTERVAL_MS = 60 * 60 * 1000; // 1 hour throttle (SC55 edge zero cost)

/**
 * Records rider active interaction (e.g. watching ads or active app engagement).
 * Throttled on the client to avoid redundant network calls.
 */
export async function recordRiderActivity(activityType: string = 'ad_view'): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const lastSync = localStorage.getItem(LAST_ACTIVITY_SYNC_KEY);
    const now = Date.now();
    if (lastSync && now - Number(lastSync) < ACTIVITY_SYNC_INTERVAL_MS) {
      return;
    }

    const { error } = await supabase.rpc('record_rider_activity', {
      p_activity_type: activityType,
    });
    if (!error) {
      localStorage.setItem(LAST_ACTIVITY_SYNC_KEY, String(now));
    }
  } catch {
    // offline-first silent fallback
  }
}

/**
 * Inactivity checks and simulations are restricted strictly to admin server routes (/api/admin/users).
 * Client-side direct RPC invocation is disabled to enforce least privilege.
 */
export async function checkCaptainInactiveRiders(): Promise<{
  success: boolean;
  notifications_dispatched?: number;
  error?: string;
}> {
  return { success: false, error: 'server_admin_only' };
}

export async function simulateReferralInactivity(
  _riderId: string,
  _daysAgo: number = 11,
): Promise<{ success: boolean; simulated_days_ago?: number; error?: string }> {
  return { success: false, error: 'server_admin_only' };
}

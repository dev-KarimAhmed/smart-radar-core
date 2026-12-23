import { supabaseAdmin } from '@/lib/supabase-admin';
import { encodeNotificationPayload } from '@/shared/utils/notifications/notification-i18n-encoder';
import { sectorDigestText, summariseWeek, weekKey, type SnapshotRow } from './sector-digest';

/**
 * Sends the in-app digest, only while the links sector switch is on.
 * Returns null when the sector is off, so the old cron answer stays as it was.
 */
export async function sendSectorDigest(now = new Date()): Promise<{ sent: number } | null> {
  const flag = await supabaseAdmin.from('app_flags').select('enabled').eq('flag', 'links_sector_v1').maybeSingle();
  if (flag.error || !flag.data?.enabled) return null;

  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const snapshots = await supabaseAdmin
    .from('links_rank_snapshots')
    .select('captain_id, day, reviews_positive, reviews_negative, favorites')
    .gte('day', since)
    .limit(10000);
  if (snapshots.error) throw snapshots.error;

  const week = weekKey(now);
  const rows = summariseWeek((snapshots.data ?? []) as SnapshotRow[]).map((digest) => {
    const text = sectorDigestText(digest);
    const encoded = encodeNotificationPayload(text.titleAr, text.bodyAr, text.titleEn, text.bodyEn);
    // Fixed id per captain and week: running the cron twice never duplicates a notification.
    return { id: `weekly-${week}-${digest.captainId}`, user_id: digest.captainId, type: 'system', ...encoded };
  });
  if (rows.length === 0) return { sent: 0 };

  const insert = await supabaseAdmin.from('user_notifications').upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
  if (insert.error) throw insert.error;
  return { sent: rows.length };
}

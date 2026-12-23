import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { isAuthorizedCronOrAdmin } from '@/shared/server/cron-auth';
import {
  formatWeeklyDigestNotification,
  partitionCaptainsForLoadBalancing,
  type WeeklyCaptainStats,
} from '@/features/captain/services/weekly-report-digest';
import { sendSectorDigest } from './send-sector-digest';
import { resolveCalendarMonthPartNumber } from '@/core/logic/driver-tier/rank-v2-temporal-reports';
import { getCurrentUtcMonthParts } from '@/shared/server/rank-route-utils';

export const dynamic = 'force-dynamic';

/**
 * Weekly Statistical Report & Geographic Load Balancing Cron
 * Staggers notification batches geographically (Friday 9:00 AM model)
 * GET /api/cron/weekly-digest
 * POST /api/cron/weekly-digest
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

    const sector = await sendSectorDigest();
    if (sector) {
      return NextResponse.json({ success: true, message: 'Weekly digest sent', sent: sector.sent });
    }

    const url = new URL(req.url);
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    const pageLimit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 500)));
    const dryRun = url.searchParams.get('dryRun') === '1' || process.env.NEXT_PUBLIC_ENABLE_WEEKLY_DIGEST_DISPATCH !== 'true';

    // 1. Fetch active captains with pagination (eliminates hard 1000 cap)
    const { data: captains, error } = await supabaseAdmin
      .from('profiles')
      .select('id, governorate_id, district_id, status')
      .in('role', ['DRIVER', 'CAPTAIN'])
      .order('id', { ascending: true })
      .range(offset, offset + pageLimit - 1);

    if (error) throw error;
    if (!captains || captains.length === 0) {
      return NextResponse.json({ success: true, message: 'No active captains found', batches: 0 });
    }

    // 2. Hydrate real aggregate zero-PII counters for the active calendar part (safe fallback if migration pending)
    const { monthKey: activeMonthKey, day: utcDay } = getCurrentUtcMonthParts();
    const activePartNumber = resolveCalendarMonthPartNumber(utcDay);
    const captainIds = captains.map((c: any) => String(c.id)).filter(Boolean);

    const counterMap = new Map<
      string,
      { favoritesDelta: number; inviteWithdrawalsCount: number; positiveRatingsCount: number; vehicleNegativeCount: number; captainNegativeCount: number }
    >();

    const { data: snapRows, error: snapErr } = await supabaseAdmin
      .from('captain_temporal_part_snapshots')
      .select('captain_id, favorites_added_count, favorites_removed_count, invite_withdrawals_count, captain_positive_count, captain_negative_count, vehicle_negative_count')
      .eq('month_key', activeMonthKey)
      .eq('part_number', activePartNumber)
      .in('captain_id', captainIds);

    if (!snapErr && Array.isArray(snapRows)) {
      for (const row of snapRows as any[]) {
        counterMap.set(String(row.captain_id), {
          favoritesDelta: Number(row.favorites_added_count || 0) - Number(row.favorites_removed_count || 0),
          inviteWithdrawalsCount: Number(row.invite_withdrawals_count || 0),
          positiveRatingsCount: Number(row.captain_positive_count || 0),
          vehicleNegativeCount: Number(row.vehicle_negative_count || 0),
          captainNegativeCount: Number(row.captain_negative_count || 0),
        });
      }
    } else {
      const sinceIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const [ratingsRes, favsRes] = await Promise.all([
        supabaseAdmin
          .from('ad_credibility_ratings')
          .select('captain_id, service_verdict, vehicle_verdict')
          .in('captain_id', captainIds)
          .gte('created_at', sinceIso),
        supabaseAdmin
          .from('favorite_captain_events')
          .select('captain_id, event_type')
          .in('captain_id', captainIds)
          .gte('created_at', sinceIso),
      ]);

      const ensure = (id: string) => {
        let entry = counterMap.get(id);
        if (!entry) {
          entry = { favoritesDelta: 0, inviteWithdrawalsCount: 0, positiveRatingsCount: 0, vehicleNegativeCount: 0, captainNegativeCount: 0 };
          counterMap.set(id, entry);
        }
        return entry;
      };

      if (!ratingsRes.error && Array.isArray(ratingsRes.data)) {
        for (const r of ratingsRes.data as any[]) {
          const entry = ensure(String(r.captain_id));
          if (r.service_verdict === 'positive') entry.positiveRatingsCount += 1;
          if (r.service_verdict === 'negative') entry.captainNegativeCount += 1;
          if (r.vehicle_verdict === 'negative') entry.vehicleNegativeCount += 1;
        }
      }
      if (!favsRes.error && Array.isArray(favsRes.data)) {
        for (const f of favsRes.data as any[]) {
          const entry = ensure(String(f.captain_id));
          const evt = String(f.event_type || '').toUpperCase();
          if (evt === 'ADDED') entry.favoritesDelta += 1;
          if (evt === 'REMOVED') entry.favoritesDelta -= 1;
        }
      }
    }

    const statsList: WeeklyCaptainStats[] = captains.map((c: any) => {
      const counts = counterMap.get(String(c.id));
      return {
        captainId: c.id,
        governorateId: c.governorate_id || 'central',
        districtId: c.district_id || 'general',
        favoritesDelta: counts?.favoritesDelta ?? 0,
        inviteWithdrawalsCount: counts?.inviteWithdrawalsCount ?? 0,
        positiveRatingsCount: counts?.positiveRatingsCount ?? 0,
        vehicleNegativeCount: counts?.vehicleNegativeCount ?? 0,
        captainNegativeCount: counts?.captainNegativeCount ?? 0,
      };
    });

    // 3. Cluster captains into geographic batches to avoid server spikes
    const batches = partitionCaptainsForLoadBalancing(statsList, 60_000);

    // 4. Sample format demonstration adhering to privacy rules
    const samplePreview = statsList[0] ? formatWeeklyDigestNotification(statsList[0]) : null;

    // 5. Idempotent notification dispatch when NEXT_PUBLIC_ENABLE_WEEKLY_DIGEST_DISPATCH === 'true' & not dryRun
    let dispatchedCount = 0;
    if (!dryRun && statsList.length > 0) {
      const nowIso = new Date().toISOString();
      const rows = statsList.map((stat) => {
        const msg = formatWeeklyDigestNotification(stat);
        return {
          id: `weekly_digest_${stat.captainId}_${activeMonthKey}_p${activePartNumber}`,
          user_id: stat.captainId,
          title: msg.titleAr,
          description: msg.messageAr,
          type: 'weekly_report',
          is_read: false,
          created_at: nowIso,
        };
      });
      const CHUNK = 100;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const { error: insErr } = await supabaseAdmin
          .from('notifications')
          .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true });
        if (insErr) {
          console.error('[Weekly Digest Cron] Notification batch insert failed:', insErr);
        } else {
          dispatchedCount += chunk.length;
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: dryRun
        ? 'Weekly digest batches partitioned (dry-run / dispatch flag OFF)'
        : 'Weekly digest batches partitioned and dispatched idempotently',
      period: { monthKey: activeMonthKey, partNumber: activePartNumber },
      pagination: { offset, limit: pageLimit, returned: statsList.length, nextOffset: statsList.length === pageLimit ? offset + pageLimit : null },
      dryRun,
      dispatchedCount,
      totalCaptains: statsList.length,
      totalBatches: batches.length,
      samplePreview,
    });
  } catch (error: any) {
    console.error('[Weekly Digest Cron] execution error:', error);
    return NextResponse.json(
      { success: false, error: 'Weekly digest scheduling failed' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}

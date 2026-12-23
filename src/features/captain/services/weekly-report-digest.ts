export type WeeklyGovernanceDecisionNotice = 'NONE' | 'PROMOTION_FREEZE' | 'ELIGIBILITY_REVIEW' | 'ONE_STEP_DEMOTE';

export interface WeeklyCaptainStats {
  captainId: string;
  governorateId?: string;
  districtId?: string;
  favoritesDelta: number; // e.g. +2
  inviteWithdrawalsCount?: number; // zero-PII aggregate invite link withdrawals
  positiveRatingsCount: number; // e.g. +3
  vehicleNegativeCount: number; // e.g. -1
  captainNegativeCount: number; // e.g. -3
  governanceDecision?: WeeklyGovernanceDecisionNotice;
}

export interface FormattedWeeklyDigest {
  captainId: string;
  titleAr: string;
  titleEn: string;
  messageAr: string;
  messageEn: string;
}

export interface GeographicBatchGroup {
  batchKey: string;
  delayOffsetMs: number;
  captains: WeeklyCaptainStats[];
}

/**
 * Formats weekly digest notification preserving passenger privacy.
 * Omits rider names, phone numbers, and trip specifics, displaying aggregate counts only.
 */
export function formatWeeklyDigestNotification(stats: WeeklyCaptainStats): FormattedWeeklyDigest {
  const favSign = stats.favoritesDelta >= 0 ? `+${stats.favoritesDelta}` : `${stats.favoritesDelta}`;
  const posSign = stats.positiveRatingsCount >= 0 ? `+${stats.positiveRatingsCount}` : `${stats.positiveRatingsCount}`;
  const vehSign = stats.vehicleNegativeCount > 0 ? `-${Math.abs(stats.vehicleNegativeCount)}` : '0';
  const capSign = stats.captainNegativeCount > 0 ? `-${Math.abs(stats.captainNegativeCount)}` : '0';
  const withdrawSegmentAr =
    typeof stats.inviteWithdrawalsCount === 'number' && stats.inviteWithdrawalsCount > 0
      ? ` | انسحابات رابط الدعوة ${Math.abs(Math.floor(stats.inviteWithdrawalsCount))}`
      : '';
  const withdrawSegmentEn =
    typeof stats.inviteWithdrawalsCount === 'number' && stats.inviteWithdrawalsCount > 0
      ? ` | Invite Withdrawals ${Math.abs(Math.floor(stats.inviteWithdrawalsCount))}`
      : '';
  const govAr =
    stats.governanceDecision === 'PROMOTION_FREEZE'
      ? ' | حالة الرتبة: تجميد ترقية مؤقت'
      : stats.governanceDecision === 'ELIGIBILITY_REVIEW'
        ? ' | حالة الرتبة: مراجعة تأهيل بشرية قبل أي تعديل'
        : stats.governanceDecision === 'ONE_STEP_DEMOTE'
          ? ' | حالة الرتبة: هبوط درجة واحدة بعد المراجعة البشرية مع حفظ الرصيد'
          : '';
  const govEn =
    stats.governanceDecision === 'PROMOTION_FREEZE'
      ? ' | Rank Status: Temporary Promotion Freeze'
      : stats.governanceDecision === 'ELIGIBILITY_REVIEW'
        ? ' | Rank Status: Human Eligibility Review Pending'
        : stats.governanceDecision === 'ONE_STEP_DEMOTE'
          ? ' | Rank Status: Confirmed 1-Step Demotion (Ledger Preserved)'
          : '';

  const messageAr = `إحصائيات الأسبوع: المفضلة ${favSign}${withdrawSegmentAr} | تقييم إيجابي ${posSign} | سلبي مركبة ${vehSign} | سلبي كابتن ${capSign}${govAr}`;
  const messageEn = `Weekly Stats: Favorites ${favSign}${withdrawSegmentEn} | Positive ${posSign} | Vehicle Issues ${vehSign} | Captain Issues ${capSign}${govEn}`;

  return {
    captainId: stats.captainId,
    titleAr: 'التقرير الإحصائي الأسبوعي',
    titleEn: 'Weekly Statistical Digest',
    messageAr,
    messageEn,
  };
}

/**
 * Groups captains geographically by governorate and district to stagger notification batches
 * preventing server spikes (Load Balancing).
 */
export function partitionCaptainsForLoadBalancing(
  captains: WeeklyCaptainStats[],
  batchIntervalMs = 60_000, // 1 minute stagger per governorate
): GeographicBatchGroup[] {
  const groups = new Map<string, WeeklyCaptainStats[]>();

  for (const captain of captains) {
    const key = [captain.governorateId || 'central', captain.districtId || 'general'].join('_');
    const existing = groups.get(key) || [];
    existing.push(captain);
    groups.set(key, existing);
  }

  let index = 0;
  const result: GeographicBatchGroup[] = [];

  for (const [batchKey, batchCaptains] of groups.entries()) {
    result.push({
      batchKey,
      delayOffsetMs: index * batchIntervalMs,
      captains: batchCaptains,
    });
    index += 1;
  }

  return result;
}

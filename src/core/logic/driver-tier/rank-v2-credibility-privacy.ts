import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  type RankV2BilingualMessage,
  type RankV2EvaluationOptions,
} from './rank-v2-types';

export const RANK_V2_PURGE_DEFER_HOURS = 72 as const;
export const RANK_V2_PURGE_DEFER_MS = RANK_V2_PURGE_DEFER_HOURS * 60 * 60 * 1000;
export const RANK_V2_BLINDED_TABLE_DEFAULT_MIN_BATCH = 3 as const;

export const RANK_V2_PUBLIC_CREDIBILITY_TITLE: RankV2BilingualMessage = Object.freeze({
  ar: 'تقييم إعلان الكابتن',
  en: 'Captain Ad Rating',
});

export type RankV2BinaryVerdict = 'positive' | 'negative' | null;
export type RankV2CredibilityEntityTarget = 'CAPTAIN' | 'VEHICLE' | 'AD_CREDIBILITY';

export interface RankV2AtomicCredibilityEvent {
  tripId: string;
  captainAtomicId: string;
  vehicleAtomicId: string;
  adListingAtomicId?: string;
  captainVerdict: RankV2BinaryVerdict;
  vehicleVerdict: RankV2BinaryVerdict;
  adCredibilityVerdict?: RankV2BinaryVerdict;
  tripCompletedAtMs: number;
  tripDataPurged: boolean;
}

export interface RankV2HiddenEntityFingerprint {
  entityTarget: RankV2CredibilityEntityTarget;
  atomicId: string;
  positiveCount: number;
  negativeCount: number;
  totalCount: number;
  positiveRatio: number;
  publicSplitHidden: true;
}

export interface RankV2BlindedAuditRow {
  auditRefCode: string;
  entityTarget: RankV2CredibilityEntityTarget;
  verdict: 'negative';
  dateHidden: true;
  indicatorText: RankV2BilingualMessage;
}

export interface RankV2PostPurgeCredibilityParams {
  nowMs: number;
  auditSalt: string;
  minBatchSize?: number;
}

export interface RankV2PostPurgeCredibilityResult {
  engineVersion: 'V2.3-CREDIBILITY-PRIVACY';
  featureEnabled: boolean;
  publicTitle: RankV2BilingualMessage;
  publicSplitHidden: true;
  autoInterventionOnDivergence: false;
  captainFingerprints: Record<string, RankV2HiddenEntityFingerprint>;
  vehicleFingerprints: Record<string, RankV2HiddenEntityFingerprint>;
  adCredibilityFingerprints: Record<string, RankV2HiddenEntityFingerprint>;
  eligiblePostPurgeCount: number;
  deferredToNextWeekCount: number;
  blindedTableStatus: 'ENGINE_DISABLED' | 'EMPTY' | 'BATCH_PRIVACY_HOLD' | 'READY';
  blindedNegativeRows: RankV2BlindedAuditRow[];
  explanation: RankV2BilingualMessage;
}

const round4 = (v: number): number => Number(v.toFixed(4));

/** Deterministic non-reversible salted digest (no raw tripId ever exposed). */
export function generateOpaqueAuditRefCode(
  tripId: string,
  entityTarget: RankV2CredibilityEntityTarget,
  auditSalt: string,
): string {
  const payload = `${auditSalt}::${entityTarget}::${tripId}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const partA = (h1 >>> 0).toString(16).padStart(8, '0').slice(0, 4);
  const partB = (h2 >>> 0).toString(16).padStart(8, '0').slice(0, 4);
  return `AUD-${partA}${partB}`.toUpperCase();
}

export function isEventEligiblePostPurge(event: RankV2AtomicCredibilityEvent, nowMs: number): boolean {
  if (!event || event.tripDataPurged !== true) return false;
  if (!Number.isFinite(event.tripCompletedAtMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - event.tripCompletedAtMs >= RANK_V2_PURGE_DEFER_MS;
}

function accumulateFingerprint(
  map: Record<string, RankV2HiddenEntityFingerprint>,
  entityTarget: RankV2CredibilityEntityTarget,
  atomicId: string,
  verdict: RankV2BinaryVerdict,
): void {
  const cleanId = atomicId.trim();
  if (!cleanId || verdict === null) return;
  const existing = map[cleanId] ?? {
    entityTarget,
    atomicId: cleanId,
    positiveCount: 0,
    negativeCount: 0,
    totalCount: 0,
    positiveRatio: 0,
    publicSplitHidden: true as const,
  };
  const positiveCount = existing.positiveCount + (verdict === 'positive' ? 1 : 0);
  const negativeCount = existing.negativeCount + (verdict === 'negative' ? 1 : 0);
  const totalCount = positiveCount + negativeCount;
  map[cleanId] = {
    ...existing,
    positiveCount,
    negativeCount,
    totalCount,
    positiveRatio: totalCount > 0 ? round4(positiveCount / totalCount) : 0,
  };
}

const INDICATOR_TEXT: Record<RankV2CredibilityEntityTarget, RankV2BilingualMessage> = Object.freeze({
  CAPTAIN: { ar: 'مؤشر تقييم إعلان الكابتن (المعلن): عدم مطابقة في التنفيذ أو الخدمة المعلن عنها.', en: 'Captain Ad Rating indicator (Advertiser): mismatch between advertised service and execution.' },
  VEHICLE: { ar: 'مؤشر تقييم إعلان الكابتن (المركبة): عدم مطابقة حالة المركبة لما ورد في الإعلان.', en: 'Captain Ad Rating indicator (Vehicle): vehicle condition did not match the advertised listing.' },
  AD_CREDIBILITY: { ar: 'مؤشر مصداقية الإعلان ومطابقة الواقع: فجوة بين محتوى الإعلان والواقع التشغيلي.', en: 'Ad credibility & reality-match indicator: gap between ad listing content and reality.' },
});

function buildIndicatorText(entityTarget: RankV2CredibilityEntityTarget): RankV2BilingualMessage {
  return INDICATOR_TEXT[entityTarget];
}

export function evaluateHiddenAtomicCredibilityV23(
  events: readonly RankV2AtomicCredibilityEvent[],
  params: RankV2PostPurgeCredibilityParams,
  options?: RankV2EvaluationOptions,
): RankV2PostPurgeCredibilityResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  if (!featureEnabled) {
    return {
      engineVersion: 'V2.3-CREDIBILITY-PRIVACY', featureEnabled: false, publicTitle: RANK_V2_PUBLIC_CREDIBILITY_TITLE,
      publicSplitHidden: true, autoInterventionOnDivergence: false, captainFingerprints: {}, vehicleFingerprints: {},
      adCredibilityFingerprints: {}, eligiblePostPurgeCount: 0, deferredToNextWeekCount: 0,
      blindedTableStatus: 'ENGINE_DISABLED', blindedNegativeRows: [],
      explanation: {
        ar: 'محرك البصمة المخفية وبوابة الـ 72 ساعة (V2.3) معطّل افتراضياً لحين أمر التفعيل الرسمي.',
        en: 'Hidden atomic fingerprint & 72h purge privacy engine (V2.3) is disabled by default pending official activation.',
      },
    };
  }

  const minBatchSize = Math.max(1, Math.floor(params.minBatchSize ?? RANK_V2_BLINDED_TABLE_DEFAULT_MIN_BATCH));
  const captainFingerprints: Record<string, RankV2HiddenEntityFingerprint> = {};
  const vehicleFingerprints: Record<string, RankV2HiddenEntityFingerprint> = {};
  const adCredibilityFingerprints: Record<string, RankV2HiddenEntityFingerprint> = {};
  const candidateRows: RankV2BlindedAuditRow[] = [];
  const seenTripIds = new Set<string>();
  let eligiblePostPurgeCount = 0;
  let deferredToNextWeekCount = 0;

  for (const ev of events) {
    const cleanTripId = ev.tripId?.trim();
    if (!cleanTripId || seenTripIds.has(cleanTripId)) continue;
    seenTripIds.add(cleanTripId);

    if (!isEventEligiblePostPurge(ev, params.nowMs)) {
      deferredToNextWeekCount += 1;
      continue;
    }

    eligiblePostPurgeCount += 1;
    accumulateFingerprint(captainFingerprints, 'CAPTAIN', ev.captainAtomicId, ev.captainVerdict);
    accumulateFingerprint(vehicleFingerprints, 'VEHICLE', ev.vehicleAtomicId, ev.vehicleVerdict);
    if (ev.adListingAtomicId) {
      accumulateFingerprint(adCredibilityFingerprints, 'AD_CREDIBILITY', ev.adListingAtomicId, ev.adCredibilityVerdict ?? null);
    }

    const targets: Array<[RankV2CredibilityEntityTarget, RankV2BinaryVerdict | undefined]> = [
      ['CAPTAIN', ev.captainVerdict],
      ['VEHICLE', ev.vehicleVerdict],
      ['AD_CREDIBILITY', ev.adListingAtomicId ? ev.adCredibilityVerdict : null],
    ];
    for (const [target, verdict] of targets) {
      if (verdict === 'negative') {
        candidateRows.push({
          auditRefCode: generateOpaqueAuditRefCode(cleanTripId, target, params.auditSalt),
          entityTarget: target,
          verdict: 'negative',
          dateHidden: true,
          indicatorText: buildIndicatorText(target),
        });
      }
    }
  }

  const base = {
    engineVersion: 'V2.3-CREDIBILITY-PRIVACY' as const,
    featureEnabled: true,
    publicTitle: RANK_V2_PUBLIC_CREDIBILITY_TITLE,
    publicSplitHidden: true as const,
    autoInterventionOnDivergence: false as const,
    captainFingerprints,
    vehicleFingerprints,
    adCredibilityFingerprints,
    eligiblePostPurgeCount,
    deferredToNextWeekCount,
  };

  if (candidateRows.length === 0) {
    return {
      ...base, blindedTableStatus: 'EMPTY', blindedNegativeRows: [],
      explanation: deferredToNextWeekCount > 0
        ? { ar: 'توجد تقييمات لم تستوفِ مهلة تطهير 72 ساعة بعد؛ تم ترحيلها تلقائياً للأسبوع القادم حمايةً للخصوصية.', en: 'Recent ratings have not completed the 72h purge window; deferred automatically to next week for privacy.' }
        : { ar: 'لا توجد مؤشرات مصداقية إعلان سلبية مؤهلة بعد انقضاء مهلة التطهير (72 ساعة).', en: 'No negative ad credibility indicators eligible after the 72h purge window.' },
    };
  }

  if (eligiblePostPurgeCount < minBatchSize) {
    return {
      ...base, blindedTableStatus: 'BATCH_PRIVACY_HOLD', blindedNegativeRows: [],
      explanation: {
        ar: `تم حجز عرض الجدول المعتم مؤقتاً لحين بلوغ الحد الأدنى للدفعة (${minBatchSize} رحلات مطهّرة) منعاً لكشف هوية الراكب.`,
        en: `Blinded audit table temporarily held until the minimum purged batch (${minBatchSize} trips) is met to prevent rider identification.`,
      },
    };
  }

  return {
    ...base, blindedTableStatus: 'READY', blindedNegativeRows: candidateRows,
    explanation: {
      ar: 'جدول كشف مصداقية الإعلان المعتم جاهز بعد انقضاء 72 ساعة وحذف بيانات الرحلة (بلا تاريخ وبرموز مرجعية مشفرة).',
      en: 'Blinded post-purge ad credibility table ready after 72h trip deletion (no dates, salted opaque audit codes).',
    },
  };
}

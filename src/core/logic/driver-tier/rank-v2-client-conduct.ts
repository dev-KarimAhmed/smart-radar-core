import {
  RANK_ENGINE_V2_DEFAULT_ENABLED,
  type RankV2BilingualMessage,
  type RankV2EvaluationOptions,
} from './rank-v2-types';

export const RANK_V2_DISRUPTIVE_CLIENT_MIN_CAPTAINS = 2 as const;

export const RANK_V2_CLIENT_CONDUCT_DOC_POLICY: RankV2BilingualMessage = Object.freeze({
  ar: 'يُقاس هذا المؤشر بصفته تقييماً لسلوك العميل في الالتزام بما أعلن عنه الكابتن المعلن وعدم إساءة التصرف تجاه الخدمة أو مقدم الخدمة (مؤشر عميل مزعج)، ولا يُقيّم الراكب بصفته الشخصية، ولا يترتب عليه أي أثر مباشر أو غير مباشر على رتبة الكابتن.',
  en: 'This indicator evaluates client adherence to the advertiser captain’s listed terms and conduct toward the service or service provider (disruptive client indicator), not the rider personally, and has zero direct or indirect effect on captain rank.',
});

export type RankV2ClientConductCategory =
  | 'AD_TERMS_NON_COMPLIANCE'
  | 'SERVICE_MISCONDUCT'
  | 'PROVIDER_DISRESPECT';

export type RankV2ClientConductStatus =
  | 'ENGINE_DISABLED'
  | 'CLEAN'
  | 'INTERNAL_LOG_ONLY'
  | 'DISRUPTIVE_CLIENT_ALERT';

export interface RankV2ClientConductReport {
  reportId: string;
  riderAtomicId: string;
  reportingCaptainAtomicId: string;
  category: RankV2ClientConductCategory;
  verifiedAfterTripAgreement: boolean;
}

export interface RankV2ClientConductOptions extends RankV2EvaluationOptions {
  minIndependentCaptains?: number;
}

export interface RankV2ClientConductEvaluationResult {
  engineVersion: 'V2.3-CLIENT-CONDUCT';
  featureEnabled: boolean;
  riderAtomicId: string;
  status: RankV2ClientConductStatus;
  distinctCaptainReportsCount: number;
  minIndependentCaptainsRequired: number;
  visibleToOtherCaptains: boolean;
  eligibleForCorideSyncBridge: boolean;
  affectsCaptainRank: false;
  framingPolicy: RankV2BilingualMessage;
  badgeCopy: RankV2BilingualMessage | null;
  explanation: RankV2BilingualMessage;
}

export function evaluateClientConductIndicatorV23(
  riderAtomicId: string,
  reports: readonly RankV2ClientConductReport[],
  options?: RankV2ClientConductOptions,
): RankV2ClientConductEvaluationResult {
  const featureEnabled = options?.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const cleanRiderId = riderAtomicId.trim();
  const minRequired = Math.max(2, Math.floor(options?.minIndependentCaptains ?? RANK_V2_DISRUPTIVE_CLIENT_MIN_CAPTAINS));

  const base = {
    engineVersion: 'V2.3-CLIENT-CONDUCT' as const,
    riderAtomicId: cleanRiderId,
    minIndependentCaptainsRequired: minRequired,
    affectsCaptainRank: false as const,
    framingPolicy: RANK_V2_CLIENT_CONDUCT_DOC_POLICY,
  };

  if (!featureEnabled) {
    return {
      ...base,
      featureEnabled: false,
      status: 'ENGINE_DISABLED',
      distinctCaptainReportsCount: 0,
      visibleToOtherCaptains: false,
      eligibleForCorideSyncBridge: false,
      badgeCopy: null,
      explanation: {
        ar: 'وحدة مؤشر سلوك العميل تجاه الخدمة ومقدمها (V2.3) معطّلة افتراضياً لحين أمر التفعيل الرسمي.',
        en: 'Client service-conduct indicator module (V2.3) is disabled by default pending official activation.',
      },
    };
  }

  const distinctCaptains = new Set<string>();
  const seenReportIds = new Set<string>();

  for (const report of reports) {
    const cleanReportId = report.reportId?.trim();
    const cleanCapId = report.reportingCaptainAtomicId?.trim();
    if (!cleanReportId || !cleanCapId || seenReportIds.has(cleanReportId)) continue;
    seenReportIds.add(cleanReportId);
    if (report.verifiedAfterTripAgreement !== true) continue;
    if (report.riderAtomicId.trim() !== cleanRiderId) continue;
    distinctCaptains.add(cleanCapId);
  }

  const count = distinctCaptains.size;

  if (count === 0) {
    return {
      ...base,
      featureEnabled: true,
      status: 'CLEAN',
      distinctCaptainReportsCount: 0,
      visibleToOtherCaptains: false,
      eligibleForCorideSyncBridge: false,
      badgeCopy: null,
      explanation: {
        ar: 'سجل التزام العميل تجاه الخدمة ومقدميها سليم ولا توجد ملاحظات مسجلة.',
        en: 'Client service-conduct record is clean with no recorded compliance incidents.',
      },
    };
  }

  if (count < minRequired) {
    return {
      ...base,
      featureEnabled: true,
      status: 'INTERNAL_LOG_ONLY',
      distinctCaptainReportsCount: count,
      visibleToOtherCaptains: false,
      eligibleForCorideSyncBridge: false,
      badgeCopy: null,
      explanation: {
        ar: `تم توثيق ملاحظة فردية من كابتن واحد داخلياً فقط؛ لا يظهر التنبيه لبقية الكباتن أو للمزامنة قبل تأكيده من ${minRequired} كباتن مستقلين على الأقل.`,
        en: `Single captain report logged internally only; alert remains hidden from other captains and co-ride sync until confirmed by at least ${minRequired} independent captains.`,
      },
    };
  }

  return {
    ...base,
    featureEnabled: true,
    status: 'DISRUPTIVE_CLIENT_ALERT',
    distinctCaptainReportsCount: count,
    visibleToOtherCaptains: true,
    eligibleForCorideSyncBridge: true,
    badgeCopy: {
      ar: 'تنبيه التزام عميل: ملاحظات متكررة حول عدم الالتزام بما أعلن عنه المعلن أو سوء التصرف مع الخدمة ومقدمها.',
      en: 'Client conduct alert: repeated reports of non-compliance with advertised terms or misconduct toward the service/provider.',
    },
    explanation: {
      ar: `تحقق نصاب الكباتن المستقلين (${count} كباتن): تفعيل مؤشر عميل مزعج تجاه الخدمة ومقدمها للعرض الآمن للكباتن ولعقد النقل المشترك والمزامنة مستقبلاً دون أي أثر على رتبة الكابتن.`,
      en: `Independent captain threshold reached (${count} captains): disruptive-client service-conduct alert enabled for other captains and future co-ride sync bridge with zero captain-rank impact.`,
    },
  };
}

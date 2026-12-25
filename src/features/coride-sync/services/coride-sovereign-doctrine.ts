/**
 * Co-Ride Sync Sector — Single Source of Truth (SSOT) for Binkom's Sovereign Digital Advertising Network Doctrine.
 * 100% browser-safe (zero node:*, zero Buffer, zero LLM).
 * Reference: OP-CORIDE-0027 (SC55-CORIDE-0027) & Law 99 Deduplication Gate.
 */

export const CORIDE_SOVEREIGN_DOCTRINE_VERSION = 'BINKOM-AD-NETWORK-DOCTRINE-V1.0' as const;

export type CorideNetworkModel = 'DIGITAL_ADVERTISING_NETWORK';
export type CorideInteractionModel = 'AUTONOMOUS_REQUEST_OFFER_CONSENT_EXCHANGE';

export interface CorideDoctrineEnvelope {
  readonly doctrineVersion: typeof CORIDE_SOVEREIGN_DOCTRINE_VERSION;
  readonly networkModel: CorideNetworkModel;
  readonly interactionModel: CorideInteractionModel;
  readonly imposesPrices: false;
  readonly providesCaptainPricingVenue: true;
  readonly intervenesInDisputes: false;
  readonly imposesOperationalRestrictionsOnUsers: false;
  readonly penalizesUsers: false;
  readonly suppressesOrShadowbansUsers: false;
  readonly takesCommission: false;
  readonly platformCommissionPercent: 0;
  readonly platformImposedDiscountPercent: 0;
  readonly platformImposedPenaltyAmount: 0;
  readonly forcesUserCommitment: false;
  readonly publishesCaptainAvailabilityAdsAndRiderRequests: true;
  readonly mutualUserBlocksAreUserInitiatedNotPlatformSuppression: true;
  readonly riderNeverProposesOrNegotiatesPrice: true;
  readonly independentRiderRouteLinksPreserved: true;
  readonly overlapDiscountDefinedByCaptainOnly: true;
}

export interface CorideSovereignAdNetworkDoctrine extends CorideDoctrineEnvelope {
  readonly clausesArabic: readonly string[];
  readonly overlapIndependenceClauseArabic: string;
  readonly arabicSummary: string;
  readonly shortBadgeText: string;
}

export interface CorideDoctrineComplianceResult {
  readonly compliant: boolean;
  readonly doctrineVersion: typeof CORIDE_SOVEREIGN_DOCTRINE_VERSION;
  readonly violations: readonly string[];
}

const DOCTRINE_ENVELOPE_SINGLETON: CorideDoctrineEnvelope = Object.freeze({
  doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
  networkModel: 'DIGITAL_ADVERTISING_NETWORK',
  interactionModel: 'AUTONOMOUS_REQUEST_OFFER_CONSENT_EXCHANGE',
  imposesPrices: false,
  providesCaptainPricingVenue: true,
  intervenesInDisputes: false,
  imposesOperationalRestrictionsOnUsers: false,
  penalizesUsers: false,
  suppressesOrShadowbansUsers: false,
  takesCommission: false,
  platformCommissionPercent: 0,
  platformImposedDiscountPercent: 0,
  platformImposedPenaltyAmount: 0,
  forcesUserCommitment: false,
  publishesCaptainAvailabilityAdsAndRiderRequests: true,
  mutualUserBlocksAreUserInitiatedNotPlatformSuppression: true,
  riderNeverProposesOrNegotiatesPrice: true,
  independentRiderRouteLinksPreserved: true,
  overlapDiscountDefinedByCaptainOnly: true,
});

const CLAUSES_ARABIC: readonly string[] = Object.freeze([
  'شبكة بينكم لا تفرض أسعارًا، بل تؤسس مواطن وبورصة التسعير للكابتن.',
  'الشبكة لا تتدخل في فض النزاعات بين المستخدمين.',
  'الشبكة لا تفرض قيودًا تشغيلية على المستخدم.',
  'الشبكة لا تعاقب ولا تحجب ولا تأخذ عمولات (0%).',
  'شبكة بينكم شبكة إعلانات رقمية يعلن الكابتن فيها تفرّغه وبحثه عن ركاب، ويتلقف الركاب الإعلانات عبر طلباتهم ويختارون من بورصة أسعار الكباتن.',
  'رفع الطلب واستقباله والموافقة بين الكابتن والراكب تتم بشكل ذاتي ضمن المنظومة الإلكترونية لبينكم.',
  'شبكة بينكم لا تلزم أي مستخدم على الالتزام ولا تعاقب، وتقتصر بنيتها الحالية على نشر إعلانات الكباتن والركاب وتمكين الاطلاع على عروض الأسعار.',
]);

const OVERLAP_INDEPENDENCE_CLAUSE_ARABIC =
  'كل راكب يؤسس رحلته برابط مساره المستقل (بداية ونهاية وقيمة منفصلة)، وتُدمج المسارات عند الكابتن مع تطبيق نسب خصم الكابتن حصراً على مقاطع التقاطع المشتركة دون أي تقديم أو تفاوض سعري من الراكب.';

export const CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE: CorideSovereignAdNetworkDoctrine = Object.freeze({
  ...DOCTRINE_ENVELOPE_SINGLETON,
  clausesArabic: CLAUSES_ARABIC,
  overlapIndependenceClauseArabic: OVERLAP_INDEPENDENCE_CLAUSE_ARABIC,
  arabicSummary:
    'شبكة بينكم شبكة إعلانات رقمية لنشر إعلانات تفرّغ الكباتن وطلبات الركاب وإتاحة الاطلاع على بورصة أسعار الكباتن: لا تفرض أسعارًا، لا تأخذ عمولات (0%)، لا تتدخل في فض النزاعات، لا تفرض قيودًا تشغيلية، لا تحجب، ولا تلزم أو تعاقب أي مستخدم؛ ويتم رفع الطلب واستقباله والموافقة بين الطرفين ذاتيًا.',
  shortBadgeText:
    'شبكة إعلانات رقمية · بورصة أسعار الكباتن · 0% عمولة · لا فرض أسعار ولا قيود تشغيلية ولا إلزام ولا عقوبات ولا تدخل في النزاعات',
});

/** Returns the deeply frozen single-source Sovereign Digital Advertising Network Doctrine. */
export function getCorideSovereignAdNetworkDoctrine(): CorideSovereignAdNetworkDoctrine {
  return CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE;
}

/** Returns a compact deeply frozen doctrine envelope suitable for API responses, controls, and audit metadata. */
export function buildCorideDoctrineEnvelope(): CorideDoctrineEnvelope {
  return DOCTRINE_ENVELOPE_SINGLETON;
}

/**
 * Deterministic zero-LLM validator verifying that any Co-Ride Sync metadata or operation output
 * strictly respects all 7 clauses of Binkom's Sovereign Digital Advertising Network Doctrine.
 */
export function assertCorideDoctrineCompliantMetadata(
  meta: Record<string, unknown> | null | undefined,
): CorideDoctrineComplianceResult {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return Object.freeze({
      compliant: false,
      doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
      violations: Object.freeze(['INVALID_DOCTRINE_METADATA_OBJECT']),
    });
  }

  const violations: string[] = [];

  const checkMustBeFalse = (key: string, code: string) => {
    if (key in meta && meta[key] !== false) violations.push(code);
  };
  const checkMustBeTrue = (key: string, code: string) => {
    if (key in meta && meta[key] !== true) violations.push(code);
  };
  const checkMustBeZero = (key: string, code: string) => {
    if (key in meta && (typeof meta[key] !== 'number' || !Number.isFinite(meta[key]) || meta[key] !== 0)) {
      violations.push(code);
    }
  };

  if ('networkModel' in meta && meta.networkModel !== 'DIGITAL_ADVERTISING_NETWORK') {
    violations.push('INVALID_NETWORK_MODEL');
  }
  if ('interactionModel' in meta && meta.interactionModel !== 'AUTONOMOUS_REQUEST_OFFER_CONSENT_EXCHANGE') {
    violations.push('INVALID_INTERACTION_MODEL');
  }

  checkMustBeFalse('imposesPrices', 'PLATFORM_PRICE_IMPOSITION_FORBIDDEN');
  checkMustBeTrue('providesCaptainPricingVenue', 'CAPTAIN_PRICING_VENUE_REQUIRED');
  checkMustBeFalse('intervenesInDisputes', 'DISPUTE_INTERVENTION_FORBIDDEN');
  checkMustBeFalse('imposesOperationalRestrictionsOnUsers', 'OPERATIONAL_RESTRICTIONS_FORBIDDEN');
  checkMustBeFalse('penalizesUsers', 'USER_PENALTIES_FORBIDDEN');
  checkMustBeFalse('suppressesOrShadowbansUsers', 'USER_SUPPRESSION_FORBIDDEN');
  checkMustBeFalse('takesCommission', 'PLATFORM_COMMISSION_FORBIDDEN');
  checkMustBeFalse('forcesUserCommitment', 'FORCED_COMMITMENT_FORBIDDEN');

  checkMustBeTrue('riderNeverProposesOrNegotiatesPrice', 'RIDER_PRICE_PROPOSAL_OR_NEGOTIATION_FORBIDDEN');
  checkMustBeTrue('independentRiderRouteLinksPreserved', 'INDEPENDENT_RIDER_ROUTE_LINKS_REQUIRED');
  checkMustBeTrue('overlapDiscountDefinedByCaptainOnly', 'CAPTAIN_ONLY_OVERLAP_DISCOUNT_REQUIRED');

  checkMustBeZero('platformCommissionPercent', 'NON_ZERO_PLATFORM_COMMISSION_FORBIDDEN');
  checkMustBeZero('platformImposedDiscountPercent', 'NON_ZERO_PLATFORM_DISCOUNT_FORBIDDEN');
  checkMustBeZero('platformImposedPenaltyAmount', 'NON_ZERO_PLATFORM_PENALTY_FORBIDDEN');

  return Object.freeze({
    compliant: violations.length === 0,
    doctrineVersion: CORIDE_SOVEREIGN_DOCTRINE_VERSION,
    violations: Object.freeze(violations),
  });
}

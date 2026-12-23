import { RANK_ENGINE_V2_DEFAULT_ENABLED, type RankV2BilingualMessage } from './rank-v2-types';

/** Locked constitutional trip rule: mutually agreed & entered execution (even if incomplete) OR completed. */
export const QUALIFIED_TRIP_MODE = 'AGREED_EXECUTION_OR_COMPLETED' as const;
export const MIN_REAL_TRIPS_FOR_QUALIFICATION = 1 as const;

export const REFERRAL_V2_CONSTITUTIONAL_INVARIANTS = Object.freeze({
  allowedInviteeRole: 'RIDER' as const,
  captainToCaptainDeferredBlocked: true as const,
  zeroTripSignupActiveWindowDays: 0 as const,
  adViewCountsAsActivity: false as const,
  linkFavoriteSeedLifetimeScope: 'NETWORK_WIDE_ONCE' as const,
  qualifiedCreditLifetimeScope: 'NETWORK_WIDE_ONCE' as const,
  riderManualFavoriteAlwaysAllowed: true as const,
  favoritesDecoupledFromLink: true as const,
  qualifiedTripMode: QUALIFIED_TRIP_MODE,
});

export type ReferralV2ActorRole = 'RIDER' | 'CAPTAIN' | 'DRIVER' | 'ADMIN' | 'UNKNOWN';

export type QualifiedReferralStatus =
  | 'ENGINE_DISABLED'
  | 'CAPTAIN_TO_CAPTAIN_DEFERRED_BLOCKED'
  | 'ROLE_NOT_ELIGIBLE'
  | 'SELF_REFERRAL_BLOCKED'
  | 'ACCOUNT_OR_BLOCK_RESTRICTED'
  | 'LINK_FAVORITE_AND_CREDIT_ALREADY_CONSUMED_NETWORK_WIDE'
  | 'PENDING_FIRST_REAL_TRIP'
  | 'QUALIFIED_SUBSCRIBER_CREDITED';

export interface QualifiedReferralInput {
  captainAtomicId: string;
  inviteeAtomicId: string;
  inviteeRole: ReferralV2ActorRole;
  isSelfReferral?: boolean;
  isBlockedOrRestricted?: boolean;
  /** Mutually agreed trips that entered execution (even if not completed for any reason). */
  agreedExecutionUncompletedTripsCount: number;
  /** Completed trips count. */
  completedTripsCount: number;
  /** Explicitly ignored: ad views / client pings never qualify or activate a subscriber. */
  adViewsOrClientPingsCount?: number;
  /** Network-wide map of riderAtomicId -> first captainAtomicId that seeded the one-time link favorite. */
  networkWideLinkCaptainByRider: Readonly<Record<string, string>>;
  /** Network-wide list of riderAtomicIds already credited once lifetime-wide as qualified subscribers. */
  networkWideCreditedRiderIds: readonly string[];
}

export interface QualifiedReferralOptions {
  /** Defaults to RANK_ENGINE_V2_DEFAULT_ENABLED (false). */
  featureEnabled?: boolean;
}

export interface QualifiedReferralEvaluationResult {
  engineVersion: 'V2.4';
  featureEnabled: boolean;
  status: QualifiedReferralStatus;
  qualifiedTripMode: typeof QUALIFIED_TRIP_MODE;
  isQualifiedSubscriber: boolean;
  countsTowardExpansion: boolean;
  isActiveByRealTrip: boolean;
  linkFavoriteSeedGranted: boolean;
  riderManualFavoriteAllowed: true;
  favoritesDecoupled: true;
  qualifiedRealTripsCount: number;
  updatedLinkCaptainByRider: Readonly<Record<string, string>>;
  updatedNetworkWideCreditedRiderIds: readonly string[];
  explanation: RankV2BilingualMessage;
}

export interface ManualFavoriteChoiceResult {
  allowed: boolean;
  reasonCode: 'MANUAL_FAVORITE_ALLOWED' | 'SELF_FAVORITE_BLOCKED' | 'ACCOUNT_OR_BLOCK_RESTRICTED';
  unaffectedByInviteLinkHistory: true;
  explanation: RankV2BilingualMessage;
}

const MESSAGES: Record<QualifiedReferralStatus, RankV2BilingualMessage> = {
  ENGINE_DISABLED: {
    ar: 'محرك تأهيل رابط الدعوة (V2.4) معزول ومقفل افتراضياً لحين التفعيل الرسمي.',
    en: 'Invite-link qualification engine (V2.4) is isolated and disabled by default until official activation.',
  },
  CAPTAIN_TO_CAPTAIN_DEFERRED_BLOCKED: {
    ar: 'دعوة الكابتن للكابتن مؤجلة حالياً؛ رابط الدعوة مخصص للراكب المستخدم فقط.',
    en: 'Captain-to-captain invitations are currently deferred; invite links are restricted to riders only.',
  },
  ROLE_NOT_ELIGIBLE: {
    ar: 'الدور غير مؤهل؛ يُقبل الراكب المستخدم فقط عبر رابط الدعوة.',
    en: 'Role is not eligible; only rider accounts qualify through an invite link.',
  },
  SELF_REFERRAL_BLOCKED: {
    ar: 'يُحظر احتساب الدعوة الذاتية لنفس الحساب.',
    en: 'Self-referral for the same account is blocked.',
  },
  ACCOUNT_OR_BLOCK_RESTRICTED: {
    ar: 'تعذر التأهيل لوجود حظر متبادل أو تقييد على أحد الحسابين.',
    en: 'Qualification blocked due to a mutual block or account restriction.',
  },
  LINK_FAVORITE_AND_CREDIT_ALREADY_CONSUMED_NETWORK_WIDE: {
    ar: 'تم اعتماد مفضلة الرابط واحتساب هذا الراكب مسبقاً على مستوى الشبكة؛ لا تتكرر المفضلة من الرابط ولا يُعاد احتسابه عند فك الربط أو عبر كابتن آخر، مع بقاء حرية الراكب الكاملة في اختيار أي كابتن مفضلة يدوياً.',
    en: 'Invite-link favorite and subscriber credit were already consumed network-wide; neither repeats on unlink/re-link or via another captain link, while the rider stays fully free to manually favorite any captain.',
  },
  PENDING_FIRST_REAL_TRIP: {
    ar: 'الاشتراك مسجّل كمفضلة رابط أولية لمرة واحدة، وبانتظار إتمام أول رحلة حقيقية (بعد الموافقة المتبادلة والتنفيذ أو الاكتمال) لاعتماده كمشترك مؤهل.',
    en: 'Registration recorded with one-time initial link favorite, pending the first real trip (mutually agreed execution or completed) to qualify.',
  },
  QUALIFIED_SUBSCRIBER_CREDITED: {
    ar: 'مشترك مؤهل معتمد لمرة واحدة (راكب حقيقي برحلة موثقة بعد الاتفاق والتنفيذ أو الاكتمال وبلا تكرار) مع بقاء حرية المفضلة مستقلة.',
    en: 'Qualified subscriber credited once (verified rider with an agreed-execution or completed trip and no duplication) while keeping favorites independent.',
  },
};

const nonNegInt = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

function buildResult(
  status: QualifiedReferralStatus,
  featureEnabled: boolean,
  p: Pick<
    QualifiedReferralEvaluationResult,
    | 'isQualifiedSubscriber'
    | 'countsTowardExpansion'
    | 'isActiveByRealTrip'
    | 'linkFavoriteSeedGranted'
    | 'qualifiedRealTripsCount'
    | 'updatedLinkCaptainByRider'
    | 'updatedNetworkWideCreditedRiderIds'
  >,
): QualifiedReferralEvaluationResult {
  return {
    engineVersion: 'V2.4',
    featureEnabled,
    status,
    qualifiedTripMode: QUALIFIED_TRIP_MODE,
    ...p,
    riderManualFavoriteAllowed: true,
    favoritesDecoupled: true,
    explanation: MESSAGES[status],
  };
}

/**
 * Pure constitutional evaluator for Invite Link & Qualified Subscriber (PKG-01-V2.4).
 * Closes the 3 verified gaps: (1) RIDER-only & blocks CAPTAIN_TO_CAPTAIN,
 * (2) eliminates the 10-day zero-trip illusion (requires >= 1 agreed-execution or completed trip),
 * (3) enforces network-wide 1-time link favorite & credit while keeping manual favorites 100% free.
 */
export function evaluateQualifiedReferral(
  input: QualifiedReferralInput,
  options: QualifiedReferralOptions = {},
): QualifiedReferralEvaluationResult {
  const featureEnabled = options.featureEnabled ?? RANK_ENGINE_V2_DEFAULT_ENABLED;
  const linkMap = input.networkWideLinkCaptainByRider;
  const creditedList = input.networkWideCreditedRiderIds;
  const realTripsCount =
    nonNegInt(input.agreedExecutionUncompletedTripsCount) + nonNegInt(input.completedTripsCount);

  const blocked = {
    isQualifiedSubscriber: false,
    countsTowardExpansion: false,
    isActiveByRealTrip: false,
    linkFavoriteSeedGranted: false,
    qualifiedRealTripsCount: realTripsCount,
    updatedLinkCaptainByRider: linkMap,
    updatedNetworkWideCreditedRiderIds: creditedList,
  };

  if (!featureEnabled) return buildResult('ENGINE_DISABLED', false, blocked);
  if (input.inviteeRole === 'CAPTAIN' || input.inviteeRole === 'DRIVER') {
    return buildResult('CAPTAIN_TO_CAPTAIN_DEFERRED_BLOCKED', true, blocked);
  }
  if (input.inviteeRole !== 'RIDER') return buildResult('ROLE_NOT_ELIGIBLE', true, blocked);

  const captainKey = input.captainAtomicId.trim();
  const riderKey = input.inviteeAtomicId.trim();
  if (!captainKey || !riderKey || input.isSelfReferral || captainKey === riderKey) {
    return buildResult('SELF_REFERRAL_BLOCKED', true, blocked);
  }
  if (input.isBlockedOrRestricted) return buildResult('ACCOUNT_OR_BLOCK_RESTRICTED', true, blocked);

  const creditedSet = new Set(creditedList.map((id) => id.trim()).filter(Boolean));
  const existingLinkCaptain = linkMap[riderKey]?.trim() || null;

  // Network-wide lifetime lock: never repeat link-favorite or credit on unlink/re-link OR another captain's link.
  if (creditedSet.has(riderKey) || (existingLinkCaptain !== null && existingLinkCaptain !== captainKey)) {
    return buildResult('LINK_FAVORITE_AND_CREDIT_ALREADY_CONSUMED_NETWORK_WIDE', true, blocked);
  }

  const isFirstLinkSeed = existingLinkCaptain === null;
  const updatedLinkMap: Readonly<Record<string, string>> = isFirstLinkSeed
    ? Object.freeze({ ...linkMap, [riderKey]: captainKey })
    : linkMap;

  if (realTripsCount < MIN_REAL_TRIPS_FOR_QUALIFICATION) {
    return buildResult('PENDING_FIRST_REAL_TRIP', true, {
      ...blocked,
      linkFavoriteSeedGranted: isFirstLinkSeed,
      updatedLinkCaptainByRider: updatedLinkMap,
    });
  }

  return buildResult('QUALIFIED_SUBSCRIBER_CREDITED', true, {
    isQualifiedSubscriber: true,
    countsTowardExpansion: true,
    isActiveByRealTrip: true,
    linkFavoriteSeedGranted: isFirstLinkSeed,
    qualifiedRealTripsCount: realTripsCount,
    updatedLinkCaptainByRider: updatedLinkMap,
    updatedNetworkWideCreditedRiderIds: Object.freeze([...creditedSet, riderKey]),
  });
}

/** Enforces rider sovereignty: a rider can always manually choose any non-blocked captain as a favorite. */
export function evaluateManualRiderFavoriteChoice(params: {
  riderAtomicId: string;
  targetCaptainAtomicId: string;
  isBlockedOrRestricted?: boolean;
}): ManualFavoriteChoiceResult {
  const riderKey = params.riderAtomicId.trim();
  const captainKey = params.targetCaptainAtomicId.trim();
  if (!riderKey || !captainKey || riderKey === captainKey) {
    return {
      allowed: false,
      reasonCode: 'SELF_FAVORITE_BLOCKED',
      unaffectedByInviteLinkHistory: true,
      explanation: { ar: 'لا يمكن إضافة نفس الحساب إلى المفضلة.', en: 'Cannot add the same account to favorites.' },
    };
  }
  if (params.isBlockedOrRestricted) {
    return {
      allowed: false,
      reasonCode: 'ACCOUNT_OR_BLOCK_RESTRICTED',
      unaffectedByInviteLinkHistory: true,
      explanation: {
        ar: 'تعذرت الإضافة للمفضلة لوجود حظر أو تقييد نشط.',
        en: 'Cannot add to favorites due to an active block or restriction.',
      },
    };
  }
  return {
    allowed: true,
    reasonCode: 'MANUAL_FAVORITE_ALLOWED',
    unaffectedByInviteLinkHistory: true,
    explanation: {
      ar: 'للراكب كامل الحرية في اختيار أي كابتن مفضلة يدوياً في أي وقت وبمعزل عن تاريخ رابط الدعوة.',
      en: 'The rider has full freedom to manually choose any captain as a favorite at any time, independent of invite-link history.',
    },
  };
}

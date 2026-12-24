// V2.50 (Bridge B) Isolated Pure Engine: Cross-Group Same-District Captain Ad Invitations
// Rules: Individual Captain Accept/Reject ONLY, Captain Ads ONLY (blocks corporate 5/10/20/25/50 ads),
//        HOME_DISTRICT_ONLY, Anti-Spam (20/day, 7d expiry, no re-invite after reject), Zero Third Layer.
// SUPABASE POSTGRESQL ONLY | LAW (99) | FLAG OFF BY DEFAULT | <= 250 LINES
import { hasMutualBlockedPair } from './rank-v2-captain-peer-guards';

export type CaptainGroupAdSource = 'CAPTAIN_SELF_AD' | 'CAPTAIN_MARKETER_CAMPAIGN';
export type CaptainGroupAdInvitationStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';

export const GROUP_AD_INVITATION_INVARIANTS = {
  featureEnabledByDefault: false,
  crossGroupSameDistrictAllowed: true,
  createsThirdLayer: false,
  individualCaptainDecisionOnly: true,
  corporateCompanyAdsAllowed: false,
  walletScope: 'HOME_DISTRICT_ONLY',
  minSameDistrictMembers: 2,
  dailySendCapPerCaptain: 20,
  invitationExpiryDays: 7,
  reinviteAfterRejectBlocked: true,
  optOutBlocksRiderPhones: false,
  writesToMyRecordsLegalConsent: false,
  penaltyApplied: 0,
} as const;

export interface GroupAdCandidate {
  adId: string;
  adSource: CaptainGroupAdSource;
  ownerRole: 'CAPTAIN' | 'DRIVER' | 'ADVERTISER' | 'ADMIN' | 'RIDER';
  ownerDistrictId: number | null;
  ownerRestricted?: boolean;
  isLiveActive: boolean;
}

export interface GroupAdInviteSendInput {
  enabled?: boolean;
  senderCaptainId: string;
  senderDistrictId: number | null;
  senderRestricted?: boolean;
  senderConsentedInGroup: boolean;
  dailyInvitesSentLast24h: number;
  ad: GroupAdCandidate;
  targetGroupAnchorId: string;
  targetGroupMembers: ReadonlyArray<{
    captainId: string;
    districtId: number | null;
    activeConsented: boolean;
    restricted?: boolean;
    alreadyOptedIn?: boolean;
    previouslyRejected?: boolean;
  }>;
  blockedPairs?: ReadonlyArray<readonly [string, string]>;
}

export interface GroupAdInviteSendResult {
  allowed: boolean;
  reason:
    | 'FEATURE_DISABLED'
    | 'ACCOUNT_RESTRICTED'
    | 'HOME_DISTRICT_REQUIRED'
    | 'SENDER_CONSENT_REQUIRED'
    | 'CAPTAIN_AD_NOT_ELIGIBLE_IN_DISTRICT'
    | 'USER_BLOCK_ACTIVE'
    | 'DAILY_CAP_REACHED'
    | 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED'
    | 'NO_ELIGIBLE_RECIPIENTS'
    | 'SENT';
  eligibleRecipientIds: string[];
  createsThirdLayer: false;
  penaltyApplied: 0;
}


export function isCaptainGroupAdEligiblePure(ad: GroupAdCandidate, requiredDistrictId: number | null): boolean {
  if (requiredDistrictId == null || !ad.isLiveActive || ad.ownerRestricted) return false;
  if (ad.ownerRole !== 'CAPTAIN' && ad.ownerRole !== 'DRIVER') return false;
  return ad.ownerDistrictId === requiredDistrictId;
}

export function evaluateSendGroupAdInvitation(params: GroupAdInviteSendInput): GroupAdInviteSendResult {
  const fail = (reason: GroupAdInviteSendResult['reason']): GroupAdInviteSendResult => ({
    allowed: false, reason, eligibleRecipientIds: [], createsThirdLayer: false, penaltyApplied: 0,
  });
  if (params.enabled !== true) return fail('FEATURE_DISABLED');
  if (params.senderRestricted) return fail('ACCOUNT_RESTRICTED');
  if (params.senderDistrictId == null) return fail('HOME_DISTRICT_REQUIRED');
  if (!params.senderConsentedInGroup) return fail('SENDER_CONSENT_REQUIRED');
  if (!isCaptainGroupAdEligiblePure(params.ad, params.senderDistrictId)) return fail('CAPTAIN_AD_NOT_ELIGIBLE_IN_DISTRICT');
  if (hasMutualBlockedPair(params.senderCaptainId, params.targetGroupAnchorId, params.blockedPairs)) return fail('USER_BLOCK_ACTIVE');
  if (params.dailyInvitesSentLast24h >= GROUP_AD_INVITATION_INVARIANTS.dailySendCapPerCaptain) return fail('DAILY_CAP_REACHED');

  const sameDistrictMembers = params.targetGroupMembers.filter(
    (m) =>
      m.activeConsented &&
      !m.restricted &&
      m.districtId === params.senderDistrictId &&
      !hasMutualBlockedPair(params.targetGroupAnchorId, m.captainId, params.blockedPairs),
  );
  if (sameDistrictMembers.length < GROUP_AD_INVITATION_INVARIANTS.minSameDistrictMembers) {
    return fail('MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED');
  }

  const recipients = Array.from(
    new Set(
      sameDistrictMembers
        .filter(
          (m) =>
            m.captainId !== params.senderCaptainId &&
            !m.alreadyOptedIn &&
            !m.previouslyRejected &&
            !hasMutualBlockedPair(params.senderCaptainId, m.captainId, params.blockedPairs),
        )
        .map((m) => m.captainId),
    ),
  );
  if (recipients.length === 0) return fail('NO_ELIGIBLE_RECIPIENTS');
  return { allowed: true, reason: 'SENT', eligibleRecipientIds: recipients, createsThirdLayer: false, penaltyApplied: 0 };
}

export interface GroupAdInviteRespondInput {
  enabled?: boolean;
  callerCaptainId: string;
  callerDistrictId: number | null;
  callerRestricted?: boolean;
  callerActiveInTargetGroup: boolean;
  invitation: {
    adId: string;
    senderCaptainId: string;
    recipientCaptainId: string;
    targetGroupAnchorId: string;
    districtId: number;
    status: CaptainGroupAdInvitationStatus;
    isExpired: boolean;
  };
  ad: GroupAdCandidate;
  accept: boolean;
  sameDistrictGroupMembersCount: number;
  otherActiveDistinctAdsInWallet: number;
  blockedPairs?: ReadonlyArray<readonly [string, string]>;
}

export interface GroupAdInviteRespondResult {
  allowed: boolean;
  nextStatus: CaptainGroupAdInvitationStatus | 'UNCHANGED';
  reason:
    | 'FEATURE_DISABLED'
    | 'ACCOUNT_RESTRICTED'
    | 'NOT_RECIPIENT_INDIVIDUAL_ONLY'
    | 'ALREADY_PROCESSED'
    | 'EXPIRED'
    | 'REJECTED_CLEANLY'
    | 'HOME_DISTRICT_MISMATCH'
    | 'USER_BLOCK_ACTIVE'
    | 'NOT_ACTIVE_GROUP_MEMBER'
    | 'CAPTAIN_AD_NOT_ELIGIBLE_IN_DISTRICT'
    | 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED'
    | 'GROUP_WALLET_CAPACITY_REACHED'
    | 'ACCEPTED';
  individualDecisionOnly: true;
  blocksRiderPhones: false;
  deductsCorporateWallet: false;
  penaltyApplied: 0;
}

export function evaluateRespondGroupAdInvitation(params: GroupAdInviteRespondInput): GroupAdInviteRespondResult {
  const base = { individualDecisionOnly: true as const, blocksRiderPhones: false as const, deductsCorporateWallet: false as const, penaltyApplied: 0 as const };
  if (params.enabled !== true) return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'FEATURE_DISABLED' };
  if (params.callerRestricted) return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'ACCOUNT_RESTRICTED' };
  if (params.callerCaptainId !== params.invitation.recipientCaptainId) return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'NOT_RECIPIENT_INDIVIDUAL_ONLY' };
  if (params.invitation.status !== 'PENDING') return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'ALREADY_PROCESSED' };
  if (params.invitation.isExpired) return { ...base, allowed: false, nextStatus: 'EXPIRED', reason: 'EXPIRED' };
  if (!params.accept) return { ...base, allowed: true, nextStatus: 'REJECTED', reason: 'REJECTED_CLEANLY' };
  if (params.callerDistrictId == null || params.callerDistrictId !== params.invitation.districtId) return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'HOME_DISTRICT_MISMATCH' };
  if (
    hasMutualBlockedPair(params.callerCaptainId, params.invitation.senderCaptainId, params.blockedPairs) ||
    hasMutualBlockedPair(params.callerCaptainId, params.invitation.targetGroupAnchorId, params.blockedPairs)
  ) {
    return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'USER_BLOCK_ACTIVE' };
  }
  if (!params.callerActiveInTargetGroup) return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'NOT_ACTIVE_GROUP_MEMBER' };
  if (!isCaptainGroupAdEligiblePure(params.ad, params.callerDistrictId)) return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'CAPTAIN_AD_NOT_ELIGIBLE_IN_DISTRICT' };
  if (params.sameDistrictGroupMembersCount < GROUP_AD_INVITATION_INVARIANTS.minSameDistrictMembers) {
    return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED' };
  }
  if (params.otherActiveDistinctAdsInWallet >= params.sameDistrictGroupMembersCount) {
    return { ...base, allowed: false, nextStatus: 'UNCHANGED', reason: 'GROUP_WALLET_CAPACITY_REACHED' };
  }
  return { ...base, allowed: true, nextStatus: 'ACCEPTED', reason: 'ACCEPTED' };
}

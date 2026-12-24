export {
  claimCaptainReferral,
  claimServerPendingReferral,
  removeCaptainReferral,
  getRiderLinkedCaptain,
  getCaptainReferredRiders,
  getCaptainFavoriteRiders,
  storePendingCaptainReferral,
  getPendingCaptainReferral,
  clearPendingCaptainReferral,
  removeReferralParamFromUrl,
  buildCaptainReferralLink,
} from './services/captain-referral';

export type {
  ClaimReferralResult,
  LinkedCaptainInfo,
  ReferredRiderInfo,
} from './services/referral-types';

export {
  acceptCaptainGroupInvitation,
  leaveCaptainAdvertisingGroup,
  fetchCaptainLegalConsentRecords,
  fetchCaptainPeerInvitations,
  syncCaptainPeerQualificationStage,
} from './services/captain-peer-linking';

export type {
  AcceptCaptainGroupConsentResult,
  LeaveCaptainGroupResult,
  CaptainLegalConsentRecord,
  CaptainPeerInvitationRow,
  SyncCaptainQualificationResult,
} from './services/captain-peer-linking';

export {
  fetchTwoLayerCaptainGroup,
  requestCaptainBlueGroupJoin,
  cancelCaptainBlueGroupJoin,
  fetchCaptainBlueGroupJoinRequests,
  reviewCaptainBlueGroupJoin,
  fetchCaptainGroupAdvertisingAudienceCount,
  fetchCaptainGroupWalletSummary,
  setCaptainGroupAdParticipation,
} from './services/captain-group-spread';

export type {
  TwoLayerCaptainGroupMemberRow,
  TwoLayerCaptainGroupResponse,
  BlueJoinRequestResult,
  BlueJoinCancelResult,
  BlueJoinPendingItem,
  BlueJoinRequestsListResult,
  BlueJoinReviewResponse,
  CaptainGroupAdvertisingAudienceCountResult,
  CaptainGroupWalletSummaryResult,
  CaptainGroupAdParticipationResult,
} from './services/captain-group-spread';

export {
  sendCaptainGroupAdInvitation,
  respondCaptainGroupAdInvitation,
  cancelCaptainGroupAdInvitation,
  fetchCaptainGroupAdInboxAndActiveAds,
} from './services/captain-group-ad-invitations';

export type {
  SendGroupAdInvitationResult,
  RespondGroupAdInvitationResult,
  CancelGroupAdInvitationResult,
  IncomingGroupAdInvitationItem,
  OutgoingGroupAdInvitationItem,
  ActiveGroupWalletAdItem,
  GroupAdInboxAndActiveAdsResult,
} from './services/captain-group-ad-invitations';

import {
  claimCaptainReferral,
  claimServerPendingReferral,
  storePendingCaptainReferral,
  getPendingCaptainReferral,
  clearPendingCaptainReferral,
  removeReferralParamFromUrl,
} from './services/captain-referral';

export function capturePendingReferralFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const ref = (params.get('ref') || params.get('captain') || '').trim();
    if (ref) {
      storePendingCaptainReferral(ref);
      return ref;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function claimPendingReferralOnRegistration(
  targetRole: 'rider' | 'driver',
  explicitRef?: string,
): Promise<void> {
  if (targetRole !== 'rider' && targetRole !== 'driver') return;

  const queryRef =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('ref') ||
        new URLSearchParams(window.location.search).get('captain')
      : null;
  const sessionRef =
    typeof window !== 'undefined'
      ? window.sessionStorage.getItem('radar_newly_registered_referral')
      : null;
  const refCode = (explicitRef || getPendingCaptainReferral() || sessionRef || queryRef || '').trim();

  try {
    // 1. The server-side pending referral (stored by /api/auth/register) is the source of truth.
    let claimResult = await claimServerPendingReferral();
    // 2. Fallback to the browser-stored code (older accounts, or the RPC not deployed yet).
    if (!claimResult.success && refCode && claimResult.error !== 'already_linked_to_other_captain') {
      claimResult = await claimCaptainReferral(refCode);
    }
    if (claimResult.success && typeof window !== 'undefined') {
      window.sessionStorage.setItem('radar_just_linked_captain_name', claimResult.captain_name || '');
    }
  } catch {
    // non-fatal during signup
  } finally {
    clearPendingCaptainReferral();
    removeReferralParamFromUrl();
    if (typeof window !== 'undefined') {
      window.sessionStorage.removeItem('radar_newly_registered_referral');
      window.dispatchEvent(new CustomEvent('radar_favorites_updated'));
    }
  }
}

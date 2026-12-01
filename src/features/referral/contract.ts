export {
  claimCaptainReferral,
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

import {
  claimCaptainReferral,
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
  if (!refCode) return;

  try {
    const claimResult = await claimCaptainReferral(refCode);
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

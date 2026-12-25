import { supabase } from '@/lib/supabase-client';
import { dexieDb } from '@/lib/dexie-db';
import type { ClaimReferralResult, LinkedCaptainInfo, ReferredRiderInfo } from './referral-types';

export * from './referral-types';
export * from './referral-storage';
export * from './referral-activity';
export * from './captain-favorite-riders';

/**
 * Claims a captain invite link for the currently authenticated user.
 * For first-time riders, seeds operational rider_favorite_captains ONLY (zero captain dominance).
 * One-time network-wide for riders; blocks re-linking after prior subscription/withdrawal.
 */
export async function claimCaptainReferral(captainRef: string): Promise<ClaimReferralResult> {
  const cleanRef = captainRef.trim();
  if (!cleanRef) {
    return { success: false, error: 'missing_referral_ref' };
  }

  const { data, error } = await supabase.rpc('claim_captain_referral', {
    p_captain_ref: cleanRef,
  });

  if (error) {
    return { success: false, error: error.message };
  }

  return cacheClaimedCaptainLocally(data as ClaimReferralResult);
}

async function cacheClaimedCaptainLocally(result: ClaimReferralResult): Promise<ClaimReferralResult> {
  // Only a referred rider gets the captain seeded into favorites (a referred captain never does).
  const isRiderClaim = !result.referred_role || result.referred_role === 'RIDER';
  if (result.success && result.captain_id && isRiderClaim) {
    try {
      await dexieDb.favoriteCaptainIds.put({
        captainId: result.captain_id,
        heartedAt: Date.now(),
      });
    } catch {
      // offline cache only
    }
  }

  return result;
}

/**
 * Claims the referral that /api/auth/register stored on the server for this account.
 * Works after email confirmation in any tab or device, because nothing depends on browser storage.
 * Returns error 'no_pending_referral' when there is nothing to claim.
 */
export async function claimServerPendingReferral(): Promise<ClaimReferralResult> {
  const { data, error } = await supabase.rpc('claim_pending_referral');
  if (error) {
    return { success: false, error: error.message };
  }
  return cacheClaimedCaptainLocally(data as ClaimReferralResult);
}

/**
 * Withdraws from the invite link (soft archive on server, removes captain from rider favorites
 * and removes rider from captain records, logging an anonymous weekly count).
 * Rider remains free to re-add any captain manually via the green heart without a new invite link.
 */
export async function removeCaptainReferral(): Promise<{
  success: boolean;
  removed_captain_id?: string;
  removed_captain_name?: string;
  favorites_kept?: boolean;
  favorite_removed?: boolean;
  error?: string;
}> {
  const { data, error } = await supabase.rpc('remove_captain_referral');

  if (error) {
    return { success: false, error: error.message };
  }

  const result = data as {
    success: boolean;
    removed_captain_id?: string;
    removed_captain_name?: string;
    favorites_kept?: boolean;
    favorite_removed?: boolean;
    error?: string;
  };

  if (result.success && result.removed_captain_id) {
    try {
      await dexieDb.favoriteCaptainIds.delete(result.removed_captain_id);
    } catch {
      // offline cache cleanup only
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(`radar_preferred_captain_${result.removed_captain_id}`);
      } catch {
        // ignore storage errors
      }
    }
  }

  if (result.success && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('radar_favorites_updated'));
  }

  return result;
}

/**
 * Gets the linked captain details for the current rider.
 */
export async function getRiderLinkedCaptain(): Promise<LinkedCaptainInfo> {
  const { data, error } = await supabase.rpc('get_rider_linked_captain');
  if (error || !data) {
    return { is_linked: false };
  }
  return data as LinkedCaptainInfo;
}

/**
 * Gets the list of referred riders (followers) for the current captain.
 */
export async function getCaptainReferredRiders(): Promise<ReferredRiderInfo[]> {
  const { data, error } = await supabase.rpc('get_captain_referred_riders');
  if (error || !data) {
    return [];
  }
  return data as ReferredRiderInfo[];
}

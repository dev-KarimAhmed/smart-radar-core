// V2.50 (Bridge B) Isolated Service: Cross-Group Same-District Captain Ad Invitations (Individual Accept/Reject)
// DETACHED from live Driver UI until Stage B activation (LAW 99 / SUPABASE POSTGRESQL ONLY / FLAG OFF)
import { supabase } from '@/lib/supabase-client';
import type { CaptainGroupAdSource } from '@/core/logic/driver-tier/rank-v2-group-ad-invitations';

export interface SendGroupAdInvitationResult {
  success: boolean;
  ad_id?: string;
  ad_source?: CaptainGroupAdSource;
  target_group_anchor_id?: string;
  district_id?: number;
  sent_count?: number;
  expires_in_days?: number;
  creates_third_layer?: false;
  penalty_applied?: 0;
  error?: string;
}

export interface RespondGroupAdInvitationResult {
  success: boolean;
  invitation_id?: string;
  ad_id?: string;
  ad_source?: CaptainGroupAdSource;
  group_anchor_captain_id?: string;
  district_id?: number;
  status?: 'ACCEPTED' | 'REJECTED' | 'EXPIRED';
  used?: number;
  wallet_capacity?: number;
  individual_decision_only?: true;
  blocks_rider_phones?: false;
  deducts_corporate_wallet?: false;
  penalty_applied?: 0;
  error?: string;
}

export interface CancelGroupAdInvitationResult {
  success: boolean;
  invitation_id?: string;
  status?: 'CANCELLED';
  penalty_applied?: 0;
  error?: string;
}

export interface IncomingGroupAdInvitationItem {
  invitation_id: string;
  ad_id: string;
  ad_source: CaptainGroupAdSource;
  sender_captain_id: string;
  sender_name: string;
  sender_serial: string | null;
  target_group_anchor_id: string;
  district_id: number;
  expires_at: string;
  created_at: string;
}

export interface OutgoingGroupAdInvitationItem {
  invitation_id: string;
  ad_id: string;
  ad_source: CaptainGroupAdSource;
  recipient_captain_id: string;
  recipient_name: string;
  recipient_serial: string | null;
  target_group_anchor_id: string;
  district_id: number;
  status: string;
  expires_at: string;
  created_at: string;
}

export interface ActiveGroupWalletAdItem {
  ad_id: string;
  ad_source: CaptainGroupAdSource;
  participants_count: number;
  caller_opted_in: boolean;
  last_updated_at: string;
}

export interface GroupAdInboxAndActiveAdsResult {
  success: boolean;
  group_anchor_captain_id?: string | null;
  incoming_invitations: IncomingGroupAdInvitationItem[];
  outgoing_invitations: OutgoingGroupAdInvitationItem[];
  active_group_ads: ActiveGroupWalletAdItem[];
  contains_pii?: false;
  error?: string;
}

/** Sends a same-district captain ad invitation to an active group (individual accept/reject per recipient). */
export async function sendCaptainGroupAdInvitation(
  adId: string,
  adSource: CaptainGroupAdSource,
  targetGroupAnchorId: string,
): Promise<SendGroupAdInvitationResult> {
  const { data, error } = await supabase.rpc('send_captain_group_ad_invitation', {
    p_ad_id: adId.trim(),
    p_ad_source: adSource,
    p_target_group_anchor_id: targetGroupAnchorId.trim(),
  });
  if (error) return { success: false, error: error.message || 'send_captain_group_ad_invitation_failed' };
  const res = (data ?? {}) as SendGroupAdInvitationResult;
  return { ...res, success: Boolean(res.success) };
}

/** Accepts or rejects a pending group ad invitation (strictly for the invited captain themselves; 0% penalty). */
export async function respondCaptainGroupAdInvitation(
  invitationId: string,
  accept: boolean,
): Promise<RespondGroupAdInvitationResult> {
  const { data, error } = await supabase.rpc('respond_captain_group_ad_invitation', {
    p_invitation_id: invitationId.trim(),
    p_accept: accept,
  });
  if (error) return { success: false, error: error.message || 'respond_captain_group_ad_invitation_failed' };
  const res = (data ?? {}) as RespondGroupAdInvitationResult;
  return { ...res, success: Boolean(res.success) };
}

/** Cancels a pending ad invitation sent by the caller before recipient decision (0% penalty). */
export async function cancelCaptainGroupAdInvitation(
  invitationId: string,
): Promise<CancelGroupAdInvitationResult> {
  const { data, error } = await supabase.rpc('cancel_captain_group_ad_invitation', {
    p_invitation_id: invitationId.trim(),
  });
  if (error) return { success: false, error: error.message || 'cancel_captain_group_ad_invitation_failed' };
  const res = (data ?? {}) as CancelGroupAdInvitationResult;
  return { ...res, success: Boolean(res.success) };
}

/** Fetches incoming/outgoing pending ad invitations and active group wallet ads (Name + C- Serial ONLY; ZERO phones). */
export async function fetchCaptainGroupAdInboxAndActiveAds(
  groupAnchorCaptainId?: string | null,
): Promise<GroupAdInboxAndActiveAdsResult> {
  const { data, error } = await supabase.rpc('get_captain_group_ad_inbox_and_active_ads', {
    p_group_anchor_id: groupAnchorCaptainId?.trim() || null,
  });
  if (error) {
    return {
      success: false,
      incoming_invitations: [],
      outgoing_invitations: [],
      active_group_ads: [],
      error: error.message || 'get_captain_group_ad_inbox_and_active_ads_failed',
    };
  }
  const res = (data ?? {}) as Partial<GroupAdInboxAndActiveAdsResult>;
  return {
    success: Boolean(res.success),
    group_anchor_captain_id: res.group_anchor_captain_id ?? null,
    incoming_invitations: Array.isArray(res.incoming_invitations) ? res.incoming_invitations : [],
    outgoing_invitations: Array.isArray(res.outgoing_invitations) ? res.outgoing_invitations : [],
    active_group_ads: Array.isArray(res.active_group_ads) ? res.active_group_ads : [],
    contains_pii: false,
    error: res.error,
  };
}

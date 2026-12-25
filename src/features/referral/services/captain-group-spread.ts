// V2.42 Isolated Service: 2-Layer Captain Groups (WHITE/GREEN), Blue Join, Group Advertising Audience & Participation Quotas
// DETACHED from live Driver UI until controlled Stage B activation (LAW 99 / ZERO_FIREBASE_POLICY_LOCKED / FLAG OFF)
import { supabase } from '@/lib/supabase-client';

export interface TwoLayerCaptainGroupMemberRow {
  captain_id: string; display_name: string; serial_id: string | null;
  layer_type: 'SELF' | 'WHITE' | 'GREEN'; white_role?: 'ANCHOR' | 'PEER';
  relative_layer: 1 | 2; joined_at: string;
}
export interface TwoLayerCaptainGroupResponse {
  success: boolean; consent_required: boolean; max_layers: 2; member_cap: null;
  white_group_anchor_id?: string | null; green_group_anchor_id?: string | null;
  white_layer: TwoLayerCaptainGroupMemberRow[]; green_layer: TwoLayerCaptainGroupMemberRow[];
  members: TwoLayerCaptainGroupMemberRow[]; error?: string;
}
export interface BlueJoinRequestResult {
  success: boolean; request_id?: string; status?: 'PENDING'; target_layer?: 'GREEN' | 'WHITE';
  group_anchor_captain_id?: string; same_district?: boolean; district_mismatch_warning?: boolean;
  requester_district_id?: number | null; anchor_district_id?: number | null;
  expires_at?: string; expires_in_days?: number;
  requires_founder?: false; penalty_applied?: 0; error?: string;
}
export interface BlueJoinReviewResponse {
  success: boolean; request_id?: string; status?: 'APPROVED' | 'REJECTED' | 'EXPIRED'; deed_id?: string;
  reviewed_by_serial?: string; group_anchor_captain_id?: string; same_district?: boolean;
  detached_children_count?: number; penalty_applied?: 0; error?: string;
}
export interface BlueJoinCancelResult {
  success: boolean; request_id?: string; status?: 'CANCELLED'; penalty_applied?: 0; error?: string;
}
export interface BlueJoinPendingItem {
  request_id: string; requester_captain_id?: string; requester_name?: string; requester_serial?: string | null;
  group_anchor_captain_id: string; anchor_name?: string; anchor_serial?: string | null;
  same_district: boolean; status?: string; expires_at?: string; created_at: string;
}
export interface BlueJoinRequestsListResult {
  success: boolean; incoming_requests: BlueJoinPendingItem[]; outgoing_requests: BlueJoinPendingItem[];
  contains_pii?: false; error?: string;
}

export interface CaptainGroupAdvertisingAudienceCountResult {
  success: boolean;
  layers_included?: 2;
  wallet_scope?: 'HOME_DISTRICT_ONLY';
  district_id?: number;
  active_group_captains_count?: number;
  personal_unique_riders?: number;
  group_unique_riders?: number;
  contains_pii?: false;
  transient_riders_included?: false;
  error?: string;
}

export interface CaptainGroupWalletSummaryResult {
  success: boolean;
  group_anchor_captain_id?: string;
  district_id?: number;
  wallet_scope?: 'HOME_DISTRICT_ONLY';
  min_members_required?: 2;
  same_district_members_count?: number;
  wallet_capacity?: number;
  wallet_active?: boolean;
  active_campaigns_count?: number;
  can_add_new_campaign?: boolean;
  graceful_runout_only?: boolean;
  rank_independent?: true;
  admin_quota_override?: false;
  deducts_corporate_wallet?: false;
  penalty_applied?: 0;
  error?: string;
}

export interface CaptainGroupAdParticipationResult {
  success: boolean;
  campaign_id?: string;
  group_anchor_captain_id?: string;
  district_id?: number;
  status?: 'OPTED_IN' | 'OPTED_OUT';
  used?: number;
  effective_quota?: number;
  wallet_capacity?: number;
  wallet_scope?: 'HOME_DISTRICT_ONLY';
  rank_independent?: true;
  graceful_runout_preserves_existing?: true;
  deducts_corporate_wallet?: false;
  blocks_rider_phones?: false;
  penalty_applied?: 0;
  error?: string;
}

/**
 * Fetches the captain's strictly 2-layer advertising group (WHITE upward parent + GREEN direct invitees, unbounded).
 * Zero 3rd-layer exposure, zero phone numbers, consent-gated.
 */
export async function fetchTwoLayerCaptainGroup(): Promise<TwoLayerCaptainGroupResponse> {
  const { data, error } = await supabase.rpc('get_my_captain_advertising_group');
  if (error) return { success: false, consent_required: true, max_layers: 2, member_cap: null, white_group_anchor_id: null, green_group_anchor_id: null, white_layer: [], green_layer: [], members: [], error: error.message };
  const res = (data ?? {}) as Partial<TwoLayerCaptainGroupResponse>;
  return {
    success: Boolean(res.success), consent_required: Boolean(res.consent_required ?? true), max_layers: 2, member_cap: null,
    white_group_anchor_id: res.white_group_anchor_id ?? null, green_group_anchor_id: res.green_group_anchor_id ?? null,
    white_layer: Array.isArray(res.white_layer) ? res.white_layer : [],
    green_layer: Array.isArray(res.green_layer) ? res.green_layer : [],
    members: Array.isArray(res.members) ? res.members : [], error: res.error,
  };
}

/** Submits a Blue Join request choosing the colleague's GREEN or WHITE group (returns district-mismatch alert). */
export async function requestCaptainBlueGroupJoin(
  targetMemberRef: string,
  targetLayer: 'GREEN' | 'WHITE' = 'GREEN',
): Promise<BlueJoinRequestResult> {
  const { data, error } = await supabase.rpc('request_captain_blue_group_join_v2', {
    p_target_member_ref: targetMemberRef.trim(),
    p_target_layer: targetLayer,
  });
  if (error) return { success: false, error: error.message || 'request_captain_blue_group_join_failed' };
  const res = (data ?? {}) as BlueJoinRequestResult;
  return { ...res, success: Boolean(res.success) };
}

/** Cancels the caller's own PENDING Blue Join request with zero penalty. */
export async function cancelCaptainBlueGroupJoin(requestId: string): Promise<BlueJoinCancelResult> {
  const { data, error } = await supabase.rpc('cancel_captain_blue_group_join', { p_request_id: requestId.trim() });
  if (error) return { success: false, error: error.message || 'cancel_captain_blue_group_join_failed' };
  const res = (data ?? {}) as BlueJoinCancelResult;
  return { ...res, success: Boolean(res.success) };
}

/** Reads incoming & outgoing PENDING Blue Join requests (Name + C- Serial + district match ONLY; ZERO phones). */
export async function fetchCaptainBlueGroupJoinRequests(): Promise<BlueJoinRequestsListResult> {
  const { data, error } = await supabase.rpc('get_captain_blue_group_join_requests');
  if (error) return { success: false, incoming_requests: [], outgoing_requests: [], error: error.message };
  const res = (data ?? {}) as Partial<BlueJoinRequestsListResult>;
  return {
    success: Boolean(res.success),
    incoming_requests: Array.isArray(res.incoming_requests) ? res.incoming_requests : [],
    outgoing_requests: Array.isArray(res.outgoing_requests) ? res.outgoing_requests : [],
    contains_pii: false, error: res.error,
  };
}

/** Allows ANY active consented member of the target group to approve or reject a Blue Join request (NO founder gate). */
export async function reviewCaptainBlueGroupJoin(
  requestId: string,
  approve: boolean,
  consentVersion = 'V1.0',
): Promise<BlueJoinReviewResponse> {
  const { data, error } = await supabase.rpc('review_captain_blue_group_join', {
    p_request_id: requestId.trim(), p_approve: approve, p_consent_version: consentVersion,
  });
  if (error) return { success: false, error: error.message || 'review_captain_blue_group_join_failed' };
  const res = (data ?? {}) as BlueJoinReviewResponse;
  return { ...res, success: Boolean(res.success) };
}

/**
 * Reads Zero-PII deduplicated group advertising audience counts strictly within the captain's home district
 * for either a specific independent group anchor (White or Green) or the captain's own anchor.
 */
export async function fetchCaptainGroupAdvertisingAudienceCount(
  governorateId?: number | null,
  districtId?: number | null,
  groupAnchorCaptainId?: string | null,
): Promise<CaptainGroupAdvertisingAudienceCountResult> {
  const { data, error } = groupAnchorCaptainId
    ? await supabase.rpc('get_captain_group_wallet_audience_count', {
        p_group_anchor_id: groupAnchorCaptainId.trim(),
      })
    : await supabase.rpc('get_captain_group_advertising_audience_count', {
        p_governorate_id: governorateId ?? null,
        p_district_id: districtId ?? null,
      });
  if (error) return { success: false, error: error.message || 'get_captain_group_advertising_audience_count_failed' };
  const res = (data ?? {}) as CaptainGroupAdvertisingAudienceCountResult;
  return { ...res, success: Boolean(res.success) };
}

/**
 * Reads an independent group's automatic 1:1 ad wallet capacity (same-district active consented members >= 2).
 */
export async function fetchCaptainGroupWalletSummary(
  groupAnchorCaptainId?: string | null,
): Promise<CaptainGroupWalletSummaryResult> {
  const { data, error } = await supabase.rpc('get_captain_group_wallet_summary', {
    p_group_anchor_id: groupAnchorCaptainId?.trim() || null,
  });
  if (error) return { success: false, error: error.message || 'get_captain_group_wallet_summary_failed' };
  const res = (data ?? {}) as CaptainGroupWalletSummaryResult;
  return { ...res, success: Boolean(res.success) };
}

/**
 * Sets individual Opt-In / Opt-Out participation inside a specific group's independent 1:1 home-district wallet.
 * Rank-independent (UNRANKED..DIAMOND equal), zero corporate wallet deduction, never blocks rider phones.
 */
export async function setCaptainGroupAdParticipation(
  campaignId: string,
  optIn: boolean,
  groupAnchorCaptainId?: string | null,
): Promise<CaptainGroupAdParticipationResult> {
  const { data, error } = groupAnchorCaptainId
    ? await supabase.rpc('set_captain_group_wallet_ad_participation', {
        p_group_anchor_id: groupAnchorCaptainId.trim(),
        p_campaign_id: campaignId.trim(),
        p_opt_in: optIn,
      })
    : await supabase.rpc('set_captain_group_ad_participation', {
        p_campaign_id: campaignId.trim(),
        p_opt_in: optIn,
      });
  if (error) return { success: false, error: error.message || 'set_captain_group_ad_participation_failed' };
  const res = (data ?? {}) as CaptainGroupAdParticipationResult;
  return { ...res, success: Boolean(res.success) };
}

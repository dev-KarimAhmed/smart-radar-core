export interface LinkedCaptainInfo {
  is_linked: boolean;
  captain_id?: string;
  captain_name?: string;
  captain_phone?: string;
  captain_serial?: string;
  linked_at?: string;
  rating?: number;
  rating_count?: number;
}

export interface ReferredRiderInfo {
  rider_id: string;
  rider_name?: string;
  /** Never returned by the server any more; kept optional so old cached entries still type-check. */
  rider_phone?: string;
  rider_serial?: string;
  referred_role?: string;
  linked_at: string;
  last_interacted_at?: string;
  is_active?: boolean;
  days_inactive?: number;
  rating?: number;
  rating_count?: number;
}

export interface ClaimReferralResult {
  success: boolean;
  status?: 'newly_linked' | 'already_linked_to_this_captain' | 'pending_group_consent';
  error?:
    | 'captain_not_found'
    | 'cannot_refer_self'
    | 'already_linked_to_other_captain'
    | 'invite_link_already_used'
    | 'captain_peer_cycle_blocked'
    | 'user_block_active'
    | 'account_restricted'
    | 'captain_account_restricted'
    | 'authentication_required'
    | 'missing_referral_ref'
    | 'role_not_eligible'
    | 'no_pending_referral'
    | string;
  referred_role?: 'RIDER' | 'CAPTAIN' | 'DRIVER' | string;
  source?: 'server_pending';
  captain_id?: string;
  captain_name?: string;
  captain_serial?: string;
  existing_captain_id?: string;
  existing_captain_name?: string;
  existing_captain_serial?: string;
}

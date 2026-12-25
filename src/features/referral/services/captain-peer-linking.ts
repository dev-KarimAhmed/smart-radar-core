// V2.53 Isolated Service: Captain-to-Captain Linking, 2-Layer Groups & "My Records" Legal Consent
// DETACHED from live Driver UI until future controlled activation (LAW 99 / SUPABASE POSTGRESQL ONLY)
import { supabase } from '@/lib/supabase-client';

export interface CaptainLegalConsentRecord {
  id: string;
  deed_id: string;
  captain_id: string;
  captain_serial_id: string;
  consent_type: 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED' | 'CAPTAIN_GROUP_LEFT_OR_SWITCHED';
  consent_version: string;
  parent_captain_id: string | null;
  declaration_text_ar: string;
  declaration_text_en: string;
  verification_method: string;
  recorded_at: string;
}

export interface AcceptCaptainGroupConsentResult {
  success: boolean;
  status?: 'ACTIVE';
  deed_id?: string;
  consent_record_id?: string;
  parent_captain_id?: string | null;
  grandparent_captain_id?: string | null;
  detached_children_count?: number;
  max_layers?: 2;
  penalty_applied?: 0;
  error?: string;
}

export interface CaptainPeerInvitationRow {
  id: string;
  inviter_captain_id: string;
  invitee_captain_id: string;
  qualification_stage: 'REGISTERED' | 'ACTIVE' | 'BRONZE_QUALIFIED';
  stage1_activated_at: string | null;
  stage2_bronze_qualified_at: string | null;
  created_at: string;
}

/**
 * One-sided immediate legal consent & group join/switch.
 * Records an immutable deed in captain_legal_consent_records ("My Records") without requiring inviter approval.
 */
export async function acceptCaptainGroupInvitation(
  parentCaptainRef?: string | null,
  consentVersion = 'V1.0',
): Promise<AcceptCaptainGroupConsentResult> {
  const { data, error } = await supabase.rpc('accept_captain_group_invitation', {
    p_parent_captain_ref: parentCaptainRef?.trim() || null,
    p_consent_version: consentVersion,
  });
  if (error) {
    return { success: false, error: error.message || 'accept_captain_group_invitation_failed' };
  }
  const res = (data ?? {}) as AcceptCaptainGroupConsentResult;
  return { ...res, success: Boolean(res.success) };
}

/**
 * Fetches immutable Captain Group Legal Consent Deeds for the captain's "My Records" screen.
 */
export async function fetchCaptainLegalConsentRecords(): Promise<CaptainLegalConsentRecord[]> {
  const { data, error } = await supabase
    .from('captain_legal_consent_records')
    .select('id, deed_id, captain_id, captain_serial_id, consent_type, consent_version, parent_captain_id, declaration_text_ar, declaration_text_en, verification_method, recorded_at')
    .order('recorded_at', { ascending: false })
    .limit(50);
  if (error || !Array.isArray(data)) return [];
  return data as CaptainLegalConsentRecord[];
}

/**
 * Fetches separated Captain-to-Captain birth invitation records (masked/ID-only, zero phone exposure).
 */
export async function fetchCaptainPeerInvitations(): Promise<CaptainPeerInvitationRow[]> {
  const { data, error } = await supabase
    .from('captain_peer_invitations')
    .select('id, inviter_captain_id, invitee_captain_id, qualification_stage, stage1_activated_at, stage2_bronze_qualified_at, created_at')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error || !Array.isArray(data)) return [];
  return data as CaptainPeerInvitationRow[];
}

export interface LeaveCaptainGroupResult {
  success: boolean;
  status?: 'LEFT';
  deed_id?: string;
  consent_record_id?: string;
  penalty_applied?: 0;
  detached_children_count?: number;
  cleared_grandchildren_count?: number;
  error?: string;
}

/**
 * Voluntary full withdrawal from the Captain Advertising Group (status = 'LEFT', zero penalty).
 * Records an immutable CAPTAIN_GROUP_LEFT_OR_SWITCHED deed in "My Records" and cleanly detaches direct members.
 */
export async function leaveCaptainAdvertisingGroup(
  consentVersion = 'V1.0',
): Promise<LeaveCaptainGroupResult> {
  const { data, error } = await supabase.rpc('leave_captain_advertising_group', {
    p_consent_version: consentVersion,
  });
  if (error) {
    return { success: false, error: error.message || 'leave_captain_advertising_group_failed' };
  }
  const res = (data ?? {}) as LeaveCaptainGroupResult;
  return { ...res, success: Boolean(res.success) };
}

export interface SyncCaptainQualificationResult {
  success: boolean;
  invitee_captain_id?: string;
  previous_stage?: 'REGISTERED' | 'ACTIVE' | 'BRONZE_QUALIFIED';
  qualification_stage?: 'REGISTERED' | 'ACTIVE' | 'BRONZE_QUALIFIED';
  upgraded?: boolean;
  is_verified?: boolean;
  verified_real_riders_count?: number;
  executed_trips_count?: number;
  bayesian_credibility?: number;
  account_restricted?: boolean;
  affects_inviter_rank?: false;
  penalty_applied?: 0;
  error?: string;
}

/**
 * Monotonically refreshes a peer-invited captain's qualification stage (REGISTERED -> ACTIVE -> BRONZE_QUALIFIED)
 * using permanent Phase-1 counters & credibility fingerprints (zero ride_requests triggers, 0% inviter rank effect).
 */
export async function syncCaptainPeerQualificationStage(
  inviteeCaptainId?: string | null,
): Promise<SyncCaptainQualificationResult> {
  const { data, error } = await supabase.rpc('sync_captain_peer_qualification_stage', {
    p_invitee_captain_id: inviteeCaptainId?.trim() || null,
  });
  if (error) {
    return { success: false, error: error.message || 'sync_captain_peer_qualification_stage_failed' };
  }
  const res = (data ?? {}) as SyncCaptainQualificationResult;
  return { ...res, success: Boolean(res.success) };
}


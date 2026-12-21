import type { LinksInviteKind } from './links-invite-storage';

export interface LinksRpcResult {
  success?: boolean;
  error?: string;
  status?: string;
}

export interface LinksInviteLink extends LinksRpcResult {
  link_id?: string;
  token?: string;
  kind?: LinksInviteKind;
  created_at?: string;
}

export interface LinksGroupMember {
  name: string;
  serial_id: string | null;
  joined_at: string;
}

export interface LinksMyNetwork extends LinksRpcResult {
  invited_riders?: number;
  invited_captains?: number;
  audience_size?: number;
  group_members?: LinksGroupMember[];
  invited_by?: { name: string; serial_id: string | null } | null;
}

// Loaded lazily so modules that only need the storage helpers (e.g. sign-up) don't require Supabase env.
async function getSupabase() {
  const { supabase } = await import('@/lib/supabase-client');
  return supabase;
}

async function callLinksRpc<T extends LinksRpcResult>(name: string, args?: Record<string, unknown>): Promise<T> {
  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc(name, args);
  if (error) return { success: false, error: error.message } as T;
  return (data ?? { success: false, error: 'empty_response' }) as T;
}

export async function isLinksSectorEnabled(): Promise<boolean> {
  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('links_sector_enabled');
  return !error && data === true;
}

export function getOrCreateLinksInviteLink(kind: LinksInviteKind): Promise<LinksInviteLink> {
  return callLinksRpc<LinksInviteLink>('links_get_or_create_invite_link', { p_kind: kind });
}

export function revokeLinksInviteLink(kind: LinksInviteKind): Promise<LinksRpcResult> {
  return callLinksRpc('links_revoke_invite_link', { p_kind: kind });
}

export function getMyLinksNetwork(): Promise<LinksMyNetwork> {
  return callLinksRpc<LinksMyNetwork>('links_get_my_network');
}

export function claimLinksPendingAttribution(): Promise<LinksRpcResult> {
  return callLinksRpc('links_claim_pending_attribution');
}

export function claimLinksInvite(token: string): Promise<LinksRpcResult> {
  return callLinksRpc('links_claim_invite', { p_token: token });
}

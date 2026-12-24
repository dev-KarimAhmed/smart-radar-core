// مجموعة الكابتن الإعلانية: the client's group functions, loaded together for one screen.
import {
  fetchCaptainBlueGroupJoinRequests,
  fetchCaptainGroupAdInboxAndActiveAds,
  fetchCaptainGroupAdvertisingAudienceCount,
  fetchCaptainGroupWalletSummary,
  fetchTwoLayerCaptainGroup,
} from '@/features/referral/contract';
import type {
  ActiveGroupWalletAdItem,
  BlueJoinPendingItem,
  IncomingGroupAdInvitationItem,
  OutgoingGroupAdInvitationItem,
  TwoLayerCaptainGroupMemberRow,
} from '@/features/referral/contract';
import { callLinksRpc, type LinksRpcResult } from './links-api';

export type LinksGroupLayer = 'GREEN' | 'WHITE';
export type LinksGroupAdSource = IncomingGroupAdInvitationItem['ad_source'];

/** What an ad looks like. The client's own lists return only its id. */
export interface LinksGroupAd {
  ad_id: string;
  ad_source: LinksGroupAdSource;
  title: string;
  image_url: string | null;
  mine: boolean;
  owner: string;
  views: number;
}

export interface LinksGroupWallet {
  layer: LinksGroupLayer;
  anchorId: string;
  members: TwoLayerCaptainGroupMemberRow[];
  capacity: number;
  used: number;
  audience: number;
  activeAds: ActiveGroupWalletAdItem[];
}

export interface LinksMyGroup {
  success: boolean;
  error?: string;
  isMember: boolean;
  pendingInviter: { name: string; serial_id: string | null } | null;
  /** Captains who accepted the invitation before this captain started the group. */
  waitingCaptains: number;
  wallets: LinksGroupWallet[];
  incomingJoins: BlueJoinPendingItem[];
  outgoingJoins: BlueJoinPendingItem[];
  incomingAds: IncomingGroupAdInvitationItem[];
  outgoingAds: OutgoingGroupAdInvitationItem[];
  ads: LinksGroupAd[];
}

interface GroupExtras extends LinksRpcResult {
  pending_inviter?: LinksMyGroup['pendingInviter'];
  waiting_captains?: number;
  ads?: LinksGroupAd[];
}

async function loadWallet(layer: LinksGroupLayer, anchorId: string, members: TwoLayerCaptainGroupMemberRow[]): Promise<LinksGroupWallet> {
  const [wallet, audience, inbox] = await Promise.all([
    fetchCaptainGroupWalletSummary(anchorId),
    fetchCaptainGroupAdvertisingAudienceCount(null, null, anchorId),
    fetchCaptainGroupAdInboxAndActiveAds(anchorId),
  ]);
  return {
    layer,
    anchorId,
    members,
    capacity: wallet.wallet_capacity ?? 0,
    used: wallet.active_campaigns_count ?? 0,
    audience: audience.group_unique_riders ?? 0,
    activeAds: inbox.active_group_ads,
  };
}

export async function loadMyLinksGroup(): Promise<LinksMyGroup> {
  const [group, joins, inbox, extras] = await Promise.all([
    fetchTwoLayerCaptainGroup(),
    fetchCaptainBlueGroupJoinRequests(),
    fetchCaptainGroupAdInboxAndActiveAds(null),
    callLinksRpc<GroupExtras>('links_get_my_group_extras'),
  ]);
  const isMember = group.success && !group.consent_required;
  const anchors: [LinksGroupLayer, string | null | undefined, TwoLayerCaptainGroupMemberRow[]][] = isMember
    ? [['WHITE', group.white_group_anchor_id, group.white_layer], ['GREEN', group.green_group_anchor_id, group.green_layer]]
    : [];
  const wallets = await Promise.all(
    anchors.flatMap(([layer, anchorId, members]) => (anchorId ? [loadWallet(layer, anchorId, members)] : [])),
  );
  return {
    success: group.success && Boolean(extras.success),
    error: group.error ?? extras.error,
    isMember,
    pendingInviter: extras.pending_inviter ?? null,
    waitingCaptains: extras.waiting_captains ?? 0,
    wallets,
    incomingJoins: joins.incoming_requests,
    outgoingJoins: joins.outgoing_requests,
    incomingAds: inbox.incoming_invitations,
    outgoingAds: inbox.outgoing_invitations,
    ads: extras.ads ?? [],
  };
}

export const sendAdToGroup = (ad: LinksGroupAd, memberRef: string, layer: LinksGroupLayer) =>
  callLinksRpc('links_send_group_ad', { p_ad_id: ad.ad_id, p_ad_source: ad.ad_source, p_member_ref: memberRef, p_layer: layer });

/** Rider side: ads the rider's own captains agreed to carry for their group. */
export interface LinksRiderGroupAd {
  ad_id: string;
  captain: string;
  title: string;
  image_url: string | null;
}

export async function getLinksGroupAds(): Promise<LinksRiderGroupAd[]> {
  const result = await callLinksRpc<LinksRpcResult & { items?: LinksRiderGroupAd[] }>('links_get_group_ads');
  return result.success ? (result.items ?? []) : [];
}

export const recordLinksGroupAdView = (adId: string) => callLinksRpc('links_record_group_ad_view', { p_ad_id: adId });

// Campaigns and the rider's sector ads. Every rule is enforced by the server functions.
import { callLinksRpc, type LinksRpcResult } from './links-api';

export type LinksCampaignStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAUSED';

export interface LinksMyCampaigns extends LinksRpcResult {
  /** null = the admin has not set a number yet, so the action is closed. */
  publish_left?: number | null;
  participation_left?: number | null;
  mine?: {
    id: string;
    title: string;
    status: LinksCampaignStatus;
    ends_at: string;
    reason: string | null;
    participants: number;
    sent: number;
    viewed: number;
    clicked: number;
  }[];
  available?: {
    id: string;
    title: string;
    body: string;
    publisher: string;
    ends_at: string;
    joined: boolean;
    views_through_me: number;
  }[];
}

export interface LinksSectorAd {
  delivery_id: string;
  title: string;
  body: string;
  link_url: string | null;
  captain: string;
}

export interface LinksCampaignDraft {
  requestKey: string;
  title: string;
  body: string;
  linkUrl: string;
  startsAt: string;
  endsAt: string;
}

export const getMyLinksCampaigns = () => callLinksRpc<LinksMyCampaigns>('links_get_my_campaigns');
export const submitLinksCampaign = (draft: LinksCampaignDraft) =>
  callLinksRpc('links_submit_campaign', {
    p_request_key: draft.requestKey,
    p_title: draft.title,
    p_body: draft.body,
    p_link_url: draft.linkUrl,
    p_starts_at: draft.startsAt,
    p_ends_at: draft.endsAt,
  });
export const setCampaignParticipation = (campaignId: string, join: boolean) =>
  callLinksRpc('links_set_participation', { p_campaign_id: campaignId, p_join: join });

export async function getLinksSectorAds(): Promise<LinksSectorAd[]> {
  const result = await callLinksRpc<LinksRpcResult & { items?: LinksSectorAd[] }>('links_get_sector_ads');
  return result.success ? (result.items ?? []) : [];
}

export const recordLinksExposure = (deliveryId: string, stage: 'DELIVERED' | 'VIEWED' | 'CLICKED') =>
  callLinksRpc('links_record_exposure', { p_delivery_id: deliveryId, p_stage: stage });

export interface LinksActivityItem {
  kind: 'PUBLISHED' | 'CARRIED';
  title: string;
  status: LinksCampaignStatus;
  at: string;
  ended_at: string | null;
  views: number;
  clicks: number;
}

export interface LinksMyActivity extends LinksRpcResult {
  items?: LinksActivityItem[];
}

export const getMyLinksActivity = () => callLinksRpc<LinksMyActivity>('links_get_my_activity');

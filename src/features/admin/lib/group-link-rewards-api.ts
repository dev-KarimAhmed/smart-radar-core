import type { GroupLinkRewardsResponse, SetGroupLinkRewardRatePayload } from '@/features/group-rewards/contract';
import { adminFetch } from './admin-api-client';

export const ADMIN_GROUP_LINK_REWARDS_ENDPOINT = '/api/admin/whatsapp-groups/rewards';

export class GroupLinkRewardsApiError extends Error {
  errorCode?: string;
  constructor(message: string, errorCode?: string) {
    super(message);
    this.name = 'GroupLinkRewardsApiError';
    this.errorCode = errorCode;
  }
}

async function parse<T extends { success?: boolean; error?: string; errorCode?: string }>(res: Response, fallback: string): Promise<T> {
  const data = (await res.json().catch(() => null)) as T | null;
  if (!res.ok || !data?.success) throw new GroupLinkRewardsApiError(data?.error || fallback, data?.errorCode);
  return data;
}

export async function fetchGroupLinkRewards(fallbackError: string): Promise<GroupLinkRewardsResponse> {
  return parse<GroupLinkRewardsResponse>(await adminFetch(ADMIN_GROUP_LINK_REWARDS_ENDPOINT), fallbackError);
}

export async function setGroupLinkRewardRate(payload: SetGroupLinkRewardRatePayload, fallbackError: string): Promise<number | null> {
  const res = await adminFetch(ADMIN_GROUP_LINK_REWARDS_ENDPOINT, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parse<{ success?: boolean; error?: string; errorCode?: string; hourRate?: number | null }>(res, fallbackError);
  return data.hourRate ?? null;
}

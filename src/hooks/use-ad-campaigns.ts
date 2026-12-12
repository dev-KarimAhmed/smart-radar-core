'use client';

import { useQuery } from '@tanstack/react-query';

/**
 * Raw `ad_campaigns` row (`select=*`). Columns are loosely typed since the
 * endpoint returns the full row; narrow it further if you need specific fields.
 */
export interface AdCampaignRow {
  id: string | number;
  status: string;
  [key: string]: unknown;
}

const ONE_MINUTE = 60 * 1000;

export const AD_CAMPAIGNS_QUERY_KEY = ['ad_campaigns', { status: 'ACTIVE' }] as const;

export function useAdCampaigns() {
  return useQuery({
    queryKey: AD_CAMPAIGNS_QUERY_KEY,
    queryFn: async (): Promise<AdCampaignRow[]> => {
      const res = await fetch('/api/ads/active', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to load active ad campaigns');
      }
      return (json.items ?? []) as AdCampaignRow[];
    },
    staleTime: ONE_MINUTE,
    gcTime: 5 * 60 * 1000,
    refetchInterval: ONE_MINUTE,
    refetchIntervalInBackground: false,
  });
}

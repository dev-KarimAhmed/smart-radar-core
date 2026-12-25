'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase-client';
import type { RiderTripWalletAdItem } from '@/core/logic/driver-tier/rank-v2-ad-wallet-wave-allocator';
import type { RankV2BilingualMessage, RankV2Tier } from '@/core/logic/driver-tier/rank-v2-types';

const CAPTAIN_AD_WALLET_ENABLED =
  process.env.NEXT_PUBLIC_ENABLE_CAPTAIN_AD_WALLET === 'true';

export interface CaptainAdWalletViewData {
  engineVersion: 'V2.12';
  rank: RankV2Tier;
  geographicScope: string;
  geographicScopeLabel: RankV2BilingualMessage;
  homeDistrict: string;
  homeGovernorate: string;
  baseCapacity: number;
  extraExpansionSlots: number;
  totalCapacity: number;
  expansionConfigPendingApproval: boolean;
  qualifiedSubscribersCount: number;
  filledSlotsCount: number;
  remainingEmptySlots: number;
  highestDoseWave: number;
  allocations: readonly RiderTripWalletAdItem[];
}

export function useCaptainAdWallet() {
  const [wallet, setWallet] = useState<CaptainAdWalletViewData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [hasError, setHasError] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const handleRefresh = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!CAPTAIN_AD_WALLET_ENABLED) return;
    const controller = new AbortController();
    let active = true;

    async function loadWallet() {
      setIsLoading(true);
      setHasError(false);
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) {
          if (active) setWallet(null);
          return;
        }

        const res = await fetch('/api/captain/ad-wallet', {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP_${res.status}`);
        const json = await res.json();
        if (!active) return;
        setWallet(json?.enabled && json?.wallet ? (json.wallet as CaptainAdWalletViewData) : null);
      } catch (err: any) {
        if (!active || err?.name === 'AbortError') return;
        setHasError(true);
      } finally {
        if (active) setIsLoading(false);
      }
    }

    void loadWallet();
    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadNonce]);

  return {
    isFeatureEnabled: CAPTAIN_AD_WALLET_ENABLED,
    wallet,
    isLoading,
    hasError,
    handleRefresh,
  };
}

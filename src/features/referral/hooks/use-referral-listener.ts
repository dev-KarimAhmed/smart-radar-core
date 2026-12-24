'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import {
  getPendingCaptainReferral,
  storePendingCaptainReferral,
  clearPendingCaptainReferral,
  removeReferralParamFromUrl,
  claimCaptainReferral,
  claimServerPendingReferral,
} from '../services/captain-referral';

export function useReferralListener(isArabic = true) {
  const { user, isPassenger } = useAuth();
  const isEligibleReferralUser = Boolean(user?.uid && (isPassenger || user.role === 'driver'));
  const { toast } = useToast();
  const t = useTranslations('referral.listener');
  const [conflictModalInfo, setConflictModalInfo] = useState<{
    open: boolean;
    existingCaptainName: string;
    existingCaptainSerial: string;
  }>({
    open: false,
    existingCaptainName: '',
    existingCaptainSerial: '',
  });

  // 1. Capture ref from URL as soon as any page loads (preserving ?ref= across /login <-> /register switches)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const ref = params.get('ref') || params.get('captain');
      if (ref && ref.trim()) {
        storePendingCaptainReferral(ref.trim());
        return;
      }
      if (window.location.pathname.includes('/login')) {
        clearPendingCaptainReferral();
      }
    } catch {
      // ignore
    }
  }, []);

  // 2. Process newly registered referral fallback (for both Riders & Captains), or clear if already authenticated
  useEffect(() => {
    if (!isEligibleReferralUser || !user?.uid) return;
    if (typeof window === 'undefined') return;

    const handleClaimOutcome = (res: Awaited<ReturnType<typeof claimCaptainReferral>>) => {
      const captainDisplayName =
        res.captain_name?.trim() || (isArabic ? 'كابتنك المعلن المعتمد' : 'Your Captain');

      if (res.success && res.status === 'pending_group_consent') {
        window.sessionStorage.removeItem('radar_just_linked_captain_name');
        toast({
          title: t('pendingGroupConsentTitle'),
          description: t('pendingGroupConsentDesc', { captainName: captainDisplayName }),
        });
      } else if (res.success && res.captain_name && res.status !== 'already_linked_to_this_captain') {
        window.sessionStorage.removeItem('radar_just_linked_captain_name');
        window.dispatchEvent(new CustomEvent('radar_favorites_updated'));
        toast({
          title: t('linkedSuccessTitle'),
          description: t('linkedSuccessDesc', { captainName: captainDisplayName }),
        });
      } else if (!res.success && res.error === 'already_linked_to_other_captain') {
        setConflictModalInfo({
          open: true,
          existingCaptainName: res.existing_captain_name || t('anotherCaptain'),
          existingCaptainSerial: res.existing_captain_serial || '',
        });
      } else if (!res.success && res.error === 'invite_link_already_used') {
        toast({ title: t('inviteAlreadyUsedTitle'), description: t('inviteAlreadyUsedDesc') });
      } else if (!res.success && res.error === 'cannot_refer_self') {
        toast({ title: t('selfReferralTitle'), description: t('selfReferralDesc') });
      } else if (!res.success && res.error === 'captain_not_found') {
        toast({ title: t('invalidReferralTitle'), description: t('invalidReferralDesc') });
      } else if (!res.success && res.error === 'captain_peer_cycle_blocked') {
        toast({ title: t('cycleBlockedTitle'), description: t('cycleBlockedDesc') });
      } else if (
        !res.success &&
        (res.error === 'user_block_active' ||
          res.error === 'account_restricted' ||
          res.error === 'captain_account_restricted')
      ) {
        toast({ title: t('blockedOrRestrictedTitle'), description: t('blockedOrRestrictedDesc') });
      }
    };

    let cancelled = false;

    const runReferralClaimSequence = async () => {
      try {
        const serverCheckKey = `radar_server_referral_checked_${user.uid}`;
        if (!window.sessionStorage.getItem(serverCheckKey)) {
          window.sessionStorage.setItem(serverCheckKey, '1');
          const serverRes = await claimServerPendingReferral();
          if (cancelled) return;
          if (serverRes.error !== 'no_pending_referral') {
            clearPendingCaptainReferral();
            removeReferralParamFromUrl();
            window.sessionStorage.removeItem('radar_newly_registered_referral');
            handleClaimOutcome(serverRes);
            return;
          }
        }
      } catch {
        // ignore
      }

      if (cancelled) return;

      try {
        const newlyRegisteredRef = window.sessionStorage.getItem('radar_newly_registered_referral');
        if (newlyRegisteredRef && newlyRegisteredRef.trim()) {
          window.sessionStorage.removeItem('radar_newly_registered_referral');
          clearPendingCaptainReferral();
          removeReferralParamFromUrl();
          const res = await claimCaptainReferral(newlyRegisteredRef.trim());
          if (!cancelled) handleClaimOutcome(res);
          return;
        }
      } catch {
        // ignore
      }

      if (cancelled) return;

      const urlRef = (() => {
        try {
          const params = new URLSearchParams(window.location.search);
          return (params.get('ref') || params.get('captain') || '').trim();
        } catch {
          return '';
        }
      })();

      if (urlRef) {
        clearPendingCaptainReferral();
        removeReferralParamFromUrl();
        const res = await claimCaptainReferral(urlRef);
        if (!cancelled) handleClaimOutcome(res);
        return;
      }

      const pending = getPendingCaptainReferral();
      if (pending) {
        clearPendingCaptainReferral();
        removeReferralParamFromUrl();
      }
    };

    void runReferralClaimSequence();

    return () => {
      cancelled = true;
    };
  }, [isEligibleReferralUser, user?.uid, isArabic, t, toast]);

  // 3. Welcome toast when user (rider or captain) registers through referral link
  useEffect(() => {
    if (!isEligibleReferralUser || !user?.uid) return;
    if (typeof window === 'undefined') return;

    try {
      const captainName = window.sessionStorage.getItem('radar_just_linked_captain_name');
      if (captainName !== null) {
        window.sessionStorage.removeItem('radar_just_linked_captain_name');
        toast({
          title: t('linkedSuccessTitle'),
          description: t('linkedSuccessDesc', {
            captainName: captainName.trim() || (isArabic ? 'كابتنك المعلن المعتمد' : 'Your Captain'),
          }),
        });
      }
    } catch {
      // ignore
    }
  }, [isEligibleReferralUser, user?.uid, isArabic, t, toast]);

  const closeConflictModal = useCallback(() => {
    clearPendingCaptainReferral();
    removeReferralParamFromUrl();
    setConflictModalInfo((prev) => ({ ...prev, open: false }));
  }, []);

  return {
    conflictModalInfo,
    closeConflictModal,
  };
}

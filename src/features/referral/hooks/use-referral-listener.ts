'use client';

import { useEffect, useState } from 'react';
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
      if (res.success && res.captain_name && res.status !== 'already_linked_to_this_captain') {
        window.sessionStorage.setItem('radar_just_linked_captain_name', res.captain_name);
        window.dispatchEvent(new CustomEvent('radar_favorites_updated'));
        toast({
          title: t('linkedSuccessTitle'),
          description: t('linkedSuccessDesc', {
            captainName: res.captain_name.trim() || (isArabic ? 'كابتنك المعلن المعتمد' : 'Your Captain'),
          }),
        });
      } else if (!res.success && res.error === 'already_linked_to_other_captain') {
        setConflictModalInfo({
          open: true,
          existingCaptainName: res.existing_captain_name || t('anotherCaptain'),
          existingCaptainSerial: res.existing_captain_serial || '',
        });
      }
    };

    // Server-side pending referral (stored at registration). Survives email confirmation in a new
    // tab or on another device. Checked once per account per browser session.
    try {
      const serverCheckKey = `radar_server_referral_checked_${user.uid}`;
      if (!window.sessionStorage.getItem(serverCheckKey)) {
        window.sessionStorage.setItem(serverCheckKey, '1');
        void claimServerPendingReferral().then((res) => {
          if (res.error !== 'no_pending_referral') handleClaimOutcome(res);
        });
      }
    } catch {
      // ignore
    }

    try {
      const newlyRegisteredRef = window.sessionStorage.getItem('radar_newly_registered_referral');
      if (newlyRegisteredRef && newlyRegisteredRef.trim()) {
        window.sessionStorage.removeItem('radar_newly_registered_referral');
        clearPendingCaptainReferral();
        removeReferralParamFromUrl();
        void claimCaptainReferral(newlyRegisteredRef.trim()).then(handleClaimOutcome);
        return;
      }
    } catch {
      // ignore
    }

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
      void claimCaptainReferral(urlRef).then(handleClaimOutcome);
      return;
    }

    const pending = getPendingCaptainReferral();
    if (pending) {
      clearPendingCaptainReferral();
      removeReferralParamFromUrl();
    }
  }, [isEligibleReferralUser, user?.uid, user?.name, isArabic, t, toast]);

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

  return {
    conflictModalInfo,
    closeConflictModal: () => {
      clearPendingCaptainReferral();
      removeReferralParamFromUrl();
      setConflictModalInfo((prev) => ({ ...prev, open: false }));
    },
  };
}

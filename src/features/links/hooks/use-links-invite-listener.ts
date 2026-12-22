'use client';

import { useEffect } from 'react';
import { useAuth } from '@/hooks/use-auth';
import {
  clearPendingLinksInvite,
  readLinksInviteFromUrl,
  storePendingLinksInvite,
} from '../services/links-invite-storage';
import { claimLinksPendingAttribution } from '../services/links-api';

/**
 * يلتقط ?invite= من الرابط، وبعد أول جلسة يطالب بالدعوة المحفوظة على الخادم وقت التسجيل.
 * Only new accounts count: the token reaches the server through sign-up, never from a
 * signed-in account that merely opened a link. While the links_sector_v1 flag is off the
 * server keeps the pending attribution for later.
 */
export function useLinksInviteListener(): void {
  const { user } = useAuth();
  const uid = user?.uid;
  const eligible = user?.role === 'rider' || user?.role === 'driver';

  useEffect(() => {
    const token = readLinksInviteFromUrl();
    if (token) storePendingLinksInvite(token);
  }, []);

  useEffect(() => {
    if (!uid || !eligible || typeof window === 'undefined') return;
    // Sign-up already sent the device copy to the server, so a signed-in account drops it.
    clearPendingLinksInvite();

    const checkedKey = `radar_links_invite_checked_${uid}`;
    try {
      if (window.sessionStorage.getItem(checkedKey)) return;
      window.sessionStorage.setItem(checkedKey, '1');
    } catch {
      return;
    }

    void claimLinksPendingAttribution();
  }, [uid, eligible]);
}

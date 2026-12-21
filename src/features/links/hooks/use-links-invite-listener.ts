'use client';

import { useEffect } from 'react';
import { useAuth } from '@/hooks/use-auth';
import {
  clearPendingLinksInvite,
  getPendingLinksInvite,
  readLinksInviteFromUrl,
  storePendingLinksInvite,
} from '../services/links-invite-storage';
import { claimLinksInvite, claimLinksPendingAttribution } from '../services/links-api';

// Errors after which keeping the device copy is pointless.
const FINAL_ERRORS = new Set([
  'invalid_or_revoked_link',
  'link_kind_mismatch',
  'cannot_invite_self',
  'already_linked_to_other_inviter',
  'role_not_eligible',
  'account_restricted',
  'inviter_restricted',
]);

/**
 * يلتقط ?invite= من الرابط، وبعد أول جلسة يطالب بالدعوة من الخادم.
 * Does nothing visible while the links_sector_v1 flag is off: the RPCs answer sector_disabled
 * and the device copy is kept for later.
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
    const checkedKey = `radar_links_invite_checked_${uid}`;
    try {
      if (window.sessionStorage.getItem(checkedKey)) return;
      window.sessionStorage.setItem(checkedKey, '1');
    } catch {
      return;
    }

    void (async () => {
      const serverResult = await claimLinksPendingAttribution();
      if (serverResult.success) {
        clearPendingLinksInvite();
        return;
      }
      if (serverResult.error === 'sector_disabled') return;

      const localToken = getPendingLinksInvite();
      if (!localToken) return;
      const localResult = await claimLinksInvite(localToken);
      if (localResult.success || (localResult.error && FINAL_ERRORS.has(localResult.error))) {
        clearPendingLinksInvite();
      }
    })();
  }, [uid, eligible]);
}

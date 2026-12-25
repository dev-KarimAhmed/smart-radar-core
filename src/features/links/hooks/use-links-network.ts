'use client';

import { useCallback, useEffect, useState } from 'react';
import { buildLinksInviteUrl, type LinksInviteKind } from '../services/links-invite-storage';
import {
  getMyLinksNetwork,
  getOrCreateLinksInviteLink,
  isLinksSectorEnabled,
  revokeLinksInviteLink,
  type LinksMyNetwork,
} from '../services/links-api';

export interface LinksNetworkState {
  enabled: boolean;
  loading: boolean;
  network: LinksMyNetwork | null;
  links: Partial<Record<LinksInviteKind, string>>;
  error: string | null;
  refresh: () => Promise<void>;
  renewLink: (kind: LinksInviteKind) => Promise<void>;
}

/** Captain-only: invite links per kind plus the network counts, all from the server. */
export function useLinksNetwork(active: boolean): LinksNetworkState {
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [network, setNetwork] = useState<LinksMyNetwork | null>(null);
  const [links, setLinks] = useState<Partial<Record<LinksInviteKind, string>>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void isLinksSectorEnabled().then((value) => {
      if (!cancelled) setEnabled(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [riderLink, captainLink, myNetwork] = await Promise.all([
        getOrCreateLinksInviteLink('RIDER'),
        getOrCreateLinksInviteLink('CAPTAIN'),
        getMyLinksNetwork(),
      ]);
      const next: Partial<Record<LinksInviteKind, string>> = {};
      if (riderLink.success && riderLink.token) next.RIDER = buildLinksInviteUrl(riderLink.token, 'RIDER');
      if (captainLink.success && captainLink.token) next.CAPTAIN = buildLinksInviteUrl(captainLink.token, 'CAPTAIN');
      setLinks(next);
      setNetwork(myNetwork.success ? myNetwork : null);
      const failed = [riderLink, captainLink, myNetwork].find((r) => !r.success);
      if (failed) setError(failed.error || 'unknown_error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active && enabled) void refresh();
  }, [active, enabled, refresh]);

  const renewLink = useCallback(
    async (kind: LinksInviteKind) => {
      await revokeLinksInviteLink(kind);
      await refresh();
    },
    [refresh],
  );

  return { enabled, loading, network, links, error, refresh, renewLink };
}

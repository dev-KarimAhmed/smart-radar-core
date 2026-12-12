import { useEffect } from 'react';
import { getClientAccessToken } from '@/shared/services/supabase-auth-headers';

export function useTabCloseRelease(userId?: string): void {
  useEffect(() => {
    if (!userId || typeof window === 'undefined') return;

    const tabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tabsStorageKey = `radar_open_tabs_${userId}`;
    let latestToken = '';
    let released = false;

    const getDeviceId = () => {
      try {
        return window.localStorage.getItem('radar_device_id') || '';
      } catch {
        return '';
      }
    };

    const updateOpenTabs = (add: boolean): number => {
      try {
        const now = Date.now();
        const raw = window.localStorage.getItem(tabsStorageKey);
        const parsed: Record<string, number> = raw ? JSON.parse(raw) : {};
        const cleaned: Record<string, number> = {};
        for (const [k, ts] of Object.entries(parsed)) {
          if (typeof ts === 'number' && now - ts < 60_000) cleaned[k] = ts;
        }
        if (add) cleaned[tabId] = now;
        else delete cleaned[tabId];
        const remaining = Object.keys(cleaned).length;
        if (remaining > 0) window.localStorage.setItem(tabsStorageKey, JSON.stringify(cleaned));
        else window.localStorage.removeItem(tabsStorageKey);
        return remaining;
      } catch {
        return add ? 1 : 0;
      }
    };

    updateOpenTabs(true);
    void getClientAccessToken().then((t) => {
      if (t) latestToken = t;
    });

    const refreshTabPresence = () => {
      updateOpenTabs(true);
      void getClientAccessToken().then((t) => {
        if (t) latestToken = t;
      });
    };

    const interval = window.setInterval(refreshTabPresence, 15_000);

    const handleTabClose = () => {
      if (released) return;
      released = true;
      const remaining = updateOpenTabs(false);
      const deviceId = getDeviceId();
      if (remaining > 0 || !latestToken || !deviceId) return;
      try {
        void fetch('/api/auth/session/heartbeat', {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${latestToken}`,
          },
          body: JSON.stringify({ deviceId, release: true }),
        });
      } catch {}
    };

    window.addEventListener('pagehide', handleTabClose);
    window.addEventListener('beforeunload', handleTabClose);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('pagehide', handleTabClose);
      window.removeEventListener('beforeunload', handleTabClose);
      updateOpenTabs(false);
    };
  }, [userId]);
}

import { useEffect, useRef, type MutableRefObject } from 'react';
import type { User as SovereignUser } from '@/core/types';
import { getClientAccessToken, getRefreshedClientAccessToken } from '@/shared/services/supabase-auth-headers';

export { useProfileLanguageSync } from './use-profile-language-sync';

export function useSessionTakeover(
  user: SovereignUser | null,
  forceKickoutRef: MutableRefObject<() => Promise<void>>,
  toast: (options: { title: string; description?: string; variant?: any; duration?: number }) => void,
): void {
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    if (!user?.uid) return;
    let isMounted = true;
    let isKickingOut = false;
    let isHeartbeatInFlight = false;
    let consecutive401Count = 0;
    let visibilityTimer: ReturnType<typeof setTimeout> | null = null;
    let channel: any = null;
    let channelPhone: any = null;
    let channelPhoneDigits: any = null;
    let channelEmail: any = null;

    let deviceId = '';
    if (typeof window !== 'undefined') {
      try {
        deviceId = window.localStorage.getItem('radar_device_id') || '';
        if (!deviceId) {
          deviceId = typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : (Date.now() + '-' + Math.random().toString(36).slice(2));
          window.localStorage.setItem('radar_device_id', deviceId);
        }
      } catch {
        deviceId = 'device-' + user.uid;
      }
    }

    const triggerKickout = (description: string) => {
      if (!isMounted || isKickingOut) return;
      isKickingOut = true;
      toastRef.current({
        variant: 'destructive',
        title: 'تم إنهاء الجلسة',
        description,
        duration: 10000,
      });
      void forceKickoutRef.current();
    };

    const postHeartbeat = (token: string) =>
      fetch('/api/auth/session/heartbeat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ deviceId }),
      });

    // 1. Authoritative heartbeat to claim & verify active session
    const sendHeartbeat = async () => {
      if (!isMounted || isKickingOut || isHeartbeatInFlight || !user?.uid || !deviceId) return;
      isHeartbeatInFlight = true;
      try {
        const token = await getClientAccessToken();
        if (!isMounted || isKickingOut || !token) return;

        let res = await postHeartbeat(token);
        if (!isMounted || isKickingOut) return;

        if (res.status === 401) {
          // Wait briefly in case Supabase's own autoRefreshToken just rotated the token on tab wakeup
          await new Promise((resolve) => setTimeout(resolve, 350));
          if (!isMounted || isKickingOut) return;

          const { supabase } = await import('@/lib/supabase-client');
          const { data: sessionData } = await supabase.auth.getSession();
          const latestToken = sessionData?.session?.access_token;
          if (latestToken && latestToken !== token) {
            res = await postHeartbeat(latestToken);
            if (!isMounted || isKickingOut) return;
          }
        }

        if (res.status === 401) {
          // Retry once with a freshly refreshed token before counting toward session revocation
          const freshToken = await getRefreshedClientAccessToken();
          if (!isMounted || isKickingOut) return;
          if (freshToken && freshToken !== token) {
            res = await postHeartbeat(freshToken);
            if (!isMounted || isKickingOut) return;
          } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
            return;
          }
        }

        if (res.status === 401) {
          consecutive401Count += 1;
          if (consecutive401Count >= 2) {
            triggerKickout('انتهت صلاحية الجلسة أو تم تسجيل الدخول من جهاز آخر.');
          }
          return;
        }

        if (res.ok) {
          consecutive401Count = 0;
          const data = await res.json().catch(() => ({}));
          if (data?.conflict) {
            triggerKickout('تم تسجيل الدخول إلى هذا الحساب من جهاز آخر، تم إنهاء هذه الجلسة.');
          }
        }
      } catch {
      } finally {
        isHeartbeatInFlight = false;
      }
    };

    const initialTimer = setTimeout(() => {
      void sendHeartbeat();
    }, 80);
    const heartbeatInterval = setInterval(sendHeartbeat, 15000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (visibilityTimer) clearTimeout(visibilityTimer);
        // Delay slightly so Supabase's autoRefreshToken completes before heartbeat validates the JWT
        visibilityTimer = setTimeout(() => {
          void sendHeartbeat();
        }, 1200);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    // 2. Realtime broadcast channels for immediate zero-latency peer detection
    const phoneKey = user.phone ? user.phone.trim().replace(/[\s()-]/g, '') : '';
    const phoneDigits = user.phone ? user.phone.trim().replace(/\D/g, '') : '';
    const emailKey = (user as any).email ? String((user as any).email).trim().toLowerCase() : '';

    void import('@/lib/supabase-client').then(({ supabase }) => {
      if (!isMounted) return;

      const handleCheckActive = (payload: any, ch: any) => {
        const foreignDeviceId = payload?.payload?.deviceId || payload?.deviceId;
        if (foreignDeviceId && deviceId && foreignDeviceId !== deviceId) {
          void ch.send({
            type: 'broadcast',
            event: 'session_active',
            payload: { deviceId },
          });
        }
      };

      const handleForeignTakeover = (payload: any) => {
        const foreignDeviceId = payload?.payload?.deviceId || payload?.deviceId;
        if (foreignDeviceId && deviceId && foreignDeviceId !== deviceId && isMounted && !isKickingOut) {
          isKickingOut = true;
          toastRef.current({
            variant: 'destructive',
            title: 'تم تسجيل الدخول من جهاز آخر',
            description: 'تم تسجيل الدخول إلى هذا الحساب من جهاز آخر، تم إنهاء هذه الجلسة.',
            duration: 10000,
          });
          void forceKickoutRef.current();
        }
      };

      channel = supabase.channel('user-session-' + user.uid);
      channel.on('broadcast', { event: 'check_active_session' }, (payload: any) => handleCheckActive(payload, channel));
      channel.on('broadcast', { event: 'session_takeover' }, handleForeignTakeover);
      channel.subscribe();

      if (phoneDigits) {
        channelPhoneDigits = supabase.channel('user-session-phone-' + phoneDigits);
        channelPhoneDigits.on('broadcast', { event: 'check_active_session' }, (payload: any) => handleCheckActive(payload, channelPhoneDigits));
        channelPhoneDigits.on('broadcast', { event: 'session_takeover' }, handleForeignTakeover);
        channelPhoneDigits.subscribe();
      }

      if (phoneKey && phoneKey !== phoneDigits) {
        channelPhone = supabase.channel('user-session-phone-' + phoneKey);
        channelPhone.on('broadcast', { event: 'check_active_session' }, (payload: any) => handleCheckActive(payload, channelPhone));
        channelPhone.on('broadcast', { event: 'session_takeover' }, handleForeignTakeover);
        channelPhone.subscribe();
      }

      if (emailKey) {
        channelEmail = supabase.channel('user-session-email-' + emailKey);
        channelEmail.on('broadcast', { event: 'check_active_session' }, (payload: any) => handleCheckActive(payload, channelEmail));
        channelEmail.on('broadcast', { event: 'session_takeover' }, handleForeignTakeover);
        channelEmail.subscribe();
      }
    });

    return () => {
      isMounted = false;
      clearTimeout(initialTimer);
      if (visibilityTimer) clearTimeout(visibilityTimer);
      clearInterval(heartbeatInterval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      void import('@/lib/supabase-client').then(({ supabase }) => {
        try {
          if (channel) supabase.removeChannel(channel);
          if (channelPhoneDigits) supabase.removeChannel(channelPhoneDigits);
          if (channelPhone) supabase.removeChannel(channelPhone);
          if (channelEmail) supabase.removeChannel(channelEmail);
        } catch {}
      });
    };
  }, [user?.uid, user?.phone, (user as any)?.email, forceKickoutRef]);
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { supabase } from '@/lib/supabase-client';
import type { Trip, User } from '@/core/types';
import { getCaptainCancelCooldown, type CaptainCancelCooldownState } from '../services/captain-cancel-cooldown';
import {
  MAX_RADAR_REQUEST_AGE_MS,
  playSystemNotificationSound,
  type RadarLocation,
} from '../services/driver-radar-mapper';
import {
  mergePendingRadarRows,
  filterAndRankRadarRequests,
  hasNewPendingRequests,
} from '../services/driver-radar-requests-filter';

interface UseDriverRadarRequestsProps {
  user: User | null;
  driverStatus: string;
  pendingTripIds?: string[];
  effectiveCaptainLocation: RadarLocation | null;
  nearbyCells: string[];
  currentH3Cell: string;
}

export function useDriverRadarRequests({
  user,
  driverStatus,
  pendingTripIds,
  effectiveCaptainLocation,
  nearbyCells,
  currentH3Cell,
}: UseDriverRadarRequestsProps) {
  const t = useTranslations('captainDashboard');
  const [rawRequests, setRawRequests] = useState<Trip[]>([]);
  const [radarLockMessage, setRadarLockMessage] = useState('');
  const [cancelCooldown, setCancelCooldown] = useState<CaptainCancelCooldownState>(() => getCaptainCancelCooldown());
  const previousRequestIdsRef = useRef<Set<string>>(new Set());
  const pendingTripIdsRef = useRef<string[]>(pendingTripIds || []);

  useEffect(() => {
    pendingTripIdsRef.current = pendingTripIds || [];
  }, [pendingTripIds]);

  useEffect(() => {
    const handleCooldownChange = () => {
      setCancelCooldown(getCaptainCancelCooldown());
    };
    window.addEventListener('captain-cancel-cooldown-changed', handleCooldownChange);
    window.addEventListener('storage', handleCooldownChange);

    const interval = window.setInterval(() => {
      const live = getCaptainCancelCooldown();
      setCancelCooldown((prev) => {
        if (prev.isActive !== live.isActive || prev.remainingSeconds !== live.remainingSeconds) {
          return live;
        }
        return prev;
      });
    }, 1000);

    return () => {
      window.removeEventListener('captain-cancel-cooldown-changed', handleCooldownChange);
      window.removeEventListener('storage', handleCooldownChange);
      window.clearInterval(interval);
    };
  }, []);

  const effectiveCaptainLocationRef = useRef(effectiveCaptainLocation);
  effectiveCaptainLocationRef.current = effectiveCaptainLocation;
  const nearbyCellsRef = useRef(nearbyCells);
  nearbyCellsRef.current = nearbyCells;
  const driverStatusRef = useRef(driverStatus);
  driverStatusRef.current = driverStatus;
  const tRef = useRef(t);
  tRef.current = t;
  const userUidRef = useRef(user?.uid);
  userUidRef.current = user?.uid;
  const userRankRef = useRef(user?.rank || (user as any)?.tier || 'BRONZE');
  userRankRef.current = user?.rank || (user as any)?.tier || 'BRONZE';
  const channelIdRef = useRef(`driver-radar-${user?.uid || 'anonymous'}-${Math.random().toString(36).slice(2)}`);

  const checkTimeBundle = useCallback(async () => {
    const uid = userUidRef.current;
    const status = driverStatusRef.current;
    if (!uid || status !== 'active') {
      setRadarLockMessage('');
      return false;
    }

    const cooldown = getCaptainCancelCooldown();
    if (cooldown.isActive) {
      setRadarLockMessage('');
      return false;
    }

    setRadarLockMessage('');
    return true;
  }, []);

  const fetchPendingRequests = useCallback(async () => {
    const status = driverStatusRef.current;
    if (status !== 'active') {
      setRawRequests([]);
      setRadarLockMessage('');
      return;
    }

    const liveCooldown = getCaptainCancelCooldown();
    if (liveCooldown.isActive) {
      setRawRequests([]);
      setRadarLockMessage('');
      return;
    }

    const canUseRadar = await checkTimeBundle();
    if (!canUseRadar) {
      setRawRequests([]);
      return;
    }

    const loc = effectiveCaptainLocationRef.current;
    const cells = nearbyCellsRef.current;

    if (!loc || !cells || cells.length === 0) {
      setRawRequests([]);
      return;
    }

    const earliestCreatedAt = new Date(Date.now() - MAX_RADAR_REQUEST_AGE_MS).toISOString();
    const activePendingTripIds = pendingTripIdsRef.current;

    const { data, error } = await supabase.rpc('get_captain_radar_requests', {
      p_origin_h3: cells,
      p_since: earliestCreatedAt,
      p_limit: 50,
    });

    let allRows = Array.isArray(data)
      ? data.filter((r: any) => String(r?.status || '').toUpperCase() === 'PENDING')
      : [];

    if (activePendingTripIds && activePendingTripIds.length > 0) {
      const { data: pendingRows } = await supabase.rpc('get_captain_radar_requests', {
        p_request_ids: activePendingTripIds,
        p_limit: 50,
      });

      allRows = mergePendingRadarRows(allRows, pendingRows);
    }

    if (error) {
      if (process.env.NODE_ENV !== 'production') console.warn('[Driver radar] request fetch failed:', error);
      setRadarLockMessage(tRef.current('radarRequestsLoadFailed'));
      setRawRequests([]);
      return;
    }

    const rankedRequests = filterAndRankRadarRequests({
      allRows,
      activePendingTripIds,
      loc,
      cells,
      captainRank: userRankRef.current,
    });

    if (hasNewPendingRequests(rankedRequests, previousRequestIdsRef.current)) {
      playSystemNotificationSound();
    }

    previousRequestIdsRef.current = new Set(rankedRequests.map((req) => req.id));
    setRadarLockMessage('');
    setRawRequests(rankedRequests);
  }, [checkTimeBundle]);

  useEffect(() => {
    void fetchPendingRequests();
  }, [fetchPendingRequests, driverStatus]);

  const lastFetchedCellRef = useRef<string>('');
  useEffect(() => {
    if (driverStatus !== 'active' || !currentH3Cell) return;
    if (currentH3Cell !== lastFetchedCellRef.current) {
      lastFetchedCellRef.current = currentH3Cell;
      void fetchPendingRequests();
    }
  }, [driverStatus, currentH3Cell, fetchPendingRequests]);

  useEffect(() => {
    if (driverStatus !== 'active') return;

    const channel = supabase
      .channel(channelIdRef.current)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ride_requests' }, () => {
        void fetchPendingRequests();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_blocks' }, () => {
        void fetchPendingRequests();
      })
      .on('broadcast', { event: 'RIDE_REQUEST_CREATED' }, () => {
        void fetchPendingRequests();
      })
      .subscribe((status) => {
        if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && process.env.NODE_ENV !== 'production') {
          console.warn('[Driver radar] realtime channel issue:', status);
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [driverStatus, fetchPendingRequests, user?.uid]);

  useEffect(() => {
    if (driverStatus !== 'active') return;
    const intervalId = window.setInterval(() => {
      void fetchPendingRequests();
    }, 2_500);
    return () => window.clearInterval(intervalId);
  }, [driverStatus, fetchPendingRequests]);

  useEffect(() => {
    if (!cancelCooldown.isActive) return;
    const interval = window.setInterval(() => {
      const nextState = getCaptainCancelCooldown();
      setCancelCooldown(nextState);
      if (!nextState.isActive) {
        void fetchPendingRequests();
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [cancelCooldown.isActive, fetchPendingRequests]);

  return {
    rawRequests,
    radarLockMessage,
    cancelCooldown,
    fetchPendingRequests,
  };
}

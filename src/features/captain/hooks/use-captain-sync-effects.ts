'use client';

import React from 'react';
import { supabase } from '@/lib/supabase-client';
import type { Trip } from '@/core/types';
import type {
  CaptainDashboardAction,
  CaptainDashboardState,
} from '../state/captain-state-machine';
import { getCaptainTripStepFromStatus } from '../state/captain-state-machine';
import type { useDriverOperations } from './use-driver-operations';
import type { useToast } from '@/hooks/use-toast';

interface CaptainSyncEffectsParams {
  driverOps: ReturnType<typeof useDriverOperations>;
  isOffline: boolean;
  state: CaptainDashboardState;
  dispatch: React.Dispatch<CaptainDashboardAction>;
  toast: ReturnType<typeof useToast>['toast'];
  t: (key: string) => string;
}

export function useCaptainSyncEffects({
  driverOps,
  isOffline,
  state,
  dispatch,
  toast,
  t,
}: CaptainSyncEffectsParams) {
  const knownRequestIdsRef = React.useRef<Set<string> | null>(null);
  const lastActiveTripRef = React.useRef<{ requestId: string; riderId: string; riderName?: string } | null>(null);
  const pendingOfflineIdleSyncRef = React.useRef(false);

  React.useEffect(() => {
    if (driverOps?.activeRequest?.id) {
      const riderId = driverOps.activeRequest.riderId || driverOps.acceptedRider?.uid || '';
      if (riderId) {
        lastActiveTripRef.current = {
          requestId: driverOps.activeRequest.id,
          riderId,
          riderName: driverOps.acceptedRider?.name,
        };
      }
    }
  }, [driverOps?.activeRequest, driverOps?.acceptedRider]);

  // Auto idle on network offline, and reconcile with server as soon as connectivity returns
  React.useEffect(() => {
    if (!driverOps) return;
    if (isOffline) {
      if (driverOps.driverStatus === 'active') {
        pendingOfflineIdleSyncRef.current = true;
        void driverOps.toggleDriverStatus('idle');
      }
      return;
    }
    if (pendingOfflineIdleSyncRef.current) {
      pendingOfflineIdleSyncRef.current = false;
      void driverOps.toggleDriverStatus('idle');
    }
  }, [driverOps, isOffline]);

  // Sync active trip status with server
  React.useEffect(() => {
    if (!driverOps) return;
    if (driverOps.activeRequest) {
      const syncedStep = getCaptainTripStepFromStatus(driverOps.activeRequest.status);
      const isSameTrip = state.selectedRequest?.id === driverOps.activeRequest.id;
      if (isSameTrip) {
        if (state.tripStep !== syncedStep) {
          dispatch({ type: 'SERVER_ACCEPTED', request: driverOps.activeRequest, step: syncedStep });
        }
        return;
      }
      dispatch({ type: 'SERVER_ACCEPTED', request: driverOps.activeRequest, step: syncedStep });
      return;
    }
    if (state.screen === 'ACTIVE_TRIP') {
      const targetRequestId = lastActiveTripRef.current?.requestId || state.selectedRequest?.id;
      if (!targetRequestId) {
        dispatch({ type: 'TRIP_CANCELLED' });
        return;
      }

      let isCurrent = true;
      void (async () => {
        try {
          const { data } = await supabase
            .from('ride_requests')
            .select('status')
            .eq('id', targetRequestId)
            .maybeSingle();

          if (!isCurrent) return;

          const serverStatus = String(data?.status || '').toUpperCase();
          if (serverStatus === 'COMPLETED') {
            const fallbackTrip = lastActiveTripRef.current || (state.selectedRequest?.id ? {
              requestId: state.selectedRequest.id,
              riderId: state.selectedRequest.riderId || driverOps?.acceptedRider?.uid || '',
              riderName: driverOps?.acceptedRider?.name,
            } : undefined);
            dispatch({ type: 'TRIP_COMPLETED', completedTrip: fallbackTrip });
          } else {
            // Cancelled or any non-completed state: cleanly reset to radar with NO rating modal
            dispatch({ type: 'TRIP_CANCELLED' });
          }
        } catch {
          if (isCurrent) {
            dispatch({ type: 'TRIP_CANCELLED' });
          }
        }
      })();

      return () => {
        isCurrent = false;
      };
    }
  }, [driverOps, driverOps?.activeRequest, state.screen, state.selectedRequest?.id, state.selectedRequest?.riderId, state.tripStep, dispatch]);

  // Sync pending offer state with driverOps
  React.useEffect(() => {
    if (state.tripStep === 'OFFER_SUBMITTED' && !driverOps?.pendingOfferRequestId && !driverOps?.activeRequest) {
      dispatch({ type: 'OFFER_CANCELLED' });
    }
  }, [state.tripStep, driverOps?.pendingOfferRequestId, driverOps?.activeRequest, dispatch]);

  // Check bidding request still pending
  React.useEffect(() => {
    if (state.screen !== 'BIDDING' || !state.selectedRequest?.id) return;
    const requestId = state.selectedRequest.id;
    let isCancelled = false;

    const checkStillPending = async () => {
      const { data: radarRows, error } = await supabase.rpc('get_captain_radar_requests', {
        p_request_ids: [requestId],
        p_limit: 5,
      });
      if (isCancelled || error) return;
      const data = Array.isArray(radarRows)
        ? radarRows.find(
            (r: any) =>
              String(r?.id) === String(requestId) &&
              String(r?.status || '').toUpperCase() === 'PENDING'
          ) ?? null
        : null;
      if (!data) {
        toast({ title: t('requestNoLongerAvailableTitle'), description: t('requestNoLongerAvailableBody') });
        dispatch({ type: 'IGNORE_REQUEST', requestId });
        return;
      }
      const row = data as Record<string, unknown>;
      const createdAt = row.created_at ? new Date(row.created_at as string).getTime() : 0;
      if (createdAt > 0 && Date.now() - createdAt > 240_000) {
        toast({ title: t('requestNoLongerAvailableTitle'), description: t('requestNoLongerAvailableBody') });
        dispatch({ type: 'IGNORE_REQUEST', requestId });
      }
    };

    const intervalId = window.setInterval(() => void checkStillPending(), 5_000);
    return () => {
      isCancelled = true;
      window.clearInterval(intervalId);
    };
  }, [state.screen, state.selectedRequest?.id, toast, t, dispatch]);

  // Notifications for incoming requests
  React.useEffect(() => {
    if (!driverOps) return;
    const nextIds = new Set(driverOps.requests.map((request: Trip) => request.id));
    const previousIds = knownRequestIdsRef.current;
    if (!previousIds) {
      knownRequestIdsRef.current = nextIds;
      if (nextIds.size > 0 && driverOps.driverStatus === 'active') {
        toast({ title: t('nearbyRequestsToastTitle'), description: t('nearbyRequestsToastBody') });
      }
      return;
    }
    const hasNewRequest = [...nextIds].some((id) => !previousIds.has(id));
    knownRequestIdsRef.current = nextIds;
    if (!hasNewRequest || driverOps.driverStatus !== 'active') return;
    toast({ title: t('newRequestToastTitle'), description: t('newRequestToastBody') });
  }, [driverOps, driverOps?.driverStatus, driverOps?.requests, t, toast]);

  // Open radar on custom event
  React.useEffect(() => {
    const handleOpen = () => dispatch({ type: 'OPEN_RADAR' });
    window.addEventListener('open-captain-dashboard', handleOpen);
    return () => window.removeEventListener('open-captain-dashboard', handleOpen);
  }, [dispatch]);

  // Smooth scroll to top on screen change
  React.useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [state.screen]);
}

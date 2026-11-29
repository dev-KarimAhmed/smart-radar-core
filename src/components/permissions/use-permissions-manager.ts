import { useState, useEffect, useCallback } from 'react';
import {
  type PermissionCheckStatus,
  type DetectedEnvironment,
  getDetectedEnvironment,
} from './permissions-types';
import {
  requestBrowserLocation,
  requestBrowserClipboard,
} from './permissions-requests';

export function usePermissionsManager() {
  const [mounted, setMounted] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [locationStatus, setLocationStatus] = useState<PermissionCheckStatus>('checking');
  const [clipboardStatus, setClipboardStatus] = useState<PermissionCheckStatus>('checking');
  const [isRequestingLocation, setIsRequestingLocation] = useState(false);
  const [isRequestingClipboard, setIsRequestingClipboard] = useState(false);
  const [isSecureContext, setIsSecureContext] = useState(true);
  const [showInstructions, setShowInstructions] = useState(false);
  const [hasUserDismissed, setHasUserDismissed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.sessionStorage.getItem('radar_permissions_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [isChecking, setIsChecking] = useState(false);
  const [detectedEnv, setDetectedEnv] = useState<DetectedEnvironment>('other');

  useEffect(() => {
    setMounted(true);
    setDetectedEnv(getDetectedEnvironment());
  }, []);

  const checkPermissions = useCallback(async () => {
    if (typeof window === 'undefined') return;

    // 0. Verify HTTPS / Secure Context
    const secure = window.isSecureContext || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    setIsSecureContext(secure);

    // 1. Geolocation Check via Permissions API
    let queriedGeoState: PermissionCheckStatus | null = null;
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocationStatus('denied');
      setIsOpen(true);
    } else if (navigator.permissions?.query) {
      try {
        const geoPerm = await navigator.permissions.query({ name: 'geolocation' });
        const state = geoPerm.state as PermissionCheckStatus;
        queriedGeoState = state;
        setLocationStatus(state);
        if (state === 'denied' && !hasUserDismissed) {
          setIsOpen(true);
        }
        geoPerm.onchange = () => {
          const next = geoPerm.state as PermissionCheckStatus;
          setLocationStatus(next);
          if (next === 'denied') {
            setIsOpen(true);
          }
        };
      } catch {
        // iOS Safari throws on permissions.query({ name: 'geolocation' })
      }
    }

    // Only verify hardware fix passively when browser permission is already granted;
    // avoid triggering an unsolicited geolocation prompt on every page load (F-006).
    if (
      typeof navigator !== 'undefined' &&
      navigator.geolocation &&
      queriedGeoState === 'granted'
    ) {
      navigator.geolocation.getCurrentPosition(
        () => {
          setLocationStatus('granted');
        },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            setLocationStatus('denied');
          }
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
      );
    } else if (queriedGeoState === null && typeof navigator !== 'undefined' && navigator.geolocation) {
      setLocationStatus('prompt');
    }

    // 2. Clipboard Check
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      setClipboardStatus('denied');
    } else if (navigator.permissions?.query) {
      try {
        const clipPerm = await navigator.permissions.query({ name: 'clipboard-read' as any });
        const cState = clipPerm.state as PermissionCheckStatus;
        setClipboardStatus(cState);
        clipPerm.onchange = () => {
          const next = clipPerm.state as PermissionCheckStatus;
          setClipboardStatus(next);
          if (next === 'denied') {
            setIsOpen(true);
          }
        };
      } catch {
        setClipboardStatus('prompt');
      }
    } else {
      setClipboardStatus('prompt');
    }
  }, []);

  const requestLocation = () => {
    requestBrowserLocation({
      onStatus: setLocationStatus,
      onLoading: setIsRequestingLocation,
    });
  };

  const requestClipboard = async () => {
    await requestBrowserClipboard({
      onStatus: setClipboardStatus,
      onLoading: setIsRequestingClipboard,
    });
  };

  const handleRecheck = useCallback(async () => {
    setIsChecking(true);
    if (locationStatus !== 'granted') {
      requestLocation();
    }
    if (clipboardStatus !== 'granted') {
      void requestClipboard();
    }
    await checkPermissions();
    setTimeout(() => setIsChecking(false), 600);
  }, [checkPermissions, locationStatus, clipboardStatus]);

  useEffect(() => {
    void checkPermissions();

    const handleOpen = () => {
      setHasUserDismissed(false);
      setIsOpen(true);
      void checkPermissions();
    };

    const handleLocationDenied = () => {
      setLocationStatus('denied');
      setHasUserDismissed(false);
      setIsOpen(true);
    };

    const handleLocationGranted = () => {
      setLocationStatus('granted');
    };

    window.addEventListener('open-system-permissions-modal', handleOpen);
    window.addEventListener('system-location-denied', handleLocationDenied);
    window.addEventListener('system-location-granted', handleLocationGranted);

    return () => {
      window.removeEventListener('open-system-permissions-modal', handleOpen);
      window.removeEventListener('system-location-denied', handleLocationDenied);
      window.removeEventListener('system-location-granted', handleLocationGranted);
    };
  }, [checkPermissions]);

  useEffect(() => {
    if (hasUserDismissed) return;

    const isLocGranted = locationStatus === 'granted';
    const isClipGranted = clipboardStatus === 'granted';

    if (locationStatus === 'denied' || locationStatus === 'prompt' || clipboardStatus === 'denied') {
      setIsOpen(true);
    } else if (!isSecureContext) {
      setIsOpen(true);
    } else if (isLocGranted && isClipGranted) {
      setIsOpen(false);
    }
  }, [locationStatus, clipboardStatus, isSecureContext, hasUserDismissed]);

  const dismissModal = () => {
    setHasUserDismissed(true);
    setIsOpen(false);
    try {
      window.sessionStorage.setItem('radar_permissions_dismissed', '1');
    } catch {}
  };

  const allGranted = locationStatus === 'granted' && clipboardStatus === 'granted';
  const hasAnyDenied = locationStatus === 'denied' || clipboardStatus === 'denied';

  return {
    mounted,
    isOpen,
    setIsOpen,
    locationStatus,
    clipboardStatus,
    isRequestingLocation,
    isRequestingClipboard,
    isSecureContext,
    showInstructions,
    setShowInstructions,
    isChecking,
    detectedEnv,
    allGranted,
    hasAnyDenied,
    requestLocation,
    requestClipboard,
    handleRecheck,
    dismissModal,
  };
}

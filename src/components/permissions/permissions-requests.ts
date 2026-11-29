import type { PermissionCheckStatus } from './permissions-types';

export function requestBrowserLocation(callbacks: {
  onStatus: (status: PermissionCheckStatus) => void;
  onLoading: (loading: boolean) => void;
}) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    callbacks.onStatus('denied');
    return;
  }

  callbacks.onLoading(true);
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      callbacks.onStatus('granted');
      callbacks.onLoading(false);
      if (typeof window !== 'undefined') {
        try {
          const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          window.localStorage.setItem('radar_last_known_gps', JSON.stringify(loc));
          window.localStorage.setItem('smart_radar_last_known_location', JSON.stringify(loc));
        } catch {}
        window.dispatchEvent(new CustomEvent('system-location-granted'));
        window.dispatchEvent(new CustomEvent('request-live-location'));
      }
    },
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        callbacks.onLoading(false);
        callbacks.onStatus('denied');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        () => {
          callbacks.onStatus('granted');
          callbacks.onLoading(false);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('system-location-granted'));
            window.dispatchEvent(new CustomEvent('request-live-location'));
          }
        },
        (err2) => {
          callbacks.onLoading(false);
          if (err2.code === err2.PERMISSION_DENIED) {
            callbacks.onStatus('denied');
          }
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
      );
    },
    { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
  );
}

export async function requestBrowserClipboard(callbacks: {
  onStatus: (status: PermissionCheckStatus) => void;
  onLoading: (loading: boolean) => void;
}) {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
    callbacks.onStatus('denied');
    return;
  }

  callbacks.onLoading(true);
  try {
    await navigator.clipboard.readText();
    callbacks.onStatus('granted');
  } catch {
    callbacks.onStatus('denied');
  } finally {
    callbacks.onLoading(false);
  }
}

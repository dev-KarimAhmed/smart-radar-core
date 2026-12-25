import { buildZeroSharedDiscountMatrix, type SharedRideDiscountMatrix } from '../services/coride-seat-capacity-and-matrix';

export function buildFilledDiscountMatrix(seats: number, pct: number): SharedRideDiscountMatrix {
  const m = buildZeroSharedDiscountMatrix(seats);
  const next = m.cells.map((row) => row.map((val, colIdx) => (val !== null && colIdx >= 1 ? pct : val)));
  return { ...m, cells: next };
}

export interface CaptainCoridePrefs {
  isAvailable: boolean;
  seatCapacity: number;
  shareDiscount: number;
}

export function loadCaptainCoridePrefs(uid?: string): CaptainCoridePrefs | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(`coride_captain_prefs_${uid}`);
    return raw ? (JSON.parse(raw) as CaptainCoridePrefs) : null;
  } catch {
    return null;
  }
}

export function saveCaptainCoridePrefs(uid: string | undefined, prefs: CaptainCoridePrefs): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.setItem(`coride_captain_prefs_${uid}`, JSON.stringify(prefs));
  } catch {}
}

export function buildSampleCaptainRoutes(seatCapacity: number, includePeerRider: boolean) {
  const extraRiders = includePeerRider ? Math.max(1, seatCapacity - 1) : 0;
  return [
    {
      requestId: 'req-cap-r1',
      riderId: 'rider-1',
      riderOrderIndex: 1,
      routeLinkUrl: 'https://radar.bynkcom.app/route/r1',
      origin: { lat: 30.0444, lng: 31.2357 },
      destination: { lat: 30.1219, lng: 31.4056 },
      startCorridorMeters: 0,
      endCorridorMeters: 10000,
      durationSeconds: 1200,
    },
    ...Array.from({ length: extraRiders }, (_, idx) => ({
      requestId: `req-cap-r${idx + 2}`,
      riderId: `rider-${idx + 2}`,
      riderOrderIndex: idx + 2,
      routeLinkUrl: `https://radar.bynkcom.app/route/r${idx + 2}`,
      origin: { lat: 30.06, lng: 31.27 },
      destination: { lat: 30.1, lng: 31.35 },
      startCorridorMeters: 2000,
      endCorridorMeters: 7000,
      durationSeconds: 600,
    })),
  ];
}

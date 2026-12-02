
import { supabase } from '@/lib/supabase-client';

let timeDelta = 0;
let isSynced = false;
let monotonicServerBaseMs: number | null = null;
let monotonicPerfBaseMs: number | null = null;
let inFlightSync: Promise<void> | null = null;

export async function syncServerTime(force = false): Promise<void> {
  if (isSynced && !force) return;
  if (inFlightSync) return inFlightSync;

  inFlightSync = (async () => {
    try {
      const start = Date.now();
      const startPerf = typeof performance !== 'undefined' ? performance.now() : null;
      const { data, error } = await supabase.rpc('get_server_time');
      if (error || !data) return;
      const end = Date.now();
      const endPerf = typeof performance !== 'undefined' ? performance.now() : null;
      const rtt = end - start;
      const serverTime = new Date(data).getTime();
      if (!Number.isFinite(serverTime)) return;

      // serverTime is approximately the time at start + rtt/2
      const estimatedServerTime = serverTime + rtt / 2;
      timeDelta = estimatedServerTime - end;
      if (startPerf !== null && endPerf !== null) {
        monotonicServerBaseMs = estimatedServerTime;
        monotonicPerfBaseMs = endPerf;
      }
      isSynced = true;
    } catch (error) {
      console.warn('Failed to sync server time', error);
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

export function getServerTime(): number {
  if (
    monotonicServerBaseMs !== null &&
    monotonicPerfBaseMs !== null &&
    typeof performance !== 'undefined'
  ) {
    return Math.round(monotonicServerBaseMs + (performance.now() - monotonicPerfBaseMs));
  }
  return Date.now() + timeDelta;
}

export function getSyncedDate(): Date {
  return new Date(getServerTime());
}


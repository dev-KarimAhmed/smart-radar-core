import { dexieDb } from '@/lib/dexie-db';
import { supabase } from '@/lib/supabase-client';

const LEGACY_MIGRATED_PREFIX = 'radar_favorites_legacy_migrated_';
const PREFERRED_CAPTAIN_PREFIX = 'radar_preferred_captain_';

let legacyPushAttempted = false;

export async function readFavoriteIdsCache(): Promise<Set<string>> {
  try {
    const rows = await dexieDb.favoriteCaptainIds.toArray();
    return new Set(rows.map((row) => String(row.captainId)).filter(Boolean));
  } catch {
    return new Set();
  }
}

export async function writeFavoriteIdsCache(captainIds: Set<string>): Promise<void> {
  try {
    await dexieDb.favoriteCaptainIds.clear();
    if (captainIds.size > 0) {
      await dexieDb.favoriteCaptainIds.bulkPut(
        [...captainIds].map((captainId) => ({ captainId, heartedAt: Date.now() })),
      );
    }
  } catch {
    // Non-fatal offline cache error
  }
}

export function removePreferredCaptainKey(captainId: string): void {
  if (typeof window === 'undefined' || !captainId) return;
  try {
    window.localStorage.removeItem(`${PREFERRED_CAPTAIN_PREFIX}${captainId}`);
  } catch {}
}

export async function pruneStaleFavoriteCache(authoritativeIds: Set<string>): Promise<void> {
  await writeFavoriteIdsCache(authoritativeIds);

  try {
    const cachedCards = await dexieDb.favoriteCaptains.toArray();
    const staleIds = cachedCards
      .filter((row) => !authoritativeIds.has(String(row?.captainId || '')))
      .map((row) => row.id)
      .filter((id): id is number => id !== undefined);
    if (staleIds.length > 0) {
      await dexieDb.favoriteCaptains.bulkDelete(staleIds);
    }
  } catch {}

  if (typeof window !== 'undefined') {
    try {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const key = window.localStorage.key(i);
        if (!key?.startsWith(PREFERRED_CAPTAIN_PREFIX)) continue;
        const capId = key.slice(PREFERRED_CAPTAIN_PREFIX.length);
        if (!authoritativeIds.has(capId)) {
          window.localStorage.removeItem(key);
        }
      }
    } catch {}
  }
}

export async function pushFavoritesFromLegacyCache(riderId: string): Promise<void> {
  if (legacyPushAttempted || !riderId) return;
  legacyPushAttempted = true;

  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage.getItem(`${LEGACY_MIGRATED_PREFIX}${riderId}`) === '1') {
        return;
      }
    } catch {}
  }

  try {
    const legacy = await dexieDb.favoriteCaptains.toArray();
    const captainIds = [
      ...new Set(legacy.map((row) => String(row?.captainId || '')).filter(Boolean)),
    ];

    if (captainIds.length > 0) {
      const { error } = await supabase
        .from('rider_favorite_captains')
        .upsert(
          captainIds.map((captainId) => ({ rider_id: riderId, captain_id: captainId })),
          { onConflict: 'rider_id,captain_id', ignoreDuplicates: true },
        );
      if (error) return;
    }

    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(`${LEGACY_MIGRATED_PREFIX}${riderId}`, '1');
      } catch {}
    }
  } catch {
    // Non-fatal fallback when offline
  }
}

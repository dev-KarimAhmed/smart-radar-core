import { supabase } from '@/lib/supabase-client';
import type { ReferredRiderInfo } from './referral-types';

const CAPTAIN_FAVORITES_KEY_PREFIX = 'radar_captain_favorite_riders_';

function getLocalFavoriteRiders(captainId: string): ReferredRiderInfo[] {
  if (typeof window === 'undefined' || !captainId) return [];
  try {
    const raw = window.localStorage.getItem(CAPTAIN_FAVORITES_KEY_PREFIX + captainId);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(stripRiderPhone) : [];
  } catch {
    return [];
  }
}

// Rider phone numbers are never cached on the captain's device (privacy, audit RC-07/RC-09).
function stripRiderPhone(rider: ReferredRiderInfo): ReferredRiderInfo {
  const { rider_phone: _omit, ...rest } = rider;
  return rest;
}

function saveLocalFavoriteRiders(captainId: string, riders: ReferredRiderInfo[]) {
  if (typeof window === 'undefined' || !captainId) return;
  try {
    window.localStorage.setItem(
      CAPTAIN_FAVORITES_KEY_PREFIX + captainId,
      JSON.stringify(riders.map(stripRiderPhone)),
    );
  } catch {}
}

async function resolveCaptainId(captainId?: string): Promise<string | undefined> {
  if (captainId) return captainId;
  const { data: authData } = await supabase.auth.getUser();
  if (authData?.user?.id) return authData.user.id;

  if (typeof window !== 'undefined') {
    try {
      const rawSb = window.localStorage.getItem('sb-auth-token') || window.localStorage.getItem('supabase.auth.token');
      if (rawSb) {
        const parsed = JSON.parse(rawSb);
        if (parsed?.user?.id) return String(parsed.user.id);
      }
    } catch {}
  }

  return undefined;
}

/**
 * Gets the list of favorite riders for the current captain from captain_favorite_riders.
 * Reads local cache first for instant UI response and synchronizes with Supabase.
 */
export async function getCaptainFavoriteRiders(captainId?: string): Promise<ReferredRiderInfo[]> {
  const resolvedCaptainId = await resolveCaptainId(captainId);

  const localList = resolvedCaptainId ? getLocalFavoriteRiders(resolvedCaptainId) : [];
  const resultMap = new Map<string, ReferredRiderInfo>();
  for (const item of localList) {
    resultMap.set(item.rider_id, item);
  }

  try {
    let query = supabase
      .from('captain_favorite_riders')
      .select('rider_id, created_at')
      .order('created_at', { ascending: false });

    if (resolvedCaptainId) {
      query = query.eq('captain_id', resolvedCaptainId);
    }

    const { data, error } = await query;
    if (!error && Array.isArray(data) && data.length === 0) {
      // Server is the source of truth: an empty list must also empty the local cache.
      resultMap.clear();
      if (resolvedCaptainId) saveLocalFavoriteRiders(resolvedCaptainId, []);
    } else if (!error && Array.isArray(data)) {
      const riderIds = Array.from(
        new Set(data.map((row: any) => String(row?.rider_id || '')).filter(Boolean)),
      );

      const profileMap = new Map<string, any>();
      if (riderIds.length > 0) {
        try {
          const { data: safeProfiles, error: rpcErr } = await supabase.rpc(
            'get_safe_counterpart_profiles',
            { p_user_ids: riderIds },
          );
          if (!rpcErr && Array.isArray(safeProfiles)) {
            for (const prof of safeProfiles) {
              if (prof?.id) profileMap.set(String(prof.id), prof);
            }
          }
        } catch {
          // Safe fallback: return favorite link rows even if profile hydration fails
        }
      }

      // Rebuild from the server rows only, so riders removed elsewhere drop out of the cache.
      const localById = new Map(resultMap);
      resultMap.clear();
      for (const row of data) {
        const rId = String(row.rider_id);
        const profile = profileMap.get(rId);
        const existingLocal = localById.get(rId);

        resultMap.set(rId, {
          rider_id: rId,
          rider_name: profile?.full_name || existingLocal?.rider_name,
          rider_serial: profile?.serial_id || existingLocal?.rider_serial,
          linked_at: row.created_at || existingLocal?.linked_at || new Date().toISOString(),
          rating: profile?.rating,
          rating_count: profile?.rating_count,
        });
      }

      if (resolvedCaptainId) {
        saveLocalFavoriteRiders(resolvedCaptainId, Array.from(resultMap.values()));
      }
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[Captain Referral] Fetch remote favorites warning:', err);
    }
  }

  return Array.from(resultMap.values());
}

/**
 * Gets a set of favorite rider IDs for the captain.
 */
export async function fetchFavoriteRiderIds(captainId?: string): Promise<Set<string>> {
  const riders = await getCaptainFavoriteRiders(captainId);
  return new Set(riders.map((r) => String(r.rider_id)).filter(Boolean));
}

/**
 * Sets or removes a rider from the captain's favorites.
 * Writes to local storage immediately and syncs with Supabase.
 */
export async function setCaptainFavoriteRider(
  riderId: string,
  isFavorite: boolean,
  riderMeta?: { name?: string; phone?: string; serial?: string },
  captainId?: string,
): Promise<boolean> {
  if (!riderId) return false;
  const resolvedCaptainId = await resolveCaptainId(captainId);
  if (!resolvedCaptainId) return false;

  const localList = getLocalFavoriteRiders(resolvedCaptainId);
  if (isFavorite) {
    const existsIndex = localList.findIndex((r) => r.rider_id === riderId);
    if (existsIndex >= 0) {
      localList[existsIndex] = {
        ...localList[existsIndex],
        rider_name: riderMeta?.name || localList[existsIndex].rider_name,
        rider_serial: riderMeta?.serial || localList[existsIndex].rider_serial,
      };
    } else {
      localList.unshift({
        rider_id: riderId,
        rider_name: riderMeta?.name,
        rider_serial: riderMeta?.serial,
        linked_at: new Date().toISOString(),
      });
    }
    saveLocalFavoriteRiders(resolvedCaptainId, localList);
  } else {
    const filtered = localList.filter((r) => r.rider_id !== riderId);
    saveLocalFavoriteRiders(resolvedCaptainId, filtered);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('radar_favorites_updated', { detail: { riderId, isFavorite } }));
    window.dispatchEvent(new CustomEvent('captain-favorites-updated', { detail: { riderId, isFavorite } }));
  }

  try {
    if (isFavorite) {
      await supabase
        .from('captain_favorite_riders')
        .upsert(
          { captain_id: resolvedCaptainId, rider_id: riderId },
          { onConflict: 'captain_id,rider_id', ignoreDuplicates: true },
        );
    } else {
      await supabase
        .from('captain_favorite_riders')
        .delete()
        .eq('captain_id', resolvedCaptainId)
        .eq('rider_id', riderId);
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[Captain Referral] Remote favorite sync warning:', err);
    }
  }

  return true;
}

/**
 * Adds a rider to the captain's favorite riders list.
 */
export async function addCaptainFavoriteRider(
  riderId: string,
  captainId?: string,
  riderMeta?: { name?: string; phone?: string; serial?: string },
): Promise<boolean> {
  return setCaptainFavoriteRider(riderId, true, riderMeta, captainId);
}

/**
 * Checks if a rider is in the captain's favorite riders list.
 */
export async function isCaptainFavoriteRider(riderId: string, captainId?: string): Promise<boolean> {
  if (!riderId) return false;
  const resolvedCaptainId = await resolveCaptainId(captainId);

  if (resolvedCaptainId) {
    const local = getLocalFavoriteRiders(resolvedCaptainId);
    if (local.some((r) => r.rider_id === riderId)) {
      return true;
    }
  }

  if (!resolvedCaptainId) return false;

  try {
    const { data, error } = await supabase
      .from('captain_favorite_riders')
      .select('rider_id')
      .eq('captain_id', resolvedCaptainId)
      .eq('rider_id', riderId)
      .maybeSingle();

    if (error) return false;
    return Boolean(data);
  } catch {
    return false;
  }
}

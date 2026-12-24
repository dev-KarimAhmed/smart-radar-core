import { supabase } from '@/lib/supabase-client';

/**
 * Operational captain -> rider favorites service (decoupled from referral links).
 * Owns reads/writes against public.captain_favorite_riders and its local cache mirror.
 */
export interface FavoriteRiderRecord {
  rider_id: string;
  rider_name?: string;
  rider_phone?: string;
  rider_serial?: string;
  linked_at: string;
  last_interacted_at?: string;
  is_active?: boolean;
  days_inactive?: number;
  rating?: number;
  rating_count?: number;
}

const CAPTAIN_FAVORITES_KEY_PREFIX = 'radar_captain_favorite_riders_';

// Rider phone numbers are never cached on the captain's device (privacy, audit RC-07/RC-09).
function stripRiderPhone(rider: FavoriteRiderRecord): FavoriteRiderRecord {
  const { rider_phone: _omit, ...rest } = rider;
  return rest;
}

function getLocalFavoriteRiders(captainId: string): FavoriteRiderRecord[] {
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

function saveLocalFavoriteRiders(captainId: string, riders: FavoriteRiderRecord[]): void {
  if (typeof window === 'undefined' || !captainId) return;
  try {
    window.localStorage.setItem(CAPTAIN_FAVORITES_KEY_PREFIX + captainId, JSON.stringify(riders.map(stripRiderPhone)));
  } catch {
    // Ignore storage quota errors
  }
}

async function resolveCurrentCaptainId(explicitCaptainId?: string): Promise<string | undefined> {
  if (explicitCaptainId) return explicitCaptainId;
  const { data: authData } = await supabase.auth.getUser();
  if (authData?.user?.id) return authData.user.id;
  if (typeof window !== 'undefined') {
    try {
      const rawSb =
        window.localStorage.getItem('sb-auth-token') ||
        window.localStorage.getItem('supabase.auth.token');
      if (rawSb) {
        const parsed = JSON.parse(rawSb);
        if (parsed?.user?.id) return String(parsed.user.id);
      }
    } catch {
      // Ignore parse errors
    }
  }
  return undefined;
}

export async function getCaptainFavoriteRiders(captainId?: string): Promise<FavoriteRiderRecord[]> {
  const resolvedCaptainId = await resolveCurrentCaptainId(captainId);
  const localList = resolvedCaptainId ? getLocalFavoriteRiders(resolvedCaptainId) : [];
  const resultMap = new Map<string, FavoriteRiderRecord>();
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
    if (!error && Array.isArray(data)) {
      const reconciled = new Map<string, FavoriteRiderRecord>();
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
          // Safe fallback when counterpart profile RPC is unavailable
        }
      }

      for (const row of data) {
        const rId = String(row.rider_id);
        const profile = profileMap.get(rId);
        const existingLocal = resultMap.get(rId);

        reconciled.set(rId, {
          rider_id: rId,
          rider_name: profile?.full_name || existingLocal?.rider_name,
          rider_serial: profile?.serial_id || existingLocal?.rider_serial,
          linked_at: row.created_at || existingLocal?.linked_at || new Date().toISOString(),
          rating: profile?.rating,
          rating_count: profile?.rating_count,
        });
      }

      const reconciledList = Array.from(reconciled.values());
      if (resolvedCaptainId) {
        saveLocalFavoriteRiders(resolvedCaptainId, reconciledList);
      }
      return reconciledList;
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[Captain Favorites] Fetch remote favorites warning:', err);
    }
  }

  return Array.from(resultMap.values());
}

export async function fetchFavoriteRiderIds(captainId?: string): Promise<Set<string>> {
  const riders = await getCaptainFavoriteRiders(captainId);
  return new Set(riders.map((r) => String(r.rider_id)).filter(Boolean));
}

export async function setCaptainFavoriteRider(
  riderId: string,
  isFavorite: boolean,
  riderMeta?: { name?: string; phone?: string; serial?: string },
  captainId?: string,
): Promise<boolean> {
  if (!riderId) return false;
  const resolvedCaptainId = await resolveCurrentCaptainId(captainId);
  if (!resolvedCaptainId) return false;

  const localList = getLocalFavoriteRiders(resolvedCaptainId);
  const previousList = localList.map((r) => ({ ...r }));
  const emitFavEvents = (fav: boolean) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('radar_favorites_updated', { detail: { riderId, isFavorite: fav } }));
      window.dispatchEvent(new CustomEvent('captain-favorites-updated', { detail: { riderId, isFavorite: fav } }));
    }
  };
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
    saveLocalFavoriteRiders(resolvedCaptainId, localList.filter((r) => r.rider_id !== riderId));
  }
  emitFavEvents(isFavorite);

  try {
    const { error } = isFavorite
      ? await supabase.from('captain_favorite_riders').upsert({ captain_id: resolvedCaptainId, rider_id: riderId }, { onConflict: 'captain_id,rider_id', ignoreDuplicates: true })
      : await supabase.from('captain_favorite_riders').delete().eq('captain_id', resolvedCaptainId).eq('rider_id', riderId);
    if (error) throw error;
    return true;
  } catch (err) {
    saveLocalFavoriteRiders(resolvedCaptainId, previousList);
    emitFavEvents(!isFavorite);
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[Captain Favorites] Remote favorite sync warning:', err);
    }
    return false;
  }
}

export async function addCaptainFavoriteRider(
  riderId: string,
  captainId?: string,
  riderMeta?: { name?: string; phone?: string; serial?: string },
): Promise<boolean> {
  return setCaptainFavoriteRider(riderId, true, riderMeta, captainId);
}

export async function isCaptainFavoriteRider(riderId: string, captainId?: string): Promise<boolean> {
  if (!riderId) return false;
  const resolvedCaptainId = await resolveCurrentCaptainId(captainId);
  if (!resolvedCaptainId) return false;

  try {
    const { data, error } = await supabase
      .from('captain_favorite_riders')
      .select('rider_id')
      .eq('captain_id', resolvedCaptainId)
      .eq('rider_id', riderId)
      .maybeSingle();

    if (!error) {
      const isFavRemote = Boolean(data);
      const local = getLocalFavoriteRiders(resolvedCaptainId);
      const hasLocal = local.some((r) => r.rider_id === riderId);
      if (!isFavRemote && hasLocal) {
        saveLocalFavoriteRiders(resolvedCaptainId, local.filter((r) => r.rider_id !== riderId));
      }
      return isFavRemote;
    }
  } catch {
    // Offline fallback below
  }

  const local = getLocalFavoriteRiders(resolvedCaptainId);
  return local.some((r) => r.rider_id === riderId);
}

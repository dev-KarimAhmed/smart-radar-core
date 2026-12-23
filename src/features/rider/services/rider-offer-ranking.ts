import { getCaptainRankWeight } from '@/core/logic/driver-tier';
import { firstDisplayString } from './rider-view-format';
import { toCaptainOfferRank } from './rider-offer-fields';

export function matchesRequestedMode(
  offer: Record<string, any>,
  requestedMode?: 'APP' | 'TAXI' | 'FREE' | null,
): boolean {
  if (!requestedMode) return true;

  const mode = String(offer?.pricing_mode || offer?.pricingMode || '').toUpperCase();
  const affType = String(
    offer?.driverAffiliation?.type ||
      offer?.captain?.affiliation_type ||
      offer?.captain?.employment_type ||
      '',
  ).toLowerCase();

  if (requestedMode === 'APP') {
    return mode === 'APP' || affType === 'smart-app' || affType.includes('app');
  }

  if (requestedMode === 'TAXI') {
    return mode === 'TAXI' || affType === 'office-taxi' || affType.includes('taxi');
  }

  if (requestedMode === 'FREE') {
    return mode === 'FREE' || affType === 'independent' || (!mode && !affType);
  }

  return true;
}

export function prioritizeRiderOffers<T extends Record<string, any>>(
  offers: T[],
  favoriteIds: string[],
  requestedMode?: 'APP' | 'TAXI' | 'FREE' | null,
) {
  const favoriteSet = favoriteIds.length > 0
    ? new Set(favoriteIds.map(normalizeFavoriteToken).filter(Boolean))
    : null;

  return offers
    .map((offer) => {
      const isFav = favoriteSet
        ? getOfferFavoriteIdentifiers(offer).some((id) => {
            const token = normalizeFavoriteToken(id);
            return Boolean(token && favoriteSet.has(token));
          })
        : false;
      const matchesMode = matchesRequestedMode(offer, requestedMode);
      const rating = Number(offer?.captain?.trust_rating ?? offer?.captain?.rating ?? offer?.driverRating ?? offer?.rating ?? 0);
      return {
        offer: { ...offer, __isPreferredCaptain: isFav, __matchesRequestedMode: matchesMode },
        isFav,
        matchesMode,
        fare: getComparableOfferFare(offer),
        rankWeight: getCaptainRankWeight(toCaptainOfferRank(offer?.captain?.rank || offer?.captain?.tier || offer?.driverRank || offer?.tier)),
        rating: Number.isFinite(rating) ? rating : 0,
        createdAtMs: Date.parse(offer?.created_at || offer?.createdAt || '') || 0,
      };
    })
    .sort((a, b) => {
      if (a.isFav !== b.isFav) return a.isFav ? -1 : 1;
      if (a.matchesMode !== b.matchesMode) return a.matchesMode ? -1 : 1;
      if (a.fare !== b.fare) return a.fare - b.fare;
      if (a.rankWeight !== b.rankWeight) return b.rankWeight - a.rankWeight;
      if (a.rating !== b.rating) return b.rating - a.rating;
      return a.createdAtMs - b.createdAtMs;
    })
    .map((entry) => entry.offer) as T[];
}

export function collectPreferredCaptainIds(favorites: Array<Record<string, any>> = []) {
  const ids = new Set<string>();

  const addValue = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) ids.add(value.trim());
    if (typeof value === 'number' && Number.isFinite(value)) ids.add(String(value));
  };

  favorites.forEach((favorite) => {
    addValue(favorite?.captainId);
    addValue(favorite?.driverId);
    addValue(favorite?.captainPhone);
  });

  if (typeof window !== 'undefined') {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith('radar_preferred_captain_')) continue;

      addValue(key.replace('radar_preferred_captain_', ''));

      try {
        const parsed = JSON.parse(window.localStorage.getItem(key) || '{}');
        addValue(parsed?.captainId);
        addValue(parsed?.driverId);
        addValue(parsed?.id);
        addValue(parsed?.phone);
        addValue(parsed?.phoneNumber);
        addValue(parsed?.captainPhone);
      } catch {
        // Ignore legacy/non-JSON favorite entries.
      }
    }
  }

  return Array.from(ids);
}

export function isPreferredOffer(offer: Record<string, any>, favoriteIds: string[]) {
  if (favoriteIds.length === 0) return false;
  const favoriteTokens = favoriteIds.map(normalizeFavoriteToken).filter(Boolean);
  const favoriteSet = new Set(favoriteTokens);
  const offerTokens = getOfferFavoriteIdentifiers(offer).map(normalizeFavoriteToken).filter(Boolean);

  return offerTokens.some((offerToken) => favoriteSet.has(offerToken));
}

export function getOfferFavoriteIdentifiers(offer: Record<string, any>) {
  return [
    offer?.captain?.id,
    offer?.captain_id,
    offer?.captainId,
    offer?.driverId,
    offer?.driver_id,
    offer?.id,
    offer?.driverAffiliation?.phone,
    offer?.captain?.phone,
    offer?.captain?.phone_number,
  ]
    .map((value) => firstDisplayString(value))
    .filter(Boolean);
}

export function normalizeFavoriteToken(value: unknown) {
  const raw = firstDisplayString(value).trim().toLowerCase();
  if (!raw) return '';

  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 7) return digits.replace(/^00/, '');

  return raw
    .replace(/[ً-ٟ]/g, '')
    .replace(/[\s\-_.()+]/g, '')
    .trim();
}

export function getComparableOfferFare(offer: Record<string, any>) {
  const value = Number(
    offer?.finalFare ??
      offer?.final_fare ??
      offer?.submitted_fare ??
      offer?.offer_price ??
      offer?.price ??
      Number.MAX_SAFE_INTEGER,
  );

  return Number.isFinite(value) && value >= 0 ? value : Number.MAX_SAFE_INTEGER;
}

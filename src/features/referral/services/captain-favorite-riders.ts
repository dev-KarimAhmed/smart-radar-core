/**
 * SSOT Re-export Bridge (Order 1/3):
 * Eliminates duplicate captain_favorite_riders implementation by delegating cleanly
 * to the canonical account sector contract without breaking existing referral callers.
 */
export {
  addCaptainFavoriteRider,
  fetchFavoriteRiderIds,
  getCaptainFavoriteRiders,
  isCaptainFavoriteRider,
  setCaptainFavoriteRider,
  type FavoriteRiderRecord,
} from '@/features/account/contract';

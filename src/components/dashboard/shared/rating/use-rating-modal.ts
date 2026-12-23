import { useState, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/hooks/use-toast';
import { setFavoriteCaptain, fetchFavoriteCaptainIds } from '@/features/account/services/favorite-captains';
import {
  AdComplianceVerdict,
  CriterionVerdict,
  RatingModalProps,
  VehicleCriterionKey,
  VehicleRatings,
  CaptainRatings,
  initialVehicleRatings,
  initialCaptainRatings,
} from './rating-types';

export function useRatingModal({
  isOpen,
  tripId,
  captainId,
  reviewerId,
  supabase,
  onSuccess,
  captainName,
  captainPhone,
  captainRank,
  vehicleInfo,
}: RatingModalProps) {
  const { toast } = useToast();
  const tAuto = useTranslations('auto');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isBlocking, setIsBlocking] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [saveFavorite, setSaveFavorite] = useState(false);
  const [isAlreadyFavorite, setIsAlreadyFavorite] = useState(false);
  const [vehicle, setVehicle] = useState<VehicleRatings>(initialVehicleRatings);
  const [captain, setCaptain] = useState<CaptainRatings>(initialCaptainRatings);

  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;
    setConfirmBlock(false);
    setVehicle(initialVehicleRatings);
    setCaptain(initialCaptainRatings);

    async function checkCaptainFavorite() {
      let resolvedCaptainId = captainId;
      if (!resolvedCaptainId && tripId) {
        const { data: tripData } = await supabase
          .from('ride_requests')
          .select('accepted_captain_id')
          .eq('id', tripId)
          .maybeSingle();
        resolvedCaptainId = tripData?.accepted_captain_id || '';
      }

      if (!resolvedCaptainId) {
        if (isMounted) {
          setIsAlreadyFavorite(false);
          setSaveFavorite(false);
        }
        return;
      }

      if (!isMounted) return;
      setIsAlreadyFavorite(false);
      setSaveFavorite(false);

      void fetchFavoriteCaptainIds().then((favIds) => {
        if (!isMounted) return;
        const isFav = favIds.has(String(resolvedCaptainId));
        setIsAlreadyFavorite(isFav);
        if (isFav) {
          setSaveFavorite(true);
        }
      });
    }

    void checkCaptainFavorite();

    return () => {
      isMounted = false;
    };
  }, [isOpen, tripId, captainId, supabase]);

  const handleSetAdCompliance = useCallback((verdict: AdComplianceVerdict) => {
    setCaptain((prev) => ({ ...prev, adCompliance: verdict }));
  }, []);

  const handleSetVehicleRating = useCallback((key: VehicleCriterionKey, verdict: Exclude<CriterionVerdict, null>) => {
    setVehicle((prev) => ({ ...prev, [key]: prev[key] === verdict ? null : verdict }));
  }, []);

  const handleToggleFavorite = useCallback(() => {
    if (isAlreadyFavorite) return;
    setSaveFavorite((prev) => !prev);
  }, [isAlreadyFavorite]);

  const handleSubmit = useCallback(async () => {
    setIsSubmitting(true);
    try {
      let resolvedCaptainId = captainId;
      if (!resolvedCaptainId && tripId) {
        const { data: tripData } = await supabase
          .from('ride_requests')
          .select('accepted_captain_id')
          .eq('id', tripId)
          .maybeSingle();
        resolvedCaptainId = tripData?.accepted_captain_id || '';
      }

      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;

      const response = await fetch('/api/rating/ad-credibility', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({
          tripId,
          captainId: resolvedCaptainId,
          adCompliance: captain.adCompliance,
          vehicle,
          saveFavorite,
        }),
      });

      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        const errCode = typeof payload?.error === 'string' ? payload.error : '';
        const mappedError =
          errCode === 'duplicate_rating_submission'
            ? tAuto('ratingModal_errorDuplicate')
            : errCode === 'rating_window_expired'
              ? tAuto('ratingModal_errorWindowExpired')
              : errCode === 'trip_not_eligible_for_rating' || errCode === 'trip_not_completed'
                ? tAuto('ratingModal_errorTripNotEligible')
                : errCode === 'empty_rating_submission'
                  ? tAuto('ratingModal_errorEmptySubmission')
                  : errCode === 'self_rating_forbidden'
                    ? tAuto('ratingModal_errorSelfRating')
                    : tAuto('ratingModal_submitErrorDescription');
        throw new Error(mappedError);
      }

      const okPayload = await response.json().catch(() => null);
      if (saveFavorite && resolvedCaptainId && okPayload?.favoriteSynced !== true) {
        try {
          await setFavoriteCaptain(String(resolvedCaptainId), true, {
            name: captainName,
            phone: captainPhone,
            rank: captainRank,
            vehicle: vehicleInfo,
          });
        } catch (favoriteError) {
          if (process.env.NODE_ENV !== 'production') console.warn('[Rating] favourite write failed:', favoriteError);
        }
      }

      toast({
        title: saveFavorite ? tAuto('ratingModal_submitAndFavoriteSuccessTitle') : tAuto('ratingModal_submitSuccessTitle'),
        description: saveFavorite ? tAuto('ratingModal_submitAndFavoriteSuccessDescription') : tAuto('ratingModal_submitSuccessDescription'),
      });

      onSuccess();
    } catch (error: any) {
      if (process.env.NODE_ENV !== 'production') console.error('[Rating Modal] Submit rating error:', error);
      toast({
        variant: 'destructive',
        title: tAuto('ratingModal_submitErrorTitle'),
        description: error?.message || tAuto('ratingModal_submitErrorDescription'),
      });
    } finally {
      setIsSubmitting(false);
    }
  }, [captain.adCompliance, captainId, captainName, captainPhone, captainRank, onSuccess, saveFavorite, supabase, tAuto, toast, tripId, vehicle, vehicleInfo]);

  const handleBlockDriver = useCallback(async () => {
    setIsBlocking(true);
    try {
      const { error: rpcError } = await supabase.rpc('block_user', {
        p_blocked_id: captainId,
      });

      if (rpcError) {
        const { error: insertError } = await supabase.from('user_blocks').insert({
          blocker_id: reviewerId,
          blocked_id: captainId,
        });
        if (insertError) throw insertError;
      }

      toast({
        title: tAuto('ratingModal_blockSuccessTitle'),
        description: tAuto('ratingModal_blockSuccessDescription'),
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('radar-user-blocked', { detail: { captainId } }));
      }

      onSuccess();
    } catch (error: any) {
      if (process.env.NODE_ENV !== 'production') console.error('[Rating Modal] Block driver error:', error);
      toast({
        variant: 'destructive',
        title: tAuto('ratingModal_blockErrorTitle'),
        description: error?.message || tAuto('ratingModal_blockErrorDescription'),
      });
    } finally {
      setIsBlocking(false);
      setConfirmBlock(false);
    }
  }, [captainId, onSuccess, reviewerId, supabase, tAuto, toast]);

  return {
    isSubmitting,
    isBlocking,
    confirmBlock,
    setConfirmBlock,
    saveFavorite,
    setSaveFavorite,
    isAlreadyFavorite,
    vehicle,
    captain,
    handleSetAdCompliance,
    handleSetVehicleRating,
    handleToggleFavorite,
    handleSubmit,
    handleBlockDriver,
  };
}

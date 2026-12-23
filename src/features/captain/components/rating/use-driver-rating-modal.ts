import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { isCaptainFavoriteRider, setCaptainFavoriteRider } from '@/features/account/contract';
import { driverRatingModalCopy } from './driver-rating-modal.copy';
import {
  initialRiderRatings,
  type CriterionVerdict,
  type DriverRatingModalProps,
  type RiderRatingKey,
} from './driver-rating-modal.types';

/** State and actions of the captain-rates-rider screen. The server checks the trip and saves the review. */
export function useDriverRatingModal({
  isOpen,
  language,
  tripId,
  riderId,
  captainId,
  supabase,
  onSuccess,
  riderName,
}: DriverRatingModalProps) {
  const { toast } = useToast();
  const copy = driverRatingModalCopy[language];
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isBlocking, setIsBlocking] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [comment, setComment] = useState('');
  const [saveFavorite, setSaveFavorite] = useState(false);
  const [isAlreadyFavorite, setIsAlreadyFavorite] = useState(false);
  const [rider, setRider] = useState(initialRiderRatings);

  const resolveParties = useCallback(async () => {
    let captain = captainId;
    if (!captain) {
      const { data } = await supabase.auth.getUser();
      captain = data?.user?.id || '';
    }
    let passenger = riderId;
    if (!passenger && tripId) {
      const { data } = await supabase.from('ride_requests').select('rider_id').eq('id', tripId).maybeSingle();
      passenger = data?.rider_id || '';
    }
    return { captain, passenger };
  }, [captainId, riderId, supabase, tripId]);

  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;
    setConfirmBlock(false);
    setComment('');
    setRider(initialRiderRatings);
    setSaveFavorite(false);
    setIsAlreadyFavorite(false);

    async function checkFavorite() {
      try {
        const { captain, passenger } = await resolveParties();
        if (!captain || !passenger) return;
        const isFavorite = await isCaptainFavoriteRider(passenger, captain);
        if (isMounted && isFavorite) {
          setIsAlreadyFavorite(true);
          setSaveFavorite(true);
        }
      } catch (error) {
        if (process.env.NODE_ENV !== 'production') console.warn('[Driver Rating Modal] Check favorite error:', error);
      }
    }

    void checkFavorite();
    return () => {
      isMounted = false;
    };
  }, [isOpen, resolveParties]);

  // Re-tapping the chosen verdict clears it back to "no opinion".
  const handleSelect = useCallback((key: RiderRatingKey, verdict: Exclude<CriterionVerdict, null>) => {
    setRider((previous) => ({ ...previous, [key]: previous[key] === verdict ? null : verdict }));
  }, []);

  const handleToggleFavorite = useCallback(() => {
    if (!isAlreadyFavorite) setSaveFavorite((previous) => !previous);
  }, [isAlreadyFavorite]);

  const handleSubmit = useCallback(async () => {
    setIsSubmitting(true);
    try {
      const { captain, passenger } = await resolveParties();
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      const riderStars = Object.fromEntries(
        Object.entries(rider)
          .filter(([, verdict]) => verdict !== null)
          .map(([key, verdict]) => [key, verdict === 'up' ? 1 : 0]),
      );

      const response = await fetch('/api/rating/rider-feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ tripId, riderId: passenger, riderStars, comment: comment.trim(), saveFavorite }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        const messages: Record<string, string> = {
          duplicate_rating_submission: copy.errorDuplicate,
          trip_not_eligible_for_rating: copy.errorTripNotEligible,
          rating_window_expired: copy.errorWindowExpired,
        };
        throw new Error(messages[String(payload?.error)] ?? copy.submitErrorDescription);
      }

      const addsFavorite = saveFavorite && !isAlreadyFavorite;
      if (addsFavorite && captain && passenger) {
        try {
          await setCaptainFavoriteRider(passenger, true, { name: riderName }, captain);
        } catch (error) {
          if (process.env.NODE_ENV !== 'production') console.warn('[Driver Rating Modal] Favorite write failed:', error);
        }
      }
      toast({
        title: addsFavorite ? copy.submitAndFavoriteSuccessTitle : copy.submitSuccessTitle,
        description: addsFavorite ? copy.submitAndFavoriteSuccessDescription : copy.submitSuccessDescription,
      });
      onSuccess();
    } catch (error) {
      if (process.env.NODE_ENV !== 'production') console.error('[Driver Rating Modal] Submit rating error:', error);
      toast({
        variant: 'destructive',
        title: copy.submitErrorTitle,
        description: error instanceof Error ? error.message : copy.submitErrorDescription,
      });
    } finally {
      setIsSubmitting(false);
    }
  }, [comment, copy, isAlreadyFavorite, onSuccess, resolveParties, rider, riderName, saveFavorite, supabase, toast, tripId]);

  const handleBlockRider = useCallback(async () => {
    setIsBlocking(true);
    try {
      const { error: rpcError } = await supabase.rpc('block_user', { p_blocked_id: riderId });
      if (rpcError) {
        const { error: insertError } = await supabase
          .from('user_blocks')
          .insert({ blocker_id: captainId, blocked_id: riderId });
        if (insertError) throw insertError;
      }
      toast({ title: copy.blockSuccessTitle, description: copy.blockSuccessDescription });
      window.dispatchEvent(new CustomEvent('radar-user-blocked', { detail: { riderId } }));
      onSuccess();
    } catch (error) {
      if (process.env.NODE_ENV !== 'production') console.error('[Driver Rating Modal] Block rider error:', error);
      toast({
        variant: 'destructive',
        title: copy.blockErrorTitle,
        description: (error as { message?: string } | null)?.message || copy.blockErrorDescription,
      });
    } finally {
      setIsBlocking(false);
      setConfirmBlock(false);
    }
  }, [captainId, copy, onSuccess, riderId, supabase, toast]);

  return {
    copy,
    isSubmitting,
    isBlocking,
    confirmBlock,
    setConfirmBlock,
    comment,
    setComment,
    saveFavorite,
    isAlreadyFavorite,
    rider,
    handleSelect,
    handleToggleFavorite,
    handleSubmit,
    handleBlockRider,
  };
}

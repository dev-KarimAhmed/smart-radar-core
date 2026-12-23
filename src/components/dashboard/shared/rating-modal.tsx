'use client';

import { Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

import { styles } from './rating/rating-modal-styles';
import { RatingModalProps } from './rating/rating-types';
import { useRatingModal } from './rating/use-rating-modal';
import { RatingCaptainSection } from './rating/rating-captain-section';
import { RatingBlockDriverSection } from './rating/rating-block-driver-section';

export function RatingModal(props: RatingModalProps) {
  const {
    isOpen,
    onClose,
    captainName,
    vehicleInfo,
  } = props;

  const tAuto = useTranslations('auto');
  const isArabic = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';

  const {
    isSubmitting,
    isBlocking,
    confirmBlock,
    setConfirmBlock,
    saveFavorite,
    isAlreadyFavorite,
    vehicle,
    captain,
    handleSetAdCompliance,
    handleSetVehicleRating,
    handleToggleFavorite,
    handleSubmit,
    handleBlockDriver,
  } = useRatingModal(props);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={styles.style215_1}
        dir={isArabic ? 'rtl' : 'ltr'}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className={cn(styles.style218_2, isArabic ? styles.style218_3 : styles.style218_4)}>
          <div>
            <div className="flex items-center gap-2">
              <DialogTitle className={styles.style220_5}>{tAuto('ratingModal_title')}</DialogTitle>
              <CqmHelpButton topic="riderRatingModal" size="xs" />
              <span className="inline-flex items-center gap-1 text-[10px] font-black bg-amber-500/15 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full">
                <Zap className="w-3 h-3 text-amber-400" />
                <span>{tAuto('ratingModal_quickBadge')}</span>
              </span>
            </div>
            <DialogDescription className={styles.style221_6}>{tAuto('ratingModal_description')}</DialogDescription>
          </div>
        </DialogHeader>

        <div className="space-y-4 py-3">
          {/* Unified Captain Ad Rating card (silent 3-way split executed on backend) */}
          <RatingCaptainSection
            captain={captain}
            vehicle={vehicle}
            onSetAdCompliance={handleSetAdCompliance}
            onSetVehicleRating={handleSetVehicleRating}
            saveFavorite={saveFavorite}
            onToggleFavorite={handleToggleFavorite}
            isAlreadyFavorite={isAlreadyFavorite}
            captainName={captainName}
            vehicleInfo={vehicleInfo}
            tAuto={tAuto}
          />
        </div>

        <div className={styles.style285_24}>
          {!confirmBlock ? (
            <>
              <Button
                className={styles.style288_25}
                disabled={isSubmitting || isBlocking}
                onClick={handleSubmit}
              >
                {isSubmitting ? tAuto('ratingModal_submitting') : tAuto('ratingModal_submit')}
              </Button>
              <Button
                variant="ghost"
                type="button"
                className="w-full text-slate-400 hover:text-white hover:bg-white/5 font-bold text-xs h-9 rounded-xl transition-all"
                disabled={isSubmitting || isBlocking}
                onClick={onClose}
              >
                {tAuto('ratingModal_skipButton')}
              </Button>
            </>
          ) : null}

          <RatingBlockDriverSection
            confirmBlock={confirmBlock}
            setConfirmBlock={setConfirmBlock}
            isSubmitting={isSubmitting}
            isBlocking={isBlocking}
            onBlockDriver={handleBlockDriver}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

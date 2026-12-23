'use client';

import React from 'react';
import { Heart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';
import { styles as ratingStyles } from './rating/driver-rating-modal.styles';
import { driverRatingModalCopy } from './rating/driver-rating-modal.copy';
import type { CriterionVerdict, DriverRatingModalProps, RiderRatingKey } from './rating/driver-rating-modal.types';
import { DriverRatingCriteria } from './rating/driver-rating-criteria';
import { DriverRatingBlock } from './rating/driver-rating-block';
import { useDriverRatingModal } from './rating/use-driver-rating-modal';

const styles = { ...ratingStyles } as const;

export type { CriterionVerdict, DriverRatingModalProps, RiderRatingKey };
export { driverRatingModalCopy };

export function DriverRatingModal(props: DriverRatingModalProps) {
  const { isOpen, onClose, language, riderName } = props;
  const isArabic = language === 'ar';
  const form = useDriverRatingModal(props);
  const { copy, isAlreadyFavorite, saveFavorite } = form;
  const isFavorite = saveFavorite || isAlreadyFavorite;
  const isBusy = form.isSubmitting || form.isBlocking;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={styles.content}
        dir={isArabic ? 'rtl' : 'ltr'}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className={cn(styles.headerRtl, isArabic ? styles.headerTextRtl : styles.headerTextLtr)}>
          <div>
            <DialogTitle className={cn(styles.title, styles.titleRow)}>
              <span>{copy.title}</span>
              <CqmHelpButton topic="captainRatingModal" size="xs" />
            </DialogTitle>
            <DialogDescription className={styles.description}>{copy.description}</DialogDescription>
          </div>
        </DialogHeader>

        <div className={styles.body}>
          <DriverRatingCriteria rider={form.rider} onSelect={form.handleSelect} copy={copy} />

          <button
            type="button"
            onClick={form.handleToggleFavorite}
            disabled={isAlreadyFavorite}
            className={cn(
              styles.favoriteButton,
              isFavorite ? styles.favoriteOn : styles.favoriteOff,
              isAlreadyFavorite && styles.favoriteSaved,
            )}
          >
            <div className={styles.favoriteText}>
              <span className={cn(styles.favoriteTitle, isFavorite && styles.favoriteTitleOn)}>
                {isAlreadyFavorite
                  ? copy.favoriteAlreadySaved
                  : saveFavorite
                    ? copy.favoriteWillSave
                    : copy.favoriteSave}
              </span>
              <span className={styles.favoriteDescription}>
                {isAlreadyFavorite
                  ? copy.favoriteAlreadySavedDesc
                  : riderName
                    ? copy.favoriteDescription.replace('{name}', riderName)
                    : copy.favoriteFallbackDescription}
              </span>
            </div>
            <div className={cn(styles.favoriteIconWrap, isFavorite ? styles.favoriteIconOn : styles.favoriteIconOff)}>
              <Heart className={cn(styles.favoriteIcon, isFavorite && styles.favoriteIconFilled)} />
            </div>
          </button>

          <div className={styles.commentWrap}>
            <Label className={styles.commentLabel}>{copy.commentLabel}</Label>
            <textarea
              value={form.comment}
              onChange={(event) => form.setComment(event.target.value)}
              placeholder={copy.commentPlaceholder}
              rows={3}
              className={styles.commentInput}
            />
          </div>
        </div>

        <div className={styles.actions}>
          {!form.confirmBlock ? (
            <>
              <Button className={styles.submitButton} disabled={isBusy} onClick={form.handleSubmit}>
                {form.isSubmitting ? copy.submitting : copy.submit}
              </Button>
              <Button variant="ghost" type="button" className={styles.skipButton} disabled={isBusy} onClick={onClose}>
                {isArabic ? 'تخطي التقييم الآن' : 'Skip for now'}
              </Button>
            </>
          ) : null}

          <DriverRatingBlock
            confirmBlock={form.confirmBlock}
            onSetConfirmBlock={form.setConfirmBlock}
            isSubmitting={form.isSubmitting}
            isBlocking={form.isBlocking}
            onBlockRider={form.handleBlockRider}
            copy={copy}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

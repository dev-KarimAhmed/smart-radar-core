'use client';

import React from 'react';
import { Loader2, ShieldCheck, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { Offer } from '@/core/types';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';

import { styles } from './offer-gallery/offer-gallery-shared';
import { OfferCard } from './offer-gallery/offer-card';
import { isPreferredOffer } from '../services/rider-offer-ranking';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

export function OfferGallery({
  offers,
  favoriteIds,
  onSelect,
  onCancel,
  onInfo,
  isSelecting,
  isCancelling,
}: {
  offers: Offer[];
  favoriteIds: string[];
  onSelect: (offer: Offer) => void;
  onCancel: () => void;
  onInfo: (vehicle: any) => void;
  isSelecting: boolean;
  isCancelling: boolean;
}) {
  const t = useTranslations('offerGallery');
  const { isArabic } = useDashboardLanguage();

  const referencePrice = React.useMemo(() => {
    const realPrices = offers.map((offer) => offer.price).filter((price) => Number.isFinite(price) && price > 0);
    if (!realPrices.length) return 0;
    return realPrices.reduce((sum, price) => sum + price, 0) / realPrices.length;
  }, [offers]);

  const sortedOffers = React.useMemo(() => {
    return [...offers]
      .sort((a, b) => {
        const aIsFav = favoriteIds.includes(a.driverId) || isPreferredOffer(a as any, favoriteIds);
        const bIsFav = favoriteIds.includes(b.driverId) || isPreferredOffer(b as any, favoriteIds);
        if (aIsFav && !bIsFav) return -1;
        if (!aIsFav && bIsFav) return 1;

        const aPrice = Number.isFinite(a.price) && a.price >= 0 ? a.price : Number.MAX_SAFE_INTEGER;
        const bPrice = Number.isFinite(b.price) && b.price >= 0 ? b.price : Number.MAX_SAFE_INTEGER;
        if (aPrice !== bPrice) {
          return aPrice - bPrice;
        }

        const rankPriority: Record<string, number> = { DIAMOND: 5, PLATINUM: 4, GOLD: 3, BRONZE: 2, SILVER: 1 };
        const aPriority = rankPriority[String(a.driverRank || a.tier || 'SILVER').toUpperCase()] || 1;
        const bPriority = rankPriority[String(b.driverRank || b.tier || 'SILVER').toUpperCase()] || 1;
        if (aPriority !== bPriority) return bPriority - aPriority;

        const aTime = Date.parse(a.created_at || (a as any).createdAt || '') || 0;
        const bTime = Date.parse(b.created_at || (b as any).createdAt || '') || 0;
        return aTime - bTime;
      })
      .slice(0, 9);
  }, [offers, favoriteIds]);

  return (
    <div className={styles.style285_47} dir={isArabic ? 'rtl' : 'ltr'}>
      <Card className={styles.style286_48}>
        <div className={styles.style287_49}>
          <div className="flex items-center justify-between gap-2">
            <h2 className={styles.style288_50}>
              <ShieldCheck className={styles.style289_51} />
              {t('captainsOffers')}
            </h2>
            <CqmHelpButton topic="riderOfferCard" size="xs" />
          </div>
          <p className={styles.style292_52}>
            {t('offersCountText', { count: offers.length })}
          </p>
        </div>

        <ScrollArea className={styles.style297_53}>
          <div className={styles.style298_54}>
            {sortedOffers.map((offer) => (
              <OfferCard
                key={offer.driverId}
                offer={offer}
                isFavorite={favoriteIds.includes(offer.driverId)}
                onSelect={onSelect}
                onInfo={onInfo}
                isSelecting={isSelecting}
                referencePrice={referencePrice}
              />
            ))}
          </div>
        </ScrollArea>

        <div className={styles.style312_55}>
          <Button variant="destructive" className={styles.style313_56} onClick={onCancel} disabled={isCancelling}>
            {isCancelling ? <Loader2 className={styles.style314_57} /> : (
              <>
                <X className={styles.style316_58} />
                {t('cancelRequest')}
              </>
            )}
          </Button>
        </div>
      </Card>
    </div>
  );
}

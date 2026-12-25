'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '@/lib/utils';
import { AdDisplayCard } from './ad-display-card';
import { AdCarouselNavButtons } from './ad-carousel-nav-buttons';
import { enqueueAdEvent } from '../services/ad-stage-metrics';

interface AdLayersCarouselProps {
  adsToUse: any[];
  cardClassName?: string;
  heartedAdIds: string[];
  toggleHeart: (event: React.MouseEvent, ad: any) => void;
  openTakeover: (event: React.MouseEvent, ad: any) => void;
  getBadgeText: (ad: any) => string;
  copy: { previous: string; next: string };
  adStageDirection: 'rtl' | 'ltr';
  isFullScreen?: boolean;
  isTakeoverOpen: boolean;
  isPaused: boolean;
}

export function AdLayersCarousel({
  adsToUse,
  cardClassName,
  heartedAdIds,
  toggleHeart,
  openTakeover,
  getBadgeText,
  copy,
  adStageDirection,
  isFullScreen = false,
  isTakeoverOpen,
  isPaused,
}: AdLayersCarouselProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const total = adsToUse.length;
  const safeIndex = total > 0 ? activeIndex % total : 0;
  const activeAd = total > 0 ? adsToUse[safeIndex] : null;
  const isActiveVideo = Boolean(
    activeAd?.content?.media?.type === 'video' && activeAd?.content?.media?.url
      ? activeAd.content.media.url
      : activeAd?.videoUrl,
  );

  useEffect(() => {
    if (total <= 1 || isPaused || isTakeoverOpen || isActiveVideo) return;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % total);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [total, isPaused, isTakeoverOpen, isActiveVideo]);

  const handleScroll = useCallback(
    (direction: 'left' | 'right') => {
      if (total <= 1) return;
      const isRtl = adStageDirection === 'rtl';
      const step =
        direction === 'left'
          ? isRtl ? 1 : -1
          : isRtl ? -1 : 1;

      setActiveIndex((prev) => {
        const nextIdx = (prev + step + total) % total;
        const ad = adsToUse[nextIdx];
        if (ad) enqueueAdEvent(ad, 'swipe');
        return nextIdx;
      });
    },
    [total, adStageDirection, adsToUse],
  );

  if (total === 0 || !activeAd) return null;

  const backAd1 = total > 1 ? adsToUse[(safeIndex + 1) % total] : null;
  const backAd2 = total > 2 ? adsToUse[(safeIndex + 2) % total] : null;

  return (
    <div
      className={cn(
        'relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden px-4 py-1',
        isFullScreen && 'h-full py-2',
      )}
      dir={adStageDirection}
    >
      {total > 1 && (
        <AdCarouselNavButtons
          canScrollLeft
          canScrollRight
          onScroll={handleScroll}
          copy={copy}
        />
      )}

      <div className="relative flex h-full w-full items-center justify-center">
        {backAd2 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute flex items-center justify-center opacity-30 scale-[0.88] translate-y-4 transition-all duration-500"
          >
            <AdDisplayCard
              ad={backAd2}
              badgeText={getBadgeText(backAd2)}
              showHeart={false}
              autoPlayVideo={false}
              isTakeoverOpen
              className={cardClassName}
            />
          </div>
        )}

        {backAd1 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute flex items-center justify-center opacity-55 scale-[0.94] translate-y-2 transition-all duration-500"
          >
            <AdDisplayCard
              ad={backAd1}
              badgeText={getBadgeText(backAd1)}
              showHeart={false}
              autoPlayVideo={false}
              isTakeoverOpen
              className={cardClassName}
            />
          </div>
        )}

        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={`${activeAd.id}-${safeIndex}`}
            initial={{ opacity: 0, y: 28, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -20, scale: 0.94 }}
            transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 flex h-full items-center justify-center py-0.5 sm:py-1"
          >
            <AdDisplayCard
              ad={activeAd}
              isHearted={heartedAdIds.includes(activeAd.id)}
              onHeart={toggleHeart}
              onOpen={activeAd.isPlaceholder ? undefined : openTakeover}
              badgeText={getBadgeText(activeAd)}
              showHeart={!activeAd.isPlaceholder}
              isTakeoverOpen={isTakeoverOpen}
              onVideoEnded={() => {
                if (!isPaused && !isTakeoverOpen && total > 1) {
                  setActiveIndex((prev) => (prev + 1) % total);
                }
              }}
              className={cardClassName}
            />
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

'use client';

import React from 'react';
import { Heart, Zap } from 'lucide-react';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { cn } from '@/lib/utils';
import { highlightBrand } from '@/shared/components/brand-highlight';
import { SectorVideoPlayer } from './sector-video-player';

const styles = {
  style87_1: "group relative isolate flex h-[360px] w-full cursor-pointer select-none flex-col justify-end overflow-hidden rounded-[24px] sm:rounded-[28px] [transform:translateZ(0)] border border-cyan-400/10 bg-[#0B0F19] p-5 text-right shadow-[0_24px_70px_rgba(0,0,0,0.5)] transition-all duration-300 hover:border-[#14B8A6]/45 hover:shadow-[0_26px_80px_rgba(20,184,166,0.18)]",
  style88_2: "border-[#14B8A6]/20 shadow-[0_22px_65px_rgba(20,184,166,0.10)]",
  style99_3: "absolute inset-0 z-0 h-full w-full object-cover transition duration-700 group-hover:scale-[1.03]",
  style101_4: "opacity-100 brightness-110 saturate-110",
  style102_5: "opacity-85 grayscale-[12%] brightness-[0.82] saturate-[0.95] group-hover:opacity-95",
  style106_6: "absolute inset-0 z-[1]",
  style106_7: "bg-[#07101F]/4",
  style106_8: "bg-[#07101F]/18",
  style109_9: "absolute inset-0 z-[2] bg-gradient-to-t",
  style111_10: "from-[#06101D]/78 via-[#06101D]/24 to-transparent",
  style112_11: "from-[#06101D]/95 via-[#06101D]/45 to-[#06101D]/8",
  style124_12: "absolute left-5 top-5 z-10 flex h-12 w-12 items-center justify-center rounded-full border border-white/10 bg-[#121A2D]/88 text-white shadow-[0_10px_24px_rgba(0,0,0,0.35)] backdrop-blur-md transition hover:scale-105 hover:border-[#14B8A6]/40",
  style128_13: "h-5 w-5 transition",
  style130_14: "fill-[#14B8A6] text-[#14B8A6] drop-shadow-[0_0_10px_rgba(20,184,166,0.9)]",
  style131_15: "text-white",
  style137_16: "absolute right-5 top-6 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#111827]/90 px-3 py-1.5 text-[10px] font-black text-[#14F5D5] shadow-[0_10px_24px_rgba(0,0,0,0.35)] backdrop-blur-md",
  style138_17: "h-3 w-3 fill-orange-400 text-orange-400",
  style142_18: "relative z-10 mx-auto flex w-full max-w-[90%] flex-col items-center gap-3.5 pb-2 sm:pb-4 text-center",
  style143_19: "space-y-1.5",
  style144_20: "line-clamp-2 text-[15px] sm:text-lg font-black leading-snug text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.75)]",
  style147_21: "line-clamp-3 text-[11px] sm:text-xs font-semibold leading-relaxed text-white/86 drop-shadow-[0_2px_8px_rgba(0,0,0,0.7)]",
  style152_22: "inline-flex min-h-10 sm:min-h-11 items-center justify-center rounded-2xl bg-[#14F5D5] px-6 sm:px-8 py-2.5 text-[11px] sm:text-xs font-black text-[#041315] shadow-[0_0_22px_rgba(20,245,213,0.42)] transition group-hover:bg-[#2FFFE5] cursor-pointer",
  staticCursor: "cursor-default",
} as const;


import {
  AD_CARD_COPY,
  FALLBACK_IMAGE,
  getAdCta,
  getAdDescription,
  getAdImage,
  getAdTitle,
} from '../services/ad-card-helpers';

export {
  AD_CARD_COPY,
  FALLBACK_IMAGE,
  getAdCta,
  getAdDescription,
  getAdImage,
  getAdTitle,
};

type AdDisplayCardProps = {
  ad: any;
  isHearted?: boolean;
  onHeart?: (event: React.MouseEvent, ad: any) => void;
  onOpen?: (event: React.MouseEvent, ad: any) => void;
  className?: string;
  badgeText?: string;
  ctaText?: string;
  showHeart?: boolean;
  isTakeoverOpen?: boolean;
  autoPlayVideo?: boolean;
  onVideoEnded?: () => void;
};

export function AdDisplayCard({
  ad,
  isHearted = false,
  onHeart,
  onOpen,
  className,
  badgeText,
  ctaText,
  showHeart = true,
  isTakeoverOpen = false,
  autoPlayVideo = true,
  onVideoEnded,
}: AdDisplayCardProps) {
  const { direction, language } = useDashboardLanguage();
  const [videoAspectRatio, setVideoAspectRatio] = React.useState<string>('9 / 16');
  const copy = AD_CARD_COPY[language];
  const title = getAdTitle(ad, copy.fallbackTitle, language);
  const description = getAdDescription(ad, copy.fallbackDescription, language);
  const image = getAdImage(ad);
  const actionText = ctaText || getAdCta(ad, copy.fallbackCta, language);
  const resolvedBadgeText = badgeText || (language === 'en' && ad?.badgeTextEn ? ad.badgeTextEn : copy.defaultBadge);
  const isPlaceholder = Boolean(ad?.isPlaceholder);
  const isPlatformAd = Boolean(ad?.isPlatformAd);
  const isSectorAd = Boolean(ad?.isCaptainSectorAd || ad?.isRiderSectorAd || isPlatformAd);
  const videoUrl =
    ad?.content?.media?.type === 'video' && ad?.content?.media?.url
      ? String(ad.content.media.url)
      : ad?.videoUrl
        ? String(ad.videoUrl)
        : '';

  return (
    <article
      dir={direction}
      tabIndex={0}
      role={onOpen ? 'button' : undefined}
      onClick={onOpen && !videoUrl ? (event) => onOpen(event, ad) : undefined}
      onKeyDown={
        onOpen
          ? (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpen(event as unknown as React.MouseEvent, ad);
            }
          }
          : undefined
      }
      style={isSectorAd ? { aspectRatio: videoUrl ? videoAspectRatio : '904 / 1280' } : undefined}
      className={cn(
        styles.style87_1,
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#14F5D5]/70',
        isSectorAd && '!p-0 overflow-hidden rounded-[24px] sm:rounded-[28px] border-cyan-400/20 hover:border-[#14B8A6]/60 shadow-[0_20px_50px_rgba(0,0,0,0.6)] hover:shadow-[0_0_35px_rgba(20,184,166,0.3)] !w-auto aspect-[904/1280]',
        isPlaceholder && styles.style88_2,
        !onOpen && styles.staticCursor,
        className,
        'box-border flex-shrink-0 flex-grow-0 overflow-hidden'
      )}
    >
      {/* For sector ads: full bleed poster or video filling 100% of the frame */}
      {isSectorAd ? (
        videoUrl ? (
          <SectorVideoPlayer videoUrl={videoUrl} isTakeoverOpen={isTakeoverOpen} autoPlayOnView={autoPlayVideo} onEnded={onVideoEnded} onAspectRatio={setVideoAspectRatio} />
        ) : (
          <img
            src={image}
            alt={title}
            onError={(event) => {
              if (ad?.fallbackImageUrl && event.currentTarget.src !== ad.fallbackImageUrl) {
                event.currentTarget.src = ad.fallbackImageUrl;
              } else {
                event.currentTarget.src = FALLBACK_IMAGE;
              }
            }}
            className={cn(
              'relative z-[1] h-full w-full max-h-full max-w-full rounded-[inherit] overflow-hidden p-0 transition-transform duration-500 group-hover:scale-[1.02]',
              isPlatformAd ? 'object-cover' : 'object-contain',
            )}
            referrerPolicy="no-referrer"
            draggable={false}
          />
        )
      ) : (
        <>
          <img
            src={image}
            alt={title}
            onError={(event) => {
              if (ad?.fallbackImageUrl && event.currentTarget.src !== ad.fallbackImageUrl) {
                event.currentTarget.src = ad.fallbackImageUrl;
              } else {
                event.currentTarget.src = FALLBACK_IMAGE;
              }
            }}
            className={cn(
              styles.style99_3,
              'rounded-[inherit] overflow-hidden max-h-full max-w-full select-none pointer-events-none',
              isPlaceholder
                ? styles.style101_4
                : styles.style102_5
            )}
            referrerPolicy="no-referrer"
            draggable={false}
          />
          <div className={cn(styles.style106_6, isPlaceholder ? styles.style106_7 : styles.style106_8)} />
          <div
            className={cn(
              styles.style109_9,
              isPlaceholder
                ? styles.style111_10
                : styles.style112_11
            )}
          />
        </>
      )}

      {!isPlaceholder && showHeart && onHeart && (
        <button
          type="button"
          aria-label={isHearted ? copy.removeAd : copy.saveAd}
          onClick={(event) => {
            event.stopPropagation();
            onHeart(event, ad);
          }}
          className={cn(styles.style124_12, isSectorAd && 'left-3 top-3 h-9 w-9')}
        >
          <Heart
            className={cn(
              styles.style128_13,
              isSectorAd && 'h-4 w-4',
              isHearted
                ? styles.style130_14
                : styles.style131_15
            )}
          />
        </button>
      )}

      {isSectorAd && onOpen && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-10 flex justify-center">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpen(event, ad);
            }}
            className="pointer-events-auto rounded-full border border-[#14F5D5]/50 bg-[#0B0F19]/85 px-4 py-1 text-[11px] font-black text-[#14F5D5] shadow-[0_4px_16px_rgba(0,0,0,0.5)] backdrop-blur-md transition hover:bg-[#14B8A6] hover:text-[#041315] cursor-pointer"
          >
            {language === 'en' ? 'Details' : 'التفاصيل'}
          </button>
        </div>
      )}

      {!isSectorAd && (
        <div className={styles.style137_16}>
          <Zap className={styles.style138_17} />
          <span>{resolvedBadgeText}</span>
        </div>
      )}

      {!isSectorAd && (
        <div className={styles.style142_18}>
          <div className={styles.style143_19}>
            <h3 className={styles.style144_20}>
              {highlightBrand(title)}
            </h3>
            <p className={styles.style147_21}>
              {highlightBrand(description)}
            </p>
          </div>

          <span className={cn(styles.style152_22, !onOpen && styles.staticCursor)}>
            {actionText}
          </span>
        </div>
      )}
    </article>
  );
}

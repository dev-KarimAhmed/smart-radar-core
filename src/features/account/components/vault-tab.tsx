'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { ShieldCheck, HelpCircle } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { vaultStyles as styles, USER_VAULT_LIFETIME_MS } from './vault/vault-styles';
import { AdDisplayCard } from '@/features/ads/components/ad-display-card';
import { AdTakeoverModal } from '@/features/ads/components/ad-takeover-modal';
import { AD_STAGE_COPY } from '@/features/ads/services/ad-stage-copy';

export * from './vault/vault-styles';
export * from './vault/vault-ad-card';

export function VaultTab() {
  const { isArabic, direction, language } = useDashboardLanguage();
  const tAuto = useTranslations('auto');
  const copy = AD_STAGE_COPY[language];
  const [heartedAdIds, setHeartedAdIds] = useState<string[]>([]);
  const [vaultDetails, setVaultDetails] = useState<Record<string, any>>({});
  const [takeoverAd, setTakeoverAd] = useState<any | null>(null);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('sovereign_hearted_ads');
      const details = localStorage.getItem('sovereign_ad_vault_details');
      const now = Date.now();

      if (stored && details) {
        const heartedIds: string[] = JSON.parse(stored);
        const detailsDict: Record<string, any> = JSON.parse(details);
        let changed = false;

        const activeIds = heartedIds.filter((id) => {
          const ad = detailsDict[id];
          if (ad) {
            const savedTime = ad.savedAtTimestamp || now;
            const favDays = Number(ad.favoriteDays || ad.targeting?.favoriteDays || 0);
            const lifetimeMs = favDays > 0 ? favDays * 24 * 60 * 60 * 1000 : USER_VAULT_LIFETIME_MS;
            if (now - savedTime > lifetimeMs) {
              delete detailsDict[id];
              changed = true;
              return false;
            }
          }
          return true;
        });

        if (changed) {
          localStorage.setItem('sovereign_hearted_ads', JSON.stringify(activeIds));
          localStorage.setItem('sovereign_ad_vault_details', JSON.stringify(detailsDict));
        }
        setHeartedAdIds(activeIds);
        setVaultDetails(detailsDict);
      } else if (stored) {
        setHeartedAdIds(JSON.parse(stored));
      }
    } catch (e) {
      console.error('Failed to read sovereign ad vault localStorage contents:', e);
    }
  }, []);

  const savedAds = useMemo(() => {
    return [...heartedAdIds]
      .reverse()
      .map((id) => vaultDetails[id])
      .filter(Boolean);
  }, [heartedAdIds, vaultDetails]);

  const handleDelete = (adId: string) => {
    const nextIds = heartedAdIds.filter((id) => id !== adId);
    setHeartedAdIds(nextIds);
    localStorage.setItem('sovereign_hearted_ads', JSON.stringify(nextIds));

    const nextDetails = { ...vaultDetails };
    delete nextDetails[adId];
    setVaultDetails(nextDetails);
    localStorage.setItem('sovereign_ad_vault_details', JSON.stringify(nextDetails));

    if (takeoverAd?.id === adId) setTakeoverAd(null);
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(30);
  };

  return (
    <div className={cn(styles.style112_1, isArabic ? styles.style112_2 : styles.style112_3)} dir={direction}>
      <div className={styles.style114_4}>
        <div className={styles.style115_5}>
          <div className={styles.style116_6}>
            <ShieldCheck className={styles.style117_7} />
          </div>
          <div className={isArabic ? styles.style119_8 : styles.style119_9}>
            <h3 className={styles.style120_10}>{tAuto('vaultTab_title')}</h3>
            <p className={styles.style121_11}>{tAuto('vaultTab_subtitle')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className={styles.style124_12}>
            {tAuto('vaultTab_count', { count: savedAds.length })}
          </div>
        </div>
      </div>

      {savedAds.length === 0 ? (
        <div className={styles.style131_13}>
          <div className={styles.style132_14}>
            <HelpCircle className={styles.style133_15} />
          </div>
          <div className={styles.style135_16}>
            <p className={styles.style136_17}>{tAuto('vaultTab_emptyTitle')}</p>
            <p className={styles.style137_18}>{tAuto('vaultTab_emptyDescription')}</p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 justify-items-center">
          {savedAds.map((ad: any) => (
            <AdDisplayCard
              key={ad.id}
              ad={{ ...ad, isPlatformAd: true }}
              isHearted={heartedAdIds.includes(String(ad.id))}
              onHeart={(e) => {
                e.stopPropagation();
                handleDelete(String(ad.id));
              }}
              onOpen={(_e, target) => setTakeoverAd(target)}
              showHeart
              isTakeoverOpen={Boolean(takeoverAd)}
              autoPlayVideo={false}
              className="h-[340px] sm:h-[380px] aspect-[904/1280] !w-auto"
            />
          ))}
        </div>
      )}

      <AnimatePresence>
        {takeoverAd && (
          <AdTakeoverModal
            takeoverAd={takeoverAd}
            onClose={() => setTakeoverAd(null)}
            isHearted={heartedAdIds.includes(String(takeoverAd.id))}
            onToggleHeart={(e) => {
              e.stopPropagation();
              handleDelete(String(takeoverAd.id));
            }}
            copy={copy}
            direction={direction}
            language={language}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

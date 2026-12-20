import React from 'react';
import Image from 'next/image';
import { ExternalLink, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { vaultStyles as styles, USER_VAULT_LIFETIME_MS } from './vault-styles';
import { AdSocialLinksRow } from '@/features/ads/components/ad-social-links-row';

export interface VaultAdCardProps {
  ad: any;
  isArabic: boolean;
  tAuto: (key: string, values?: Record<string, any>) => string;
  onDelete: (adId: string) => void;
  onExtend: (adId: string) => void;
  onZeroClickAction: (actionType: 'call' | 'whatsapp', contactNumber: string, title?: string) => void;
}

export function VaultAdCard({
  ad,
  isArabic,
  tAuto,
  onDelete,
  onExtend,
  onZeroClickAction,
}: VaultAdCardProps) {
  const savedTime = ad.savedAtTimestamp || Date.now();
  const favDays = Number(ad.favoriteDays || ad.targeting?.favoriteDays || 0);
  const lifetimeMs = favDays > 0 ? favDays * 24 * 60 * 60 * 1000 : USER_VAULT_LIFETIME_MS;
  const daysLeft = Math.ceil((savedTime + lifetimeMs - Date.now()) / (24 * 60 * 60 * 1000));
  const videoUrl = ad.videoUrl || (ad.is_video ? ad.media_url : '') || '';

  return (
    <div className={styles.style153_20}>
      {/* Visual Cover row */}
      <div className={styles.style156_21}>
        <div className={styles.style157_22}>
          {videoUrl ? (
            <video src={`${videoUrl}#t=0.1`} muted playsInline className={styles.style161_23} />
          ) : (
            <Image
              src={ad.content?.posterUrl || ad.bannerUrl || ad.media_url || 'https://via.placeholder.com/150'}
              alt={ad.content?.title || ad.title || 'Ad'}
              className={styles.style161_23}
              width={64}
              height={64}
              unoptimized
            />
          )}
        </div>
        <div className={cn(styles.style165_24, isArabic ? styles.style165_25 : styles.style165_26)}>
          <h4 className={styles.style166_27}>{ad.content?.title || ad.title}</h4>
          <p className={styles.style169_28}>{ad.content?.description || ad.description}</p>
          <div className={styles.style172_29}>
            <span className={styles.style173_30}>
              {tAuto('vaultTab_area')}: {ad.targetDistrict || tAuto('vaultTab_unknownArea')}
            </span>
          </div>
        </div>

        <button
          onClick={() => onDelete(ad.id)}
          className={styles.style181_31}
          title={tAuto('vaultTab_deleteTitle')}
        >
          <Trash2 className={styles.style184_32} />
        </button>
      </div>

      {/* Expiration warning (no extend button) */}
      <div className={styles.style189_33}>
        <span className={styles.style190_34}>
          {tAuto('vaultTab_savedFor')}:{' '}
          <strong className={daysLeft > 7 ? styles.style191_35 : styles.style191_36}>
            {daysLeft > 0 ? tAuto('vaultTab_daysLeft', { days: daysLeft }) : tAuto('vaultTab_expiresToday')}
          </strong>
        </span>
        {ad?.adLink && (
          <a
            href={String(ad.adLink)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#14F5D5] hover:underline"
          >
            <ExternalLink className="h-3 w-3" />
            <span>{isArabic ? 'رابط الإعلان' : 'Ad Link'}</span>
          </a>
        )}
      </div>

      {/* Same Social Icons pattern as Ad Details */}
      <AdSocialLinksRow ad={ad} whatsappMessage={tAuto('vaultTab_whatsappMessage', { title: ad.content?.title || ad.title || '' })} />
    </div>
  );
}

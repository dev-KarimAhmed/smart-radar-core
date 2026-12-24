'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useSeenOnce } from '../hooks/use-seen-once';
import { getLinksGroupAds, recordLinksGroupAdView, type LinksRiderGroupAd } from '../services/links-group-api';
import { getLinksSectorAds, recordLinksExposure, type LinksSectorAd } from '../services/links-sector-api';

const styles = {
  stack: 'space-y-2',
  card: 'rounded-2xl border border-[#14B8A6]/20 bg-[#0B0F19]/90 p-3 text-white space-y-1',
  from: 'text-[10px] text-teal-300',
  title: 'text-sm font-black',
  body: 'text-xs text-slate-300 leading-relaxed',
  link: 'inline-block text-xs font-bold text-[#14F5D5] underline',
  head: 'flex items-center justify-between gap-2',
  close: 'shrink-0 rounded-lg p-1 text-slate-400 hover:text-white cursor-pointer',
  closeIcon: 'h-3.5 w-3.5',
  image: 'max-h-40 w-full rounded-xl object-cover',
} as const;

function SectorAdCard({ ad, isArabic, onClose }: { ad: LinksSectorAd; isArabic: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void recordLinksExposure(ad.delivery_id, 'DELIVERED');
  }, [ad.delivery_id]);
  useSeenOnce(ref, ad.delivery_id, () => void recordLinksExposure(ad.delivery_id, 'VIEWED'));

  return (
    <div ref={ref} className={styles.card}>
      <div className={styles.head}>
        <p className={styles.from}>{isArabic ? 'إعلان من كابتنك المفضل ' : 'Ad from your favorite captain '}{ad.captain}</p>
        <button type="button" onClick={onClose} aria-label={isArabic ? 'إغلاق' : 'Close'} className={styles.close}>
          <X className={styles.closeIcon} />
        </button>
      </div>
      <p className={styles.title}>{ad.title}</p>
      {ad.body && <p className={styles.body}>{ad.body}</p>}
      {ad.link_url && (
        <a className={styles.link} href={ad.link_url} target="_blank" rel="noopener noreferrer nofollow" onClick={() => void recordLinksExposure(ad.delivery_id, 'CLICKED')}>
          {isArabic ? 'افتح الرابط' : 'Open link'}
        </a>
      )}
    </div>
  );
}

function GroupAdCard({ ad, isArabic, onClose }: { ad: LinksRiderGroupAd; isArabic: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useSeenOnce(ref, ad.ad_id, () => void recordLinksGroupAdView(ad.ad_id));

  return (
    <div ref={ref} className={styles.card}>
      <div className={styles.head}>
        <p className={styles.from}>{isArabic ? 'إعلان عن طريق كابتنك ' : 'Ad through your captain '}{ad.captain}</p>
        <button type="button" onClick={onClose} aria-label={isArabic ? 'إغلاق' : 'Close'} className={styles.close}>
          <X className={styles.closeIcon} />
        </button>
      </div>
      {ad.image_url && <img src={ad.image_url} alt="" className={styles.image} />}
      {ad.title && <p className={styles.title}>{ad.title}</p>}
    </div>
  );
}

/** إعلانات القطاع للراكب. Renders nothing while the flag is off or nothing is due. */
export function LinksSectorAds({ isArabic, className }: { isArabic: boolean; className?: string }) {
  const [ads, setAds] = useState<LinksSectorAd[]>([]);
  const [groupAds, setGroupAds] = useState<LinksRiderGroupAd[]>([]);

  useEffect(() => {
    let cancelled = false;
    void getLinksSectorAds()
      .then((items) => {
        if (!cancelled) setAds(items);
      })
      .catch(() => undefined);
    void getLinksGroupAds()
      .then((items) => {
        if (!cancelled) setGroupAds(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (ads.length === 0 && groupAds.length === 0) return null;

  return (
    <div className={className}>
      <div className={styles.stack} dir={isArabic ? 'rtl' : 'ltr'}>
        {ads.map((ad) => (
          <SectorAdCard key={ad.delivery_id} ad={ad} isArabic={isArabic} onClose={() => setAds((items) => items.filter((x) => x.delivery_id !== ad.delivery_id))} />
        ))}
        {groupAds.map((ad) => (
          <GroupAdCard key={ad.ad_id} ad={ad} isArabic={isArabic} onClose={() => setGroupAds((items) => items.filter((x) => x.ad_id !== ad.ad_id))} />
        ))}
      </div>
    </div>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { getLinksSectorAds, recordLinksExposure, type LinksSectorAd } from '../services/links-sector-api';

const styles = {
  stack: 'space-y-2',
  card: 'rounded-2xl border border-[#14B8A6]/20 bg-[#0B0F19]/90 p-3 text-white space-y-1',
  from: 'text-[10px] text-teal-300',
  title: 'text-sm font-black',
  body: 'text-xs text-slate-300 leading-relaxed',
  link: 'inline-block text-xs font-bold text-[#14F5D5] underline',
} as const;

/** Counted as seen only after half of the card stays on screen for a second. */
function SectorAdCard({ ad, isArabic }: { ad: LinksSectorAd; isArabic: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void recordLinksExposure(ad.delivery_id, 'DELIVERED');
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        window.clearTimeout(timer);
        if (!entry.isIntersecting || document.visibilityState !== 'visible') return;
        timer = window.setTimeout(() => {
          void recordLinksExposure(ad.delivery_id, 'VIEWED');
          observer.disconnect();
        }, 1000);
      },
      { threshold: 0.5 },
    );
    observer.observe(node);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [ad.delivery_id]);

  return (
    <div ref={ref} className={styles.card}>
      <p className={styles.from}>{isArabic ? 'من كابتنك المفضل ' : 'From your favorite captain '}{ad.captain}</p>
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

/** إعلانات القطاع للراكب. Renders nothing while the flag is off or nothing is due. */
export function LinksSectorAds({ isArabic, className }: { isArabic: boolean; className?: string }) {
  const [ads, setAds] = useState<LinksSectorAd[]>([]);

  useEffect(() => {
    let cancelled = false;
    void getLinksSectorAds()
      .then((items) => {
        if (!cancelled) setAds(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (ads.length === 0) return null;

  return (
    <div className={className}>
      <div className={styles.stack} dir={isArabic ? 'rtl' : 'ltr'}>
        {ads.map((ad) => (
          <SectorAdCard key={ad.delivery_id} ad={ad} isArabic={isArabic} />
        ))}
      </div>
    </div>
  );
}

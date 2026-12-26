'use client';

import type { ReactNode } from 'react';
import type { LinksGroupAd } from '../services/links-group-api';
import { linksPanelStyles } from './links-panel-styles';

const styles = {
  ...linksPanelStyles,
  wrap: 'flex flex-wrap items-center gap-2 border-t border-white/5 pt-2',
  thumb: 'h-10 w-10 shrink-0 rounded-lg border border-white/10 object-cover',
  text: 'min-w-0 flex-1 space-y-0.5',
  name: 'truncate text-xs font-bold',
} as const;

interface LinksGroupAdRowProps {
  ad: LinksGroupAd | undefined;
  detail: string;
  isArabic: boolean;
  children: ReactNode;
}

export function LinksGroupAdRow({ ad, detail, isArabic, children }: LinksGroupAdRowProps) {
  const title = ad?.title || (isArabic ? 'إعلان كابتن معلن' : 'Advertising captain ad');
  return (
    <div className={styles.wrap}>
      {ad?.image_url && <img src={ad.image_url} alt="" className={styles.thumb} />}
      <div className={styles.text}>
        <p className={styles.name}>{title}{ad && !ad.mine ? ` · ${ad.owner}` : ''}</p>
        <p className={styles.hint}>{detail}</p>
      </div>
      {children}
    </div>
  );
}

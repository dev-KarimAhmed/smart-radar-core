'use client';

import { useLinksResource } from '../hooks/use-links-resource';
import { getMyLinksActivity, type LinksActivityItem } from '../services/links-sector-api';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

/** سجل النشاط الإعلاني للكابتن: إعلاناته والإعلانات اللي شارك فيها. يختفي لو القطاع مقفول. */
export function LinksActivityLog({ isArabic }: { isArabic: boolean }) {
  const { data } = useLinksResource(getMyLinksActivity);
  const t = (ar: string, en: string) => (isArabic ? ar : en);

  if (!data?.success) return null;

  const statusLabel: Record<LinksActivityItem['status'], string> = {
    PENDING: t('قيد المراجعة', 'In review'),
    APPROVED: t('معتمد', 'Approved'),
    REJECTED: t('مرفوض', 'Rejected'),
    PAUSED: t('موقوف', 'Paused'),
  };
  const day = (iso: string) => new Date(iso).toLocaleDateString(isArabic ? 'ar-JO' : 'en-GB');
  const items = data.items ?? [];

  return (
    <div className={styles.stack}>
      <p className={styles.title}>{t('سجل النشاط الإعلاني', 'Advertising activity log')}</p>
      {items.length === 0 && <p className={styles.hint}>{t('مفيش نشاط إعلاني لسه.', 'No advertising activity yet.')}</p>}
      {items.map((item) => (
        <div key={`${item.kind}-${item.at}-${item.title}`} className={styles.card}>
          <div className={styles.row}>
            <span className={styles.grow}>{item.title}</span>
            <span className={styles.badge}>{statusLabel[item.status]}</span>
          </div>
          <p className={styles.hint}>
            {item.kind === 'PUBLISHED' ? t('إعلاني', 'My ad') : item.ended_at ? t('مشاركة انتهت', 'Stopped carrying') : t('مشاركة', 'Carrying')}
            {' · '}{day(item.at)}{' · '}{t('مشاهدات: ', 'Views: ')}{item.views}{' · '}{t('ضغطات: ', 'Clicks: ')}{item.clicks}
          </p>
        </div>
      ))}
    </div>
  );
}

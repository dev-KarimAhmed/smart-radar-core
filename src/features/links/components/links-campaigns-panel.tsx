'use client';

import { useLinksResource } from '../hooks/use-links-resource';
import { linksErrorMessage } from '../services/links-errors';
import {
  decideCampaignScope,
  getMyLinksCampaigns,
  setCampaignParticipation,
  submitLinksCampaign,
  type LinksCampaignStatus,
} from '../services/links-sector-api';
import { LinksCampaignForm } from './links-campaign-form';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

/** الحصتان منفصلتان: نشر إعلاني، والمشاركة في إعلانات الزملاء. */
export function LinksCampaignsPanel({ isArabic }: { isArabic: boolean }) {
  const { data, busy, error, run } = useLinksResource(getMyLinksCampaigns);
  const t = (ar: string, en: string) => (isArabic ? ar : en);

  if (!data) return <p className={styles.loading}>{t('جاري التحميل...', 'Loading...')}</p>;
  if (!data.success) return <p className={styles.errorBox}>{linksErrorMessage(data.error, isArabic)}</p>;

  const left = (value: number | null | undefined) => (value == null ? t('لم تُحدد', 'not set') : String(value));
  const statusLabel: Record<LinksCampaignStatus, string> = {
    PENDING: t('قيد المراجعة', 'In review'),
    APPROVED: t('معتمد', 'Approved'),
    REJECTED: t('مرفوض', 'Rejected'),
    PAUSED: t('موقوف', 'Paused'),
  };

  return (
    <div className={styles.stack}>
      {error && <p className={styles.errorBox}>{linksErrorMessage(error, isArabic)}</p>}
      <p className={styles.hint}>
        {t('المتبقي للنشر: ', 'Publishing left: ')}{left(data.publish_left)} · {t('المتبقي للمشاركة: ', 'Participation left: ')}{left(data.participation_left)}
      </p>

      {(data.scope_requests ?? []).map((request) => (
        <div key={request.campaign_id} className={styles.card}>
          <p className={styles.hint}>{request.publisher} {t('طالب ينشر على نواتك: ', 'asks to use your nucleus: ')}{request.title}</p>
          <div className={styles.row}>
            <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => decideCampaignScope(request.campaign_id, true))}>{t('موافقة', 'Agree')}</button>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => decideCampaignScope(request.campaign_id, false))}>{t('رفض', 'Decline')}</button>
          </div>
        </div>
      ))}

      {!(data.publish_left != null && data.publish_left > 0) && (
        <p className={styles.hint}>
          {data.publish_left === 0
            ? t('خلصت حصة النشر للفترة دي، وهتقدر تنشر تاني لما الفترة الجديدة تبدأ.', 'You used up your publishing quota. You can publish again when the next period starts.')
            : t('النشر لسه مقفول لرتبتك.', 'Publishing is not open for your rank yet.')}
        </p>
      )}

      {data.publish_left != null && data.publish_left > 0 && (
        <LinksCampaignForm isArabic={isArabic} busy={busy} nuclei={data.nuclei ?? []} onSubmit={(draft) => run(() => submitLinksCampaign(draft))} />
      )}

      <p className={styles.title}>{t('إعلانات زملائك المتاحة للمشاركة', 'Colleague ads you can carry')}</p>
      {(data.available ?? []).length === 0 && <p className={styles.hint}>{t('مفيش إعلانات متاحة دلوقتي.', 'Nothing available right now.')}</p>}
      {(data.available ?? []).map((ad) => (
        <div key={ad.id} className={styles.card}>
          <div className={styles.row}>
            <span className={styles.grow}>{ad.title} · {ad.publisher}</span>
            <button type="button" disabled={busy} className={ad.joined ? styles.ghostBtn : styles.primaryBtn} onClick={() => void run(() => setCampaignParticipation(ad.id, !ad.joined))}>
              {ad.joined ? t('إيقاف مشاركتي', 'Stop') : t('شارك', 'Carry it')}
            </button>
          </div>
          <p className={styles.hint}>{ad.body}</p>
          {ad.joined && <p className={styles.hint}>{t('شافه من خلالك: ', 'Seen through you: ')}{ad.views_through_me}</p>}
        </div>
      ))}

      <p className={styles.title}>{t('سجل إعلاناتي', 'My ad log')}</p>
      {(data.mine ?? []).length === 0 && <p className={styles.hint}>{t('لسه ما نشرتش إعلانات.', 'No ads yet.')}</p>}
      {(data.mine ?? []).map((ad) => (
        <div key={ad.id} className={styles.card}>
          <div className={styles.row}>
            <span className={styles.grow}>{ad.title}</span>
            <span className={styles.badge}>{statusLabel[ad.status]}</span>
          </div>
          <p className={styles.hint}>
            {t('وصل: ', 'Sent: ')}{ad.sent} · {t('ظهر: ', 'Seen: ')}{ad.viewed} · {t('ضغطات: ', 'Clicks: ')}{ad.clicked} · {t('مشاركين: ', 'Carriers: ')}{ad.participants}
          </p>
          {ad.reason && <p className={styles.hint}>{ad.reason}</p>}
        </div>
      ))}
    </div>
  );
}

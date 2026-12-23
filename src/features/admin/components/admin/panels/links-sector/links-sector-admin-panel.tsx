'use client';

import { LinksCampaignReview, LinksNucleiList } from './links-admin-reviews';
import { LinksConfigCard, LinksPolicyRow } from './links-admin-settings';
import { linksAdminError, linksAdminEvent } from './links-admin-labels';
import { linksAdminStyles } from './links-admin-styles';
import { LinksRankCard } from './links-admin-ranks';
import { useLinksAdmin } from './use-links-admin';

const styles = { ...linksAdminStyles } as const;

/** لوحة قطاع الروابط والانتشار الإعلاني. */
export function LinksSectorAdminPanel() {
  const { state, busy, error, send } = useLinksAdmin();

  if (!state) return <p className={styles.hint}>{error ? `تعذر التحميل: ${linksAdminError(error)}` : 'جاري التحميل...'}</p>;

  return (
    <div className={styles.stack} dir="rtl">
      {error && <p className={styles.errorBox}>ما اتنفذش: {linksAdminError(error)}</p>}
      {!state.enabled && <p className={styles.errorBox}>المفتاح مقفول: المستخدمين مش شايفين أي حاجة من القطاع.</p>}

      <LinksConfigCard key={JSON.stringify(state.config)} config={state.config} busy={busy} send={send} />

      <div className={styles.card}>
        <p className={styles.title}>الرتب: النواة والحصتين</p>
        {state.policies.map((policy) => (
          <LinksPolicyRow key={JSON.stringify(policy)} policy={policy} busy={busy} send={send} />
        ))}
      </div>

      <div className={styles.card}>
        <p className={styles.title}>الإعلانات</p>
        {state.campaigns.length === 0 && <p className={styles.hint}>لسه مفيش إعلانات من الكباتن.</p>}
        {state.campaigns.map((campaign) => (
          <LinksCampaignReview
            key={`${campaign.id}-${campaign.status}`}
            campaign={campaign}
            screening={state.rank?.screenings[campaign.id]}
            busy={busy}
            send={send}
          />
        ))}
      </div>

      {state.rank && <LinksRankCard state={state} busy={busy} send={send} />}

      <LinksNucleiList nuclei={state.nuclei} busy={busy} send={send} />

      <div className={styles.card}>
        <p className={styles.title}>سجل القرارات</p>
        <div className={styles.audit}>
          {state.audit.map((event, index) => (
            <div key={`${event.created_at}-${index}`} className={styles.auditRow} dir="ltr">
              <span>{linksAdminEvent(event.event_type)}</span>
              <span>{new Date(event.created_at).toLocaleString('en-GB')}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

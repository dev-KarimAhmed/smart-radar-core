'use client';

import { useCallback, useState } from 'react';
import { useLinksResource } from '../hooks/use-links-resource';
import { linksErrorMessage } from '../services/links-errors';
import {
  decideNucleusRequest,
  foundNucleus,
  getMyLinksNuclei,
  leaveNucleus,
  listJoinableNuclei,
  requestJoinNucleus,
  type LinksNucleusStatus,
} from '../services/links-sector-api';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

/** نواتي: تأسيس، طلبات الانضمام، والخروج. */
export function LinksNucleusPanel({ isArabic }: { isArabic: boolean }) {
  const load = useCallback(async () => {
    const [mine, open] = await Promise.all([getMyLinksNuclei(), listJoinableNuclei()]);
    return { mine, open };
  }, []);
  const { data, busy, error, run } = useLinksResource(load);
  const [name, setName] = useState('');
  const t = (ar: string, en: string) => (isArabic ? ar : en);

  if (!data) return <p className={styles.loading}>{t('جاري التحميل...', 'Loading...')}</p>;

  const founded = data.mine.founded;
  const statusLabel: Record<LinksNucleusStatus, string> = {
    PENDING: t('لسه ما اكتملتش', 'Not complete yet'),
    ACTIVE: t('مفعّلة', 'Active'),
    FROZEN: t('موقوفة من الإدارة', 'Frozen'),
  };

  return (
    <div className={styles.stack}>
      {error && <p className={styles.errorBox}>{linksErrorMessage(error, isArabic)}</p>}

      {founded ? (
        <div className={styles.card}>
          <div className={styles.row}>
            <span className={styles.grow}>{founded.name}</span>
            <span className={styles.badge}>{statusLabel[founded.status]}</span>
          </div>
          {founded.members.length === 0 && <p className={styles.hint}>{t('لسه مفيش طلبات انضمام.', 'No join requests yet.')}</p>}
          {founded.members.map((member) => (
            <div key={member.membership_id} className={styles.row}>
              <span className={styles.grow}>{member.name} {member.serial_id || ''}</span>
              {member.status === 'ACTIVE' ? (
                <span className={styles.badge}>{t('عضو', 'Member')}</span>
              ) : (
                <>
                  <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => decideNucleusRequest(member.membership_id, true))}>{t('قبول', 'Accept')}</button>
                  <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => decideNucleusRequest(member.membership_id, false))}>{t('رفض', 'Reject')}</button>
                </>
              )}
            </div>
          ))}
        </div>
      ) : data.open.can_found ? (
        <div className={styles.card}>
          <p className={styles.title}>{t('أسّس نواتك الإعلانية', 'Found your advertising nucleus')}</p>
          <input className={styles.input} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t('اسم النواة', 'Nucleus name')} />
          <button type="button" disabled={busy || name.trim().length < 3} className={styles.primaryBtn} onClick={() => void run(() => foundNucleus(name))}>{t('تأسيس', 'Found')}</button>
        </div>
      ) : (
        <p className={styles.hint}>{t('تأسيس النواة متاح للبلاتيني والماسي. تقدر تنضم لنواة كابتن من حلقتك.', 'Founding is for Platinum and Diamond. You can join the nucleus of a captain in your group.')}</p>
      )}

      {(data.mine.memberships ?? []).map((membership) => (
        <div key={membership.nucleus_id} className={styles.card}>
          <div className={styles.row}>
            <span className={styles.grow}>{membership.name}</span>
            <span className={styles.badge}>{membership.status === 'ACTIVE' ? t('عضو', 'Member') : t('في انتظار الموافقة', 'Waiting')}</span>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => leaveNucleus(membership.nucleus_id))}>{t('خروج', 'Leave')}</button>
          </div>
        </div>
      ))}

      {(data.open.nuclei ?? []).map((nucleus) => (
        <div key={nucleus.id} className={styles.card}>
          <div className={styles.row}>
            <span className={styles.grow}>{nucleus.name} · {nucleus.founder}</span>
            <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => requestJoinNucleus(nucleus.id))}>{t('اطلب الانضمام', 'Ask to join')}</button>
          </div>
        </div>
      ))}
    </div>
  );
}

'use client';

import { useState } from 'react';
import { acceptCaptainGroupInvitation, leaveCaptainAdvertisingGroup } from '@/features/referral/contract';
import { useLinksResource } from '../hooks/use-links-resource';
import { linksErrorMessage } from '../services/links-errors';
import { loadMyLinksGroup } from '../services/links-group-api';
import { LinksGroupAdInvitations } from './links-group-ad-invitations';
import { LinksGroupJoinRequests } from './links-group-join-requests';
import { LinksGroupWalletCard } from './links-group-wallet-card';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

/** «مجموعتي»: الموافقة على الدخول، الأعضاء، طلبات الانضمام، والإعلانات المشتركة. */
export function LinksGroupPanel({ isArabic }: { isArabic: boolean }) {
  const { data, busy, error, run } = useLinksResource(loadMyLinksGroup);
  const [leaving, setLeaving] = useState(false);
  const t = (ar: string, en: string) => (isArabic ? ar : en);

  if (!data) return <p className={styles.loading}>{t('جاري التحميل...', 'Loading...')}</p>;
  if (!data.success) return <p className={styles.errorBox}>{linksErrorMessage(data.error, isArabic)}</p>;

  const consent = t(
    'لما توافق، اسمك ورقمك التعريفي بس هيظهروا لأعضاء المجموعة. رقم تليفونك مش بيظهر، وتقدر تخرج في أي وقت من غير أي خصم. الموافقة بتتسجل في «سجلاتي».',
    'If you agree, only your name and serial number are shown to the group. Your phone is never shown, and you can leave any time at no cost. Your agreement is saved in your records.',
  );
  const leave = async () => {
    await run(() => leaveCaptainAdvertisingGroup());
    setLeaving(false);
  };

  return (
    <div className={styles.stack}>
      {error && <p className={styles.errorBox}>{linksErrorMessage(error, isArabic)}</p>}

      {!data.isMember && data.pendingInviter && (
        <div className={styles.card}>
          <p className={styles.title}>
            {data.pendingInviter.name} {data.pendingInviter.serial_id || ''} {t('دعاك لمجموعته الإعلانية', 'invited you to their advertising group')}
          </p>
          <p className={styles.hint}>{consent}</p>
          <div className={styles.row}>
            <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => acceptCaptainGroupInvitation())}>{t('موافق، دخلني', 'Agree and join')}</button>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void leave()}>{t('لا شكراً', 'No thanks')}</button>
          </div>
        </div>
      )}

      {!data.isMember && !data.pendingInviter && (
        <div className={styles.card}>
          <p className={styles.title}>{t('ابدأ مجموعتك الإعلانية', 'Start your advertising group')}</p>
          {data.waitingCaptains > 0 && (
            <p className={styles.errorBox}>{t(`كباتن معلنين وافقوا على دعوتك ومستنيينك تبدأ المجموعة: ${data.waitingCaptains}`, `Advertising captains who accepted your invitation and are waiting for you to start: ${data.waitingCaptains}`)}</p>
          )}
          <p className={styles.hint}>{t('الكباتن المعلنين اللي تدعيهم يقدروا يدخلوا مجموعتك، وتشاركوا إعلانات بعض مع مستخدمينكم.', 'Advertising captains you invite can join your group, and you share each other’s ads with your users.')}</p>
          <p className={styles.hint}>{consent}</p>
          <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => acceptCaptainGroupInvitation())}>{t('موافق، ابدأ مجموعتي', 'Agree and start')}</button>
        </div>
      )}

      {data.wallets.map((wallet) => (
        <LinksGroupWalletCard key={wallet.anchorId} wallet={wallet} ads={data.ads} isArabic={isArabic} busy={busy} run={run} />
      ))}

      {data.isMember && <LinksGroupAdInvitations group={data} isArabic={isArabic} busy={busy} run={run} />}
      <LinksGroupJoinRequests group={data} consent={consent} isArabic={isArabic} busy={busy} run={run} />

      {data.isMember && !leaving && (
        <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => setLeaving(true)}>{t('الخروج من المجموعة', 'Leave the group')}</button>
      )}
      {data.isMember && leaving && (
        <div className={styles.card}>
          <p className={styles.hint}>{t('هتخرج من المجموعة، والكباتن المعلنين اللي داخلين تحتك هيبقوا مستقلين عنك. مفيش أي خصم.', 'You will leave the group, and advertising captains under you become independent. There is no cost.')}</p>
          <div className={styles.row}>
            <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void leave()}>{t('أكيد، اخرج', 'Yes, leave')}</button>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => setLeaving(false)}>{t('رجوع', 'Back')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

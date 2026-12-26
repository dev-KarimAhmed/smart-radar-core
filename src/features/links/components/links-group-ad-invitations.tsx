'use client';

import { useState } from 'react';
import { cancelCaptainGroupAdInvitation, respondCaptainGroupAdInvitation } from '@/features/referral/contract';
import type { LinksRpcResult } from '../services/links-api';
import { sendAdToGroup, type LinksGroupLayer, type LinksMyGroup } from '../services/links-group-api';
import { LinksGroupAdRow } from './links-group-ad-row';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

interface LinksGroupAdInvitationsProps {
  group: LinksMyGroup;
  isArabic: boolean;
  busy: boolean;
  run: (action: () => Promise<LinksRpcResult>) => Promise<boolean>;
}

/** دعوات الإعلانات: every captain answers for themselves. */
export function LinksGroupAdInvitations({ group, isArabic, busy, run }: LinksGroupAdInvitationsProps) {
  const mine = group.ads.filter((ad) => ad.mine);
  const [adId, setAdId] = useState('');
  const [memberRef, setMemberRef] = useState('');
  const [layer, setLayer] = useState<LinksGroupLayer>('GREEN');
  const t = (ar: string, en: string) => (isArabic ? ar : en);
  const adOf = (id: string) => group.ads.find((ad) => ad.ad_id === id);
  const selected = mine.find((ad) => ad.ad_id === adId) ?? mine[0];

  const send = async () => {
    if (!selected) return;
    if (await run(() => sendAdToGroup(selected, memberRef.trim(), layer))) setMemberRef('');
  };

  return (
    <>
      {group.incomingAds.length > 0 && (
        <div className={styles.card}>
          <p className={styles.title}>{t('كباتن معلنين بيطلبوا تشارك إعلاناتهم', 'Advertising captains asking you to carry their ads')}</p>
          <p className={styles.hint}>{t('لو وافقت، الإعلان يظهر لركابك إنت. قرارك لوحدك ومفيش خصم لو رفضت.', 'If you accept, the ad is shown to your own users. It is your decision only, and declining costs nothing.')}</p>
          {group.incomingAds.map((item) => (
            <LinksGroupAdRow key={item.invitation_id} ad={adOf(item.ad_id)} isArabic={isArabic} detail={`${t('من ', 'From ')}${item.sender_name} ${item.sender_serial || ''}`}>
              <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => respondCaptainGroupAdInvitation(item.invitation_id, true))}>{t('قبول', 'Accept')}</button>
              <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => respondCaptainGroupAdInvitation(item.invitation_id, false))}>{t('رفض', 'Decline')}</button>
            </LinksGroupAdRow>
          ))}
        </div>
      )}

      <div className={styles.card}>
        <p className={styles.title}>{t('ابعت إعلانك لمجموعة كابتن معلن تاني', 'Send your ad to another advertising captain’s group')}</p>
        {mine.length === 0 ? (
          <p className={styles.hint}>{t('محتاج إعلان شغال الأول. ضيفه من غرفة التحكم.', 'You need a running ad first. Add one from the control room.')}</p>
        ) : (
          <>
            <select className={styles.input} aria-label={t('الإعلان', 'Ad')} value={selected?.ad_id ?? ''} onChange={(e) => setAdId(e.target.value)}>
              {mine.map((ad) => <option key={ad.ad_id} value={ad.ad_id}>{ad.title || t('إعلان بدون عنوان', 'Untitled ad')}</option>)}
            </select>
            <input className={styles.input} value={memberRef} maxLength={40} dir="auto" onChange={(e) => setMemberRef(e.target.value)} placeholder={t('الرقم التعريفي للكابتن المعلن', 'Advertising captain serial number')} />
            <select className={styles.input} aria-label={t('المجموعة', 'Group')} value={layer} onChange={(e) => setLayer(e.target.value as LinksGroupLayer)}>
              <option value="GREEN">{t('المجموعة بتاعته', 'Their own group')}</option>
              <option value="WHITE">{t('المجموعة اللي هو داخل فيها', 'The group they joined')}</option>
            </select>
            <button type="button" disabled={busy || memberRef.trim().length < 2} className={styles.primaryBtn} onClick={() => void send()}>{t('ابعت الدعوة', 'Send')}</button>
          </>
        )}
        {group.outgoingAds.map((item) => (
          <LinksGroupAdRow key={item.invitation_id} ad={adOf(item.ad_id)} isArabic={isArabic} detail={`${t('مستني رد ', 'Waiting for ')}${item.recipient_name} ${item.recipient_serial || ''}`}>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => cancelCaptainGroupAdInvitation(item.invitation_id))}>{t('إلغاء', 'Cancel')}</button>
          </LinksGroupAdRow>
        ))}
      </div>
    </>
  );
}

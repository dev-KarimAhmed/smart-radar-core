'use client';

import { useState } from 'react';
import { cancelCaptainBlueGroupJoin, requestCaptainBlueGroupJoin, reviewCaptainBlueGroupJoin } from '@/features/referral/contract';
import type { LinksRpcResult } from '../services/links-api';
import type { LinksGroupLayer, LinksMyGroup } from '../services/links-group-api';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

interface LinksGroupJoinRequestsProps {
  group: LinksMyGroup;
  consent: string;
  isArabic: boolean;
  busy: boolean;
  run: (action: () => Promise<LinksRpcResult>) => Promise<boolean>;
}

/** طلبات الانضمام: any active member can answer the ones that come in. */
export function LinksGroupJoinRequests({ group, consent, isArabic, busy, run }: LinksGroupJoinRequestsProps) {
  const [memberRef, setMemberRef] = useState('');
  const [layer, setLayer] = useState<LinksGroupLayer>('GREEN');
  const t = (ar: string, en: string) => (isArabic ? ar : en);
  const otherDistrict = (same: boolean) => (same ? '' : t(' · من لواء تاني', ' · another district'));

  const ask = async () => {
    if (await run(() => requestCaptainBlueGroupJoin(memberRef.trim(), layer))) setMemberRef('');
  };

  return (
    <>
      {group.incomingJoins.length > 0 && (
        <div className={styles.card}>
          <p className={styles.title}>{t('كباتن معلنين عايزين يدخلوا المجموعة', 'Advertising captains asking to join')}</p>
          <p className={styles.hint}>{t('أي عضو في المجموعة يقدر يوافق أو يرفض.', 'Any member of the group can approve or decline.')}</p>
          {group.incomingJoins.map((item) => (
            <div key={item.request_id} className={styles.row}>
              <span className={styles.grow}>{item.requester_name} {item.requester_serial || ''}{otherDistrict(item.same_district)}</span>
              <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void run(() => reviewCaptainBlueGroupJoin(item.request_id, true))}>{t('موافقة', 'Approve')}</button>
              <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => reviewCaptainBlueGroupJoin(item.request_id, false))}>{t('رفض', 'Decline')}</button>
            </div>
          ))}
        </div>
      )}

      <div className={styles.card}>
        <p className={styles.title}>{t('ادخل مجموعة كابتن معلن تعرفه', 'Join the group of an advertising captain you know')}</p>
        <p className={styles.hint}>{consent}</p>
        {group.isMember && <p className={styles.hint}>{t('لو اتقبلت هتنتقل من مجموعتك الحالية، والكباتن المعلنين اللي تحتك هيبقوا مستقلين.', 'If approved you move out of your current group, and advertising captains under you become independent.')}</p>}
        <input className={styles.input} value={memberRef} maxLength={40} dir="auto" onChange={(e) => setMemberRef(e.target.value)} placeholder={t('الرقم التعريفي للكابتن المعلن', 'Advertising captain serial number')} />
        <select className={styles.input} aria-label={t('المجموعة', 'Group')} value={layer} onChange={(e) => setLayer(e.target.value as LinksGroupLayer)}>
          <option value="GREEN">{t('المجموعة بتاعته', 'Their own group')}</option>
          <option value="WHITE">{t('المجموعة اللي هو داخل فيها', 'The group they joined')}</option>
        </select>
        <button type="button" disabled={busy || memberRef.trim().length < 2} className={styles.primaryBtn} onClick={() => void ask()}>{t('موافق، ابعت الطلب', 'Agree and send request')}</button>
        {group.outgoingJoins.map((item) => (
          <div key={item.request_id} className={styles.row}>
            <span className={styles.grow}>{t('مستني رد مجموعة ', 'Waiting for the group of ')}{item.anchor_name} {item.anchor_serial || ''}{otherDistrict(item.same_district)}</span>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void run(() => cancelCaptainBlueGroupJoin(item.request_id))}>{t('إلغاء', 'Cancel')}</button>
          </div>
        ))}
      </div>
    </>
  );
}

'use client';

import { useState } from 'react';
import type { LinksAdminSend, LinksAdminState } from './links-admin-types';
import { linksAdminStyles } from './links-admin-styles';

const styles = { ...linksAdminStyles } as const;

const STATUS: Record<string, string> = { PENDING: 'قيد المراجعة', APPROVED: 'معتمد', REJECTED: 'مرفوض', PAUSED: 'موقوف' };

interface CampaignReviewProps {
  campaign: LinksAdminState['campaigns'][number];
  screening?: { verdict: string; notes: string };
  busy: boolean;
  send: LinksAdminSend;
}

export function LinksCampaignReview({ campaign, screening, busy, send }: CampaignReviewProps) {
  const [capacity, setCapacity] = useState(String(campaign.max_deliveries ?? ''));
  const [governorateId, setGovernorateId] = useState(String(campaign.governorate_id ?? ''));
  const [districtId, setDistrictId] = useState(String(campaign.district_id ?? ''));
  const [reason, setReason] = useState('');
  const decide = (status: string) =>
    send({ action: 'campaign', campaignId: campaign.id, status, reason, maxDeliveries: capacity, governorateId, districtId });

  return (
    <div className={styles.item}>
      <div className={styles.row}>
        <span className={styles.name}>{campaign.title}</span>
        <span className={styles.badge}>{STATUS[campaign.status] ?? campaign.status}</span>
      </div>
      <p className={styles.hint}>{campaign.publisher} {campaign.serial_id || ''} · وصل {campaign.sent} · ظهر {campaign.viewed} · ضغطات {campaign.clicked ?? '-'}</p>
      <p className={styles.hint}>{campaign.body}</p>
      {campaign.link_url && <p className={styles.hint} dir="ltr">{campaign.link_url}</p>}
      {screening && (
        <p className={styles.hint}>فحص الذكاء الاصطناعي (استرشادي): {screening.verdict === 'CLEAN' ? 'مفيش ملاحظات' : 'محتاج مراجعة'} · {screening.notes}</p>
      )}
      <div className={styles.grid}>
        <label className={styles.field}>
          <span className={styles.label}>سعة التوزيع (مطلوبة)</span>
          <input className={styles.input} type="number" min={0} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>رقم المحافظة (فاضي = الكل)</span>
          <input className={styles.input} type="number" min={0} value={governorateId} onChange={(e) => setGovernorateId(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>رقم اللواء (فاضي = الكل)</span>
          <input className={styles.input} type="number" min={0} value={districtId} onChange={(e) => setDistrictId(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>سبب القرار</span>
          <input className={styles.input} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      <div className={styles.row}>
        <button type="button" disabled={busy || capacity === ''} className={styles.primaryBtn} onClick={() => void decide('APPROVED')}>اعتماد</button>
        <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void decide('REJECTED')}>رفض</button>
        <button type="button" disabled={busy || campaign.status !== 'APPROVED'} className={styles.ghostBtn} onClick={() => void decide('PAUSED')}>إيقاف مؤقت</button>
        <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void send({ action: 'screen', campaignId: campaign.id })}>فحص بالذكاء الاصطناعي</button>
      </div>
    </div>
  );
}

export function LinksNucleiList({ nuclei, busy, send }: { nuclei: LinksAdminState['nuclei']; busy: boolean; send: LinksAdminSend }) {
  return (
    <div className={styles.card}>
      <p className={styles.title}>الأنوية</p>
      {nuclei.length === 0 && <p className={styles.hint}>لسه مفيش أنوية.</p>}
      {nuclei.map((nucleus) => (
        <div key={nucleus.id} className={styles.row}>
          <span className={styles.name}>{nucleus.name} · {nucleus.founder} · أعضاء {nucleus.members}</span>
          <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void send({ action: 'nucleus', nucleusId: nucleus.id, frozen: nucleus.status !== 'FROZEN' })}>
            {nucleus.status === 'FROZEN' ? 'إلغاء الإيقاف' : 'إيقاف النواة'}
          </button>
        </div>
      ))}
    </div>
  );
}

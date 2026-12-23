'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import type { LinksCampaignDraft } from '../services/links-sector-api';
import { linksPanelStyles } from './links-panel-styles';

const styles = { ...linksPanelStyles } as const;

interface LinksCampaignFormProps {
  isArabic: boolean;
  busy: boolean;
  onSubmit: (draft: LinksCampaignDraft) => Promise<boolean>;
}

const DAYS = [1, 3, 7];

/** إعلان جديد. The request key stays the same until the server accepts, so a retry charges once. */
export function LinksCampaignForm({ isArabic, busy, onSubmit }: LinksCampaignFormProps) {
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [days, setDays] = useState(DAYS[1]);
  const t = (ar: string, en: string) => (isArabic ? ar : en);

  const submit = async () => {
    const now = Date.now();
    const accepted = await onSubmit({
      requestKey,
      title,
      body,
      linkUrl,
      startsAt: new Date(now).toISOString(),
      endsAt: new Date(now + days * 86_400_000).toISOString(),
    });
    if (!accepted) return;
    setRequestKey(crypto.randomUUID());
    setTitle('');
    setBody('');
    setLinkUrl('');
  };

  return (
    <div className={styles.card}>
      <p className={styles.title}>{t('إعلان جديد (يراجعه الأدمن قبل النشر)', 'New ad (reviewed by the admin before it runs)')}</p>
      <input className={styles.input} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={t('العنوان', 'Title')} />
      <textarea className={styles.input} value={body} maxLength={300} rows={2} onChange={(e) => setBody(e.target.value)} placeholder={t('النص', 'Text')} />
      <input className={styles.input} value={linkUrl} dir="ltr" onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://" />
      <div className={styles.row}>
        <span className={styles.hint}>{t('المدة بالأيام', 'Duration in days')}</span>
        {DAYS.map((value) => (
          <button key={value} type="button" className={cn(days === value ? styles.primaryBtn : styles.ghostBtn)} onClick={() => setDays(value)}>{value}</button>
        ))}
      </div>
      <button type="button" disabled={busy || title.trim().length < 3} className={styles.primaryBtn} onClick={() => void submit()}>{t('إرسال للمراجعة', 'Send for review')}</button>
    </div>
  );
}

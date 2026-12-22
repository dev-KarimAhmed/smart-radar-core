'use client';

import { useState } from 'react';
import type { LinksAdminPolicy, LinksAdminSend, LinksAdminState } from './links-admin-types';
import { linksAdminStyles } from './links-admin-styles';

const styles = { ...linksAdminStyles } as const;

const show = (value: number | boolean | null) => (value === null ? '' : String(value));

interface NumberFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

function NumberField({ label, value, onChange }: NumberFieldProps) {
  return (
    <label className={styles.field}>
      <span className={styles.label}>{label}</span>
      <input className={styles.input} type="number" min={0} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function LinksConfigCard({ config, busy, send }: { config: LinksAdminState['config']; busy: boolean; send: LinksAdminSend }) {
  const [form, setForm] = useState({
    quotaPeriodDays: show(config.quota_period_days),
    dailyCap: show(config.user_daily_cap),
    hourlyCap: show(config.user_hourly_cap),
    dedupeHours: show(config.dedupe_window_hours),
  });
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className={styles.card}>
      <p className={styles.title}>إعدادات التوزيع العامة</p>
      <p className={styles.hint}>أي خانة فاضية معناها «لسه ما اتحددتش» والميزة المرتبطة بيها تفضل مقفولة.</p>
      <div className={styles.grid}>
        <NumberField label="دورة الحصص (أيام)" value={form.quotaPeriodDays} onChange={set('quotaPeriodDays')} />
        <NumberField label="أقصى إعلانات للراكب في اليوم" value={form.dailyCap} onChange={set('dailyCap')} />
        <NumberField label="أقصى إعلانات للراكب في الساعة" value={form.hourlyCap} onChange={set('hourlyCap')} />
        <NumberField label="منع تكرار الإعلان (ساعات)" value={form.dedupeHours} onChange={set('dedupeHours')} />
      </div>
      <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void send({ action: 'config', ...form })}>حفظ الإعدادات</button>
    </div>
  );
}

const TIER_NAMES: Record<string, string> = { BRONZE: 'برونزي', SILVER: 'فضي', GOLD: 'ذهبي', PLATINUM: 'بلاتيني', DIAMOND: 'ماسي' };

export function LinksPolicyRow({ policy, busy, send }: { policy: LinksAdminPolicy; busy: boolean; send: LinksAdminSend }) {
  const [form, setForm] = useState({
    canJoin: show(policy.can_join_nucleus),
    minMembers: show(policy.nucleus_min_members),
    maxMembers: show(policy.nucleus_max_members),
    publishQuota: show(policy.publish_quota),
    participationQuota: show(policy.participation_quota),
  });
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = () =>
    send({ action: 'policy', tier: policy.tier, ...form, canJoin: form.canJoin === '' ? null : form.canJoin === 'true' });

  return (
    <div className={styles.item}>
      <div className={styles.row}>
        <span className={styles.name}>{TIER_NAMES[policy.tier] ?? policy.tier}</span>
        {policy.can_found_nucleus && <span className={styles.badge}>يقدر يؤسس نواة</span>}
      </div>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span className={styles.label}>ينضم لنواة؟</span>
          <select className={styles.input} value={form.canJoin} onChange={(e) => set('canJoin')(e.target.value)}>
            <option value="">لم يُحدد</option>
            <option value="true">نعم</option>
            <option value="false">لا</option>
          </select>
        </label>
        <NumberField label="أقل أعضاء للنواة" value={form.minMembers} onChange={set('minMembers')} />
        <NumberField label="أقصى أعضاء للنواة" value={form.maxMembers} onChange={set('maxMembers')} />
        <NumberField label="حصة النشر" value={form.publishQuota} onChange={set('publishQuota')} />
        <NumberField label="حصة المشاركة" value={form.participationQuota} onChange={set('participationQuota')} />
      </div>
      <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void save()}>حفظ رتبة {TIER_NAMES[policy.tier] ?? policy.tier}</button>
    </div>
  );
}

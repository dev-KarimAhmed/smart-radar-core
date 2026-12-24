'use client';

import { useState } from 'react';
import type { LinksAdminPolicy, LinksAdminSend, LinksAdminState } from './links-admin-types';
import { linksAdminStyles } from './links-admin-styles';

const styles = { ...linksAdminStyles } as const;

const TIER: Record<string, string> = { BRONZE: 'برونزي', SILVER: 'فضي', GOLD: 'ذهبي', PLATINUM: 'بلاتيني', DIAMOND: 'ماسي' };
const FIELDS = [
  ['periodDays', 'rank_period_days', 'فترة القياس (أيام)'],
  ['minReviews', 'rank_min_reviews', 'أقل عدد تقييمات'],
  ['minOpportunities', 'rank_min_opportunities', 'أقل عدد رحلات مقبولة'],
  ['favoritesTarget', 'rank_favorites_target', 'مفضلة تساوي 100%'],
  ['positiveMin', 'rank_positive_min', 'التقييم الإيجابي من (نجوم)'],
  ['negativeMax', 'rank_negative_max', 'التقييم السلبي حتى (نجوم)'],
  ['shieldDays', 'rank_shield_days', 'درع الأمان (أيام)'],
] as const;

type Send = { busy: boolean; send: LinksAdminSend };

function ThresholdRow({ policy, busy, send }: Send & { policy: LinksAdminPolicy }) {
  const [promote, setPromote] = useState(String(policy.promote_score ?? ''));
  const [demote, setDemote] = useState(String(policy.demote_score ?? ''));
  return (
    <div className={styles.row}>
      <span className={styles.name}>{TIER[policy.tier] ?? policy.tier}</span>
      <label className={styles.field}>
        <span className={styles.label}>درجة الترقية إليها</span>
        <input className={styles.input} type="number" min={0} max={100} value={promote} onChange={(e) => setPromote(e.target.value)} />
      </label>
      <label className={styles.field}>
        <span className={styles.label}>درجة التراجع منها</span>
        <input className={styles.input} type="number" min={0} max={100} value={demote} onChange={(e) => setDemote(e.target.value)} />
      </label>
      <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void send({ action: 'thresholds', tier: policy.tier, promoteScore: promote, demoteScore: demote })}>حفظ</button>
    </div>
  );
}

/** معادلة الترقية والتراجع: توصيات للمراجعة، والرتبة الفعلية ما بتتغيرش من هنا. */
export function LinksRankCard({ state, busy, send }: Send & { state: LinksAdminState }) {
  const [form, setForm] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map(([key, column]) => [key, String(state.config[column] ?? '')])),
  );
  return (
    <div className={styles.card}>
      <p className={styles.title}>توصيات الترقية والتراجع</p>
      <p className={styles.hint}>الأوزان من الملف. دي توصيات للمراجعة، واعتمادها بيسجل القرار بس ومش بيغير رتبة الكابتن.</p>
      <div className={styles.grid}>
        {FIELDS.map(([key, , label]) => (
          <label key={key} className={styles.field}>
            <span className={styles.label}>{label}</span>
            <input className={styles.input} type="number" min={0} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
          </label>
        ))}
      </div>
      <div className={styles.row}>
        <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void send({ action: 'formula', ...form })}>حفظ المعادلة</button>
        <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void send({ action: 'evaluate' })}>احسب التوصيات الآن</button>
      </div>
      {state.policies.map((policy) => (
        <ThresholdRow key={JSON.stringify(policy)} policy={policy} busy={busy} send={send} />
      ))}
      {state.rank?.reviews.length === 0 && <p className={styles.hint}>مفيش توصيات مستنية.</p>}
      {state.rank?.reviews.map((review) => (
        <div key={review.id} className={styles.item}>
          <p className={styles.name}>
            {review.full_name} {review.serial_id || ''} · {review.reason === 'PROMOTION' ? 'ترقية' : 'تراجع'} من {TIER[review.current_tier]} إلى {TIER[review.proposed_tier]}
          </p>
          <p className={styles.hint}>درجة الصعود {review.metrics?.up} · درجة التراجع {review.metrics?.down}</p>
          <div className={styles.row}>
            <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void send({ action: 'decideRank', reviewId: review.id, approve: true })}>اعتماد</button>
            <button type="button" disabled={busy} className={styles.ghostBtn} onClick={() => void send({ action: 'decideRank', reviewId: review.id, approve: false })}>رفض</button>
          </div>
        </div>
      ))}
    </div>
  );
}

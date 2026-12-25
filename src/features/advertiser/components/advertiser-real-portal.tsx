'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { supabase } from '@/lib/supabase-client';

const styles = {
  stack: 'space-y-4',
  card: 'space-y-3 rounded-2xl border border-white/10 bg-[#0B0F19] p-4 text-white',
  title: 'text-sm font-black',
  hint: 'text-[11px] leading-relaxed text-slate-400',
  input: 'w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs text-white outline-none focus:border-teal-400',
  check: 'flex items-center gap-2 text-xs text-slate-300',
  button: 'w-full cursor-pointer rounded-lg bg-[#14B8A6] px-3 py-2 text-xs font-bold text-[#0B0F19] disabled:opacity-40',
  error: 'rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300',
  row: 'flex items-center justify-between gap-2 border-t border-white/5 py-2 text-xs',
  badge: 'rounded-full border border-teal-500/30 px-2 py-0.5 text-[10px] text-teal-200',
} as const;

const FIELDS = [
  ['title', 'عنوان الإعلان', true],
  ['mediaUrl', 'رابط الصورة أو الفيديو (https)', true],
  ['impressions', 'عدد مرات الظهور المطلوبة', true],
  ['district', 'المنطقة (فاضي = الكل)', false],
  ['phone', 'رقم الاتصال', false],
  ['whatsapp', 'رقم واتساب', false],
  ['locationUrl', 'رابط الموقع على الخريطة', false],
] as const;

const STATUS: Record<string, string> = { PENDING: 'قيد المراجعة', ACTIVE: 'شغال', REJECTED: 'مرفوض', EXPIRED: 'متوقف' };

interface Campaign {
  id: string;
  title: string;
  status: string;
  impressions_requested: number;
  impressions_count: number;
  clicks_count: number;
}

async function call(init?: RequestInit) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch('/api/advertiser/campaigns', {
    ...init,
    cache: 'no-store',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${data.session?.access_token ?? ''}` },
  });
  return (await res.json().catch(() => ({ success: false, error: 'action_failed' }))) as {
    success: boolean; error?: string; items?: Campaign[];
  };
}

/** بوابة المعلن: الحملة بتتبعت للأدمن، وما بتظهرش للناس غير بعد اعتمادها. */
export function AdvertiserRealPortal() {
  const [items, setItems] = useState<Campaign[]>([]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [isVideo, setIsVideo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    const json = await call();
    if (json.success) setItems(json.items ?? []);
    else setError(json.error ?? 'failed_to_load');
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    const json = await call({ method: 'POST', body: JSON.stringify({ ...form, impressions: Number(form.impressions), isVideo }) });
    if (json.success) {
      setForm({});
      await refresh();
    } else setError(json.error ?? 'action_failed');
    setBusy(false);
  };

  return (
    <div className={styles.stack} dir="rtl">
      <form className={styles.card} onSubmit={submit}>
        <p className={styles.title}>حملة جديدة</p>
        <p className={styles.hint}>الحملة بتتراجع من الإدارة قبل ما تظهر. الدفع والأسعار مش متفعلين هنا لسه.</p>
        {FIELDS.map(([key, label, required]) => (
          <input key={key} className={styles.input} placeholder={label} required={required} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
        ))}
        <label className={styles.check}>
          <input type="checkbox" checked={isVideo} onChange={(e) => setIsVideo(e.target.checked)} />
          المادة فيديو
        </label>
        {error && <p className={styles.error}>ما اتنفذش: {error}</p>}
        <button type="submit" disabled={busy} className={styles.button}>إرسال للمراجعة</button>
      </form>
      <div className={styles.card}>
        <p className={styles.title}>حملاتي</p>
        {items.length === 0 && <p className={styles.hint}>لسه مفيش حملات.</p>}
        {items.map((item) => (
          <div key={item.id} className={styles.row}>
            <span>{item.title} · ظهور {item.impressions_count} من {item.impressions_requested} · ضغطات {item.clicks_count}</span>
            <span className={styles.badge}>{STATUS[item.status] ?? item.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

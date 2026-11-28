'use client';

import { useEffect } from 'react';
import { RotateCcw, ShieldAlert } from 'lucide-react';
import { getSovereignErrorMessage } from '@/core/constants/error-dictionary';
import { trackSovereignError } from '@/lib/error-tracker';

const styles = {
  root: 'flex min-h-screen w-full items-center justify-center bg-[#0A0F1D] p-6 text-[#F8FAFC]',
  card: 'w-full max-w-md space-y-4 rounded-3xl border border-[#14B8A6]/25 bg-[#0F172A] p-6 text-center shadow-2xl',
  iconWrap: 'mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-[#14B8A6]/30 bg-[#14B8A6]/10 text-[#14F5D5]',
  icon: 'h-7 w-7',
  title: 'text-lg font-black text-[#F8FAFC]',
  detail: 'text-xs font-bold text-[#14F5D5]',
  body: 'text-sm leading-relaxed text-[#94A3B8]',
  button: 'inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#14B8A6] px-5 py-2.5 text-sm font-black text-[#031315] transition hover:bg-[#2DD4BF]',
  buttonIcon: 'h-4 w-4',
} as const;

interface AppErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function AppErrorPage({ error, reset }: AppErrorPageProps) {
  useEffect(() => {
    trackSovereignError(error, { scope: 'app_router_error', digest: error.digest });
  }, [error]);

  const isArabic =
    typeof document !== 'undefined'
      ? document.documentElement.lang !== 'en' && document.documentElement.dir !== 'ltr'
      : true;

  return (
    <main className={styles.root} dir={isArabic ? 'rtl' : 'ltr'}>
      <section className={styles.card}>
        <div className={styles.iconWrap}>
          <ShieldAlert className={styles.icon} aria-hidden="true" />
        </div>
        <h1 className={styles.title}>
          {isArabic ? 'عذراً، حدث خطأ غير متوقع' : 'Sorry, an unexpected error occurred'}
        </h1>
        <p className={styles.detail}>
          {getSovereignErrorMessage(error || { code: 'SYS_COMPONENT_CRASH' })}
        </p>
        <p className={styles.body}>
          {isArabic
            ? 'نواجه مشكلة مؤقتة في تحميل هذا الجزء. يرجى إعادة المحاولة مرة أخرى، وبقية الخدمات تعمل بشكل طبيعي.'
            : 'We are experiencing a temporary issue loading this section. Please try again; all other services remain operational.'}
        </p>
        <button type="button" onClick={reset} className={styles.button}>
          <RotateCcw className={styles.buttonIcon} aria-hidden="true" />
          <span>{isArabic ? 'إعادة المحاولة' : 'Try Again'}</span>
        </button>
      </section>
    </main>
  );
}

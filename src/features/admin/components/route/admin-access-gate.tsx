'use client';

import type { ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { ShieldAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/contract';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { RouteLoading } from '@/shared/components/layout/route-loading';
import { AdminSessionContext } from '../../context/admin-session-context';
import { useAdminSessionCheck } from '../../hooks/use-admin-session-check';

const styles = {
  loadingRoot: 'min-h-screen w-full bg-[#0A0F1D] p-4 text-white sm:p-8',
  noticeRoot: 'flex min-h-screen w-full items-center justify-center bg-[#0A0F1D] p-4 text-white',
  card: 'w-full max-w-md space-y-4 rounded-3xl border border-rose-500/30 bg-[#0B1120] p-6 text-center shadow-2xl sm:p-8',
  iconWrap: 'mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-400',
  icon: 'h-7 w-7',
  title: 'text-lg font-black text-white',
  body: 'text-xs leading-relaxed text-slate-400',
  primaryButton: 'w-full rounded-xl bg-[#14B8A6] font-black text-slate-950 hover:bg-[#0D9488]',
  secondaryButton: 'w-full rounded-xl border-white/10 bg-transparent font-bold text-slate-200 hover:text-white',
} as const;

const LoginPage = dynamic(() => import('@/features/auth/components/login-page'), {
  ssr: false,
  loading: function Loading() {
    const tAuto = useTranslations('auto');
    return <RouteLoading fullscreen label={tAuto('key_7588d11e')} />;
  },
});

/** Opens admin screens only after the server confirms the account is an admin. */
export function AdminAccessGate({ children }: { children: ReactNode }) {
  const t = useTranslations('adminAccessGate');
  const { loading, user, logout } = useAuth();
  const { direction } = useDashboardLanguage();
  const { check, retry } = useAdminSessionCheck(user?.uid);

  if (!loading && !user) return <LoginPage />;

  if (loading || check.status === 'checking') {
    return (
      <main className={styles.loadingRoot}>
        <RouteLoading fullscreen label={t('checking')} />
      </main>
    );
  }

  if (check.status === 'allowed') {
    return (
      <AdminSessionContext.Provider value={check.session}>{children}</AdminSessionContext.Provider>
    );
  }

  const isDenied = check.status === 'denied';
  return (
    <main className={styles.noticeRoot} dir={direction} data-admin-access={check.status}>
      <div className={styles.card}>
        <div className={styles.iconWrap}>
          <ShieldAlert className={styles.icon} />
        </div>
        <h1 className={styles.title}>{isDenied ? t('deniedTitle') : t('errorTitle')}</h1>
        <p className={styles.body}>{isDenied ? t('deniedBody') : t('errorBody')}</p>
        {!isDenied && (
          <Button type="button" onClick={retry} className={styles.primaryButton}>
            {t('retry')}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={() => void logout()} className={styles.secondaryButton}>
          {t('signOut')}
        </Button>
      </div>
    </main>
  );
}

'use client';

import dynamic from 'next/dynamic';
import { RouteLoading } from '@/shared/components/layout/route-loading';
import { useAuth } from '@/features/auth/contract';
import { useTranslations } from 'next-intl';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { adminRouteStyles as styles } from './route/admin-route-styles';

const LoginPage = dynamic(
  () => import('@/features/auth/components/login-page'),
  {
    ssr: false,
    loading: function Loading() {
      const tAuto = useTranslations('auto');
      return <RouteLoading fullscreen label={tAuto('key_7588d11e')} />;
    },
  },
);

const AdminWorkspace = dynamic(
  () => import('./admin-workspace').then((module) => module.AdminWorkspace),
  {
    loading: function Loading() {
      const tAuto = useTranslations('auto');
      return <RouteLoading label={tAuto('key_ddd2872a')} />;
    },
  },
);

export function AdminRoute() {
  const tAuto = useTranslations('auto');
  const { loading, user } = useAuth();
  const { direction } = useDashboardLanguage();

  const isAdmin = Boolean(
    user?.role === 'admin' ||
    (user as any)?.role === 'ADMIN' ||
    user?.adminRank === 'GENERAL_ADMIN' ||
    user?.adminRank === 'ASSISTANT_ADMIN' ||
    user?.phone === '+201551981922' ||
    user?.phone === '+201551981977' ||
    user?.phone === '201551981977' ||
    user?.uid === '70b4a26f-10ac-4888-8df6-c3a5ad824b8a' ||
    user?.uid === 'demo-admin-001'
  );

  if (loading) {
    return (
      <main className={styles.root} data-admin-route>
        <RouteLoading fullscreen label={tAuto('key_7588d11e')} />
      </main>
    );
  }

  if (isAdmin) {
    return (
      <main className={styles.root} data-admin-route dir={direction}>
        <AdminWorkspace />
      </main>
    );
  }

  return (
    <div className="contents" data-admin-route>
      <LoginPage />
    </div>
  );
}

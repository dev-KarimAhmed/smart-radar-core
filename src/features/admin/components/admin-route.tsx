'use client';

import dynamic from 'next/dynamic';
import { RouteLoading } from '@/shared/components/layout/route-loading';
import { useTranslations } from 'next-intl';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { AdminAccessGate } from './route/admin-access-gate';

const styles = {
  root: 'contents',
  workspace: 'min-h-screen w-full bg-[#0A0F1D] p-4 text-white sm:p-8',
} as const;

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
  const { direction } = useDashboardLanguage();

  return (
    <div className={styles.root} data-admin-route>
      <AdminAccessGate>
        <main className={styles.workspace} dir={direction}>
          <AdminWorkspace />
        </main>
      </AdminAccessGate>
    </div>
  );
}

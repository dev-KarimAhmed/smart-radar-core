'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useState } from 'react';
import { AdStage } from '@/features/ads/ad-stage/contract';
import { LinksSectorAds } from '@/features/links/components/contract';
import { AppHeader } from '@/shared/components/layout/app-header';
import { BottomNav } from '@/shared/components/layout/bottom-nav';
import { RouteErrorBoundary } from '@/shared/components/layout/route-error-boundary';
import { RouteLoading } from '@/shared/components/layout/route-loading';
import { useAuth } from '@/hooks/use-auth';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { cn } from '@/lib/utils';
import { useRiderOperations } from '../hooks/use-rider-operations';
import { AppSidebar } from './app-sidebar';
import { DesktopRiderSidebar } from './desktop-rider-sidebar';
import { useTranslations } from "next-intl";
import { useReferralListener } from '@/features/referral/hooks/use-referral-listener';
import { ReferralConflictModal } from '@/features/referral/components/referral-conflict-modal';
import { styles, CRITICAL_RIDER_STATES } from './rider-shell-styles';
import { RiderSecurityScreen } from './rider-security-screens';
import { SovereignPwaInstallModal } from '@/components/sovereign-pwa-install-modal';
import { detectPlatform } from '@/lib/pwaGuidance';

const RiderView = dynamic(
  () => import('./rider-view').then((module) => module.RiderViewTab),
  { loading: function Loading() {
      const tAuto = useTranslations('auto'); return <RouteLoading label={tAuto('key_1b555d14')} />; } },
);
const HistoryScreen = dynamic(
  () => import('@/features/account/history/contract').then((module) => module.HistoryTab),
  { loading: function Loading() {
      const tAuto = useTranslations('auto'); return <RouteLoading label={tAuto('key_a14eef96')} />; } },
);
const ProfileScreen = dynamic(
  () => import('@/features/account/profile/contract').then((module) => module.ProfileTab),
  { loading: function Loading() {
      const tAuto = useTranslations('auto'); return <RouteLoading label={tAuto('key_890243fa')} />; } },
);
const VaultScreen = dynamic(
  () => import('@/features/account/vault/contract').then((module) => module.VaultTab),
  { loading: function Loading() {
      const tAuto = useTranslations('auto'); return <RouteLoading label={tAuto('key_4ccb93e5')} />; } },
);
const NotificationsScreen = dynamic(
  () => import('@/features/account/components/notifications-tab').then((module) => module.NotificationsTab),
  { loading: function Loading() { return <RouteLoading label="Loading..." />; } },
);
const CorideRiderLauncher = dynamic(
  () => import('@/features/coride-sync/components/CorideRiderFlowModal').then((module) => module.CorideRiderLauncher),
  { ssr: false },
);

export function RiderShell() {
  const tAuto = useTranslations('auto');
  const { loading, logout, user } = useAuth();
  const dashboardLanguage = useDashboardLanguage();
  const riderOperations = useRiderOperations();
  const isArabic = dashboardLanguage.language === 'ar';
  const { conflictModalInfo, closeConflictModal } = useReferralListener(isArabic);
  const [hash, setHash] = useState('#');
  const [showRequestFlow, setShowRequestFlow] = useState(false);
  const [hasRequestedRideOnce, setHasRequestedRideOnce] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const tripStatus = riderOperations?.tripStatus || 'idle';

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const pending = localStorage.getItem('radar_pending_pwa_install_prompt');
    if (pending === 'true') {
      localStorage.removeItem('radar_pending_pwa_install_prompt');
      const env = detectPlatform();
      if (!env.isStandalone) {
        setIsInstallModalOpen(true);
      }
    }
  }, []);

  useEffect(() => {
    const updateHash = () => setHash(window.location.hash || '#');
    updateHash();
    window.addEventListener('hashchange', updateHash);
    return () => window.removeEventListener('hashchange', updateHash);
  }, []);

  useEffect(() => {
    const handleExit = () => {
      setShowRequestFlow(false);
      setHasRequestedRideOnce(false);
    };
    const handleOpen = () => {
      if (typeof window !== 'undefined' && window.location.hash && window.location.hash !== '#') {
        window.location.hash = '#';
      }
      setShowRequestFlow(true);
      setHasRequestedRideOnce(true);
    };
    window.addEventListener('exit-request-flow', handleExit);
    window.addEventListener('rider-open-destination', handleOpen);
    return () => {
      window.removeEventListener('exit-request-flow', handleExit);
      window.removeEventListener('rider-open-destination', handleOpen);
    };
  }, []);

  const isCritical = CRITICAL_RIDER_STATES.includes(tripStatus);
  const isHome = hash === '#' || hash === '' || hash === '#/';
  const isStandby = useMemo(
    () => isHome && !isCritical && !hasRequestedRideOnce && !showRequestFlow,
    [hasRequestedRideOnce, isCritical, isHome, showRequestFlow],
  );

  if (loading) return <RouteLoading fullscreen label={dashboardLanguage.language === 'ar' ? tAuto('key_4e3169c6') : 'Loading platform...'} />;

  if (riderOperations?.accountSecurityStatus === 'BANNED') {
    return (
      <RiderSecurityScreen
        status="BANNED"
        isArabic={dashboardLanguage.isArabic}
        onLogout={() => void logout()}
      />
    );
  }

  if (riderOperations?.accountSecurityStatus === 'SUSPENDED') {
    return (
      <RiderSecurityScreen
        status="SUSPENDED"
        isArabic={dashboardLanguage.isArabic}
        onLogout={() => void logout()}
        onRefresh={() => void riderOperations.refreshSecurityStatus()}
      />
    );
  }

  const exitRequestFlow = () => {
    setShowRequestFlow(false);
    setHasRequestedRideOnce(false);
  };

  const content = hash === '#vault'
    ? <VaultScreen />
    : hash === '#history'
      ? <HistoryScreen />
      : hash === '#profile'
        ? <ProfileScreen />
        : hash === '#notifications'
          ? <NotificationsScreen onClose={() => { window.location.hash = '#'; }} filterCategory="admin" />
          : <RiderView onExitRequestFlow={exitRequestFlow} isStandbyDismissed={hasRequestedRideOnce} />;

  return (
    <div className={cn(styles.root, isStandby && styles.rootStandby)}>
      {user ? (
        <DesktopRiderSidebar
          hash={hash}
          language={dashboardLanguage.language}
          logout={logout}
          onNotify={() => window.dispatchEvent(new CustomEvent('open-app-notifications'))}
          user={user}
          isCritical={false}
          isRideFlowActive={showRequestFlow || isCritical}
        />
      ) : null}
      <header className={styles.header}><AppHeader sidebar={<AppSidebar isCritical={false} />} /></header>
      <main className={cn(styles.main, Boolean(user) && styles.mainShifted, isStandby && styles.mainStandby)}>
        {isCritical && !isHome && (
          <div className="sticky top-0 z-[150] flex items-center justify-between border-b border-[#14B8A6]/40 bg-[#0C1527]/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
            <div className="flex items-center gap-2 text-xs font-bold text-[#14F5D5]">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#14F5D5] opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#14F5D5]" />
              </span>
              <span>{dashboardLanguage.language === 'ar' ? 'لديك رحلة جارية الآن' : 'Active trip in progress'}</span>
            </div>
            <button
              type="button"
              onClick={() => { window.location.hash = '#'; }}
              className="rounded-xl border border-[#14B8A6]/40 bg-[#14B8A6]/20 px-3 py-1 text-xs font-black text-[#14F5D5] transition hover:bg-[#14B8A6]/30 cursor-pointer"
            >
              {dashboardLanguage.language === 'ar' ? 'العودة للتتبع' : 'Return to trip'}
            </button>
          </div>
        )}
        {isStandby ? (
          <div className={styles.adStage}>
            <AdStage
              audience="rider"
              isFullScreen
            />
            <LinksSectorAds isArabic={dashboardLanguage.isArabic} className={styles.sectorAds} />
          </div>
        ) : null}
        <div className={cn(styles.content, isHome ? styles.contentHome : styles.contentInner, isStandby && styles.contentHidden)}>
          <RouteErrorBoundary>{content}</RouteErrorBoundary>
        </div>
      </main>
      <footer className={styles.footer}><BottomNav /></footer>

      <ReferralConflictModal
        open={conflictModalInfo.open}
        onClose={closeConflictModal}
        existingCaptainName={conflictModalInfo.existingCaptainName}
        existingCaptainSerial={conflictModalInfo.existingCaptainSerial}
        isArabic={isArabic}
      />

      <SovereignPwaInstallModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        isArabic={isArabic}
        role="rider"
      />
      <CorideRiderLauncher />
    </div>
  );
}

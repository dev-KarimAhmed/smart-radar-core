'use client';

import React from 'react';
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { DriversManagementTab } from './admin/drivers-management-tab';
import { AdminTopBar } from './admin/admin-top-bar';
import { WalletManagementTab } from './admin/wallet-management-tab';
import { RidersManagementPanel } from './admin/riders-management-panel';
import { AdminsManagementPanel } from './admin/admins-management-panel';
import { HourlyRatesManagementPanel } from './admin/hourly-rates-management-panel';
import { FinancialDelegatesPanel } from './admin/panels/financial-delegates-panel';
import { WhatsappGroupsPanel } from './admin/panels/whatsapp-groups-panel';
import { QuickFaqAdminPanel } from './admin/panels/quick-faq-admin-panel';
import { SovereignErrorBoundary } from '@/components/sovereign-error-boundary';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { cn } from '@/lib/utils';
import { useAdminViewPermissions } from '../hooks/use-admin-view-permissions';
import { AdminPermissionsProvider } from '../context/admin-permissions-context';
import { LinksSectorAdminPanel } from './admin/panels/links-sector/links-sector-admin-panel';
import { AdminViewTabsList } from './admin/parts/admin-view-tabs-list';
import { PlatformAdsAdminPanel } from './admin/panels/platform-ads-admin-panel';

export { PendingAdsAuditPanel } from './admin/parts/pending-ads-audit-panel';
export { AdminPulseOverview } from './admin/parts/admin-pulse-overview';

export function AdminViewTab() {
  const { direction, isArabic } = useDashboardLanguage();
  const {
    isGeneral,
    canAccessSector,
    hasPermission,
    callerGeoScope,
    activeTab,
    setActiveTab,
    totalVisibleTriggers,
    permissionsLoaded,
  } = useAdminViewPermissions();

  return (
    <AdminPermissionsProvider
      value={{
        isGeneral,
        canAccessSector,
        hasPermission,
        geoScope: callerGeoScope,
      }}
    >
      <div className={cn("space-y-6 font-sans", isArabic ? "text-right" : "text-left")} dir={direction}>
      {/* شريط الإدارة العلوي - الملف الشخصي، تغيير كلمة السر، تسجيل الخروج */}
      <AdminTopBar />

      {/* المنظومة الإدارية المنظمة */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        {/* شريط التبويبات الرئيسي - تصميم ديناميكي بحسب الصلاحيات المصرح بها */}
        <AdminViewTabsList
          totalVisibleTriggers={totalVisibleTriggers}
          permissionsLoaded={permissionsLoaded}
          canAccessSector={canAccessSector}
          isGeneral={isGeneral}
        />

        {/* ================= حاويات المحتوى ================= */}

        {/* 1. الكباتن */}
        {canAccessSector('captains') && (
          <TabsContent value="captains" className="space-y-6">
            <SovereignErrorBoundary>
              <DriversManagementTab />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 2. الركاب */}
        {canAccessSector('riders') && (
          <TabsContent value="riders" className="space-y-6">
            <SovereignErrorBoundary>
              <RidersManagementPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 3. المالية والشحن */}
        {canAccessSector('wallet') && (
          <TabsContent value="wallet" className="space-y-6">
            <SovereignErrorBoundary>
              <WalletManagementTab />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 4. تسعير الساعة والمناطق */}
        {canAccessSector('hourly_rates') && (
          <TabsContent value="hourly_rates" className="space-y-6">
            <SovereignErrorBoundary>
              <HourlyRatesManagementPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 5. الإعلانات */}
        {isGeneral && (
          <TabsContent value="ads" className="space-y-6">
            <SovereignErrorBoundary>
              <PlatformAdsAdminPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* قطاع الروابط والانتشار الإعلاني */}
        {isGeneral && (
          <TabsContent value="links_sector" className="space-y-6">
            <SovereignErrorBoundary>
              <LinksSectorAdminPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 6. المناديب */}
        {canAccessSector('delegates') && (
          <TabsContent value="delegates" className="space-y-6">
            <SovereignErrorBoundary>
              <FinancialDelegatesPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 7. المشرفين */}
        {canAccessSector('admins') && (
          <TabsContent value="admins" className="space-y-6">
            <SovereignErrorBoundary>
              <AdminsManagementPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 8. مجموعات واتساب */}
        {canAccessSector('whatsapp_groups') && (
          <TabsContent value="whatsapp_groups" className="space-y-6">
            <SovereignErrorBoundary>
              <WhatsappGroupsPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}

        {/* 9. الأسئلة السريعة للمستخدم */}
        {(isGeneral || canAccessSector('riders')) && (
          <TabsContent value="quick_faq" className="space-y-6">
            <SovereignErrorBoundary>
              <QuickFaqAdminPanel />
            </SovereignErrorBoundary>
          </TabsContent>
        )}
      </Tabs>
      </div>
    </AdminPermissionsProvider>
  );
}

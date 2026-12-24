'use client';

import { useState, useEffect, useCallback } from 'react';
import { ALL_SECTOR_IDS, UNRESTRICTED_GEO_SCOPE } from '@/features/admin/lib/admin-permissions';
import { useAdminSession } from '../context/admin-session-context';

const NO_ACCESS: string[] = [];

/**
 * What the current admin may see. Everything comes from the server-confirmed session;
 * without one, nothing is allowed.
 */
export function useAdminViewPermissions() {
  const session = useAdminSession();
  const isGeneral = session?.rank === 'GENERAL_ADMIN';
  const callerAllowedSectors = session?.allowedSectors ?? NO_ACCESS;
  const callerAllowedPermissions = session?.allowedPermissions ?? NO_ACCESS;
  const callerGeoScope = session?.geoScope ?? UNRESTRICTED_GEO_SCOPE;
  const permissionsLoaded = session !== null;

  const canAccessSector = useCallback(
    (sectorId: string) => isGeneral || callerAllowedSectors.includes(sectorId),
    [isGeneral, callerAllowedSectors]
  );

  const hasPermission = useCallback(
    (permId: string) => isGeneral || callerAllowedPermissions.includes(permId),
    [isGeneral, callerAllowedPermissions]
  );

  const [activeTab, setActiveTab] = useState<string>(
    () => ALL_SECTOR_IDS.find((id) => canAccessSector(id)) ?? 'captains'
  );

  useEffect(() => {
    const handleSwitch = (e: any) => {
      if (e.detail?.tab && canAccessSector(e.detail.tab)) {
        setActiveTab(e.detail.tab);
      }
    };
    window.addEventListener('admin-switch-tab', handleSwitch);
    return () => window.removeEventListener('admin-switch-tab', handleSwitch);
  }, [canAccessSector]);

  const totalVisibleTriggers = ALL_SECTOR_IDS.filter((id) => canAccessSector(id)).length + (isGeneral ? 2 : 0);

  return {
    isGeneral,
    canAccessSector,
    hasPermission,
    callerAllowedPermissions,
    callerGeoScope,
    activeTab,
    setActiveTab,
    totalVisibleTriggers,
    permissionsLoaded,
  };
}

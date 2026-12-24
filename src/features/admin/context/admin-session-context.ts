'use client';

import { createContext, useContext } from 'react';
import type { AdminGeoScope } from '@/features/admin/lib/admin-permissions';

/** The caller's admin rights as confirmed by GET /api/admin/session. */
export interface AdminSession {
  id: string;
  rank: 'GENERAL_ADMIN' | 'ASSISTANT_ADMIN';
  allowedSectors: string[];
  allowedPermissions: string[];
  geoScope: AdminGeoScope;
}

export const AdminSessionContext = createContext<AdminSession | null>(null);

/** Null outside AdminAccessGate, which callers must treat as "no rights". */
export function useAdminSession(): AdminSession | null {
  return useContext(AdminSessionContext);
}

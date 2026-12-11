import type {
  AdminWhatsAppGroupsResponse,
  CreateWhatsAppGroupPayload,
  ToggleWhatsAppGroupStatusPayload,
  UnlinkWhatsAppGroupOwnerPayload,
  UnlinkWhatsAppGroupOwnerResponse,
} from '@/features/whatsapp-groups/contract';
import { adminFetch } from './admin-api-client';

export const ADMIN_WHATSAPP_GROUPS_ENDPOINT = '/api/admin/whatsapp-groups';

export type AdminFetchLike = typeof adminFetch;

export interface CreateWhatsAppGroupResult {
  groupCode?: string;
  groupId?: string;
}

export class AdminWhatsAppGroupsApiError extends Error {
  errorCode?: string;
  constructor(message: string, errorCode?: string) {
    super(message);
    this.name = 'AdminWhatsAppGroupsApiError';
    this.errorCode = errorCode;
  }
}

export interface AdminWhatsAppGroupsGateway {
  fetchGroups: (fallbackError: string) => Promise<AdminWhatsAppGroupsResponse>;
  createGroup: (payload: CreateWhatsAppGroupPayload, fallbackError: string) => Promise<CreateWhatsAppGroupResult | void>;
  toggleStatus: (payload: ToggleWhatsAppGroupStatusPayload, fallbackError: string) => Promise<void>;
  unlinkOwner: (payload: UnlinkWhatsAppGroupOwnerPayload, fallbackError: string) => Promise<UnlinkWhatsAppGroupOwnerResponse>;
}

async function parseAdminJson<T extends { success?: boolean; error?: string; errorCode?: string }>(
  res: Response,
  fallbackError: string,
): Promise<T> {
  const data = (await res.json().catch(() => null)) as T | null;
  if (!res.ok || !data?.success) {
    throw new AdminWhatsAppGroupsApiError(data?.error || fallbackError, typeof data?.errorCode === 'string' ? data.errorCode : undefined);
  }
  return data;
}

export function createAdminWhatsAppGroupsGateway(
  fetcher: AdminFetchLike = adminFetch,
  endpoint: string = ADMIN_WHATSAPP_GROUPS_ENDPOINT,
): AdminWhatsAppGroupsGateway {
  return {
    async fetchGroups(fallbackError: string): Promise<AdminWhatsAppGroupsResponse> {
      const res = await fetcher(endpoint);
      return parseAdminJson<AdminWhatsAppGroupsResponse>(res, fallbackError);
    },
    async createGroup(payload: CreateWhatsAppGroupPayload, fallbackError: string): Promise<CreateWhatsAppGroupResult> {
      const res = await fetcher(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await parseAdminJson<{ success?: boolean; error?: string; errorCode?: string; group?: { groupCode?: string; id?: string } }>(res, fallbackError);
      return {
        groupCode: typeof data.group?.groupCode === 'string' ? data.group.groupCode : undefined,
        groupId: typeof data.group?.id === 'string' ? data.group.id : undefined,
      };
    },
    async toggleStatus(payload: ToggleWhatsAppGroupStatusPayload, fallbackError: string): Promise<void> {
      const res = await fetcher(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await parseAdminJson<{ success?: boolean; error?: string; errorCode?: string }>(res, fallbackError);
    },
    async unlinkOwner(payload: UnlinkWhatsAppGroupOwnerPayload, fallbackError: string): Promise<UnlinkWhatsAppGroupOwnerResponse> {
      const res = await fetcher(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: payload.id, action: 'UNLINK_OWNER' }),
      });
      return parseAdminJson<UnlinkWhatsAppGroupOwnerResponse>(res, fallbackError);
    },
  };
}

export const defaultAdminWhatsAppGroupsGateway: AdminWhatsAppGroupsGateway =
  createAdminWhatsAppGroupsGateway();

export function fetchAdminWhatsAppGroups(fallbackError: string): Promise<AdminWhatsAppGroupsResponse> {
  return defaultAdminWhatsAppGroupsGateway.fetchGroups(fallbackError);
}

export function createAdminWhatsAppGroup(
  payload: CreateWhatsAppGroupPayload,
  fallbackError: string,
): Promise<CreateWhatsAppGroupResult | void> {
  return defaultAdminWhatsAppGroupsGateway.createGroup(payload, fallbackError);
}

export function toggleAdminWhatsAppGroupStatus(
  payload: ToggleWhatsAppGroupStatusPayload,
  fallbackError: string,
): Promise<void> {
  return defaultAdminWhatsAppGroupsGateway.toggleStatus(payload, fallbackError);
}

export function unlinkAdminWhatsAppGroupOwner(
  payload: UnlinkWhatsAppGroupOwnerPayload,
  fallbackError: string,
): Promise<UnlinkWhatsAppGroupOwnerResponse> {
  return defaultAdminWhatsAppGroupsGateway.unlinkOwner(payload, fallbackError);
}

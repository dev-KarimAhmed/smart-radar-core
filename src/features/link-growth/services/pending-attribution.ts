import type { PendingAttributionInput, PendingAttributionRecord } from '../types';
import { resolveLinkGrowthEdgeType, sanitizeLinkCode } from './link-gateway';

/** Null when the code is unusable or the account is inviting itself. */
export function createPendingAttributionRecord(input: PendingAttributionInput): PendingAttributionRecord | null {
  const rawLinkCode = sanitizeLinkCode(input.rawLinkCode);
  if (!rawLinkCode || !input.inviterUserId || input.inviterUserId === input.inviteeUserId) return null;
  return {
    ...input,
    rawLinkCode,
    edgeType: resolveLinkGrowthEdgeType(input.inviterRole, input.inviteeRole),
    status: 'PENDING_VERIFICATION',
    conflictInviterUserId: null,
  };
}

/** Moves a pending record once. CONFIRMED, CONFLICT and EXPIRED are final. */
export function evaluatePendingAttributionTransition({
  record,
  existingInviterUserId,
  nowIso,
}: {
  record: PendingAttributionRecord;
  existingInviterUserId: string | null;
  nowIso: string;
}): PendingAttributionRecord {
  if (record.status !== 'PENDING_VERIFICATION') return record;
  if (Date.parse(nowIso) > Date.parse(record.expiresAtIso)) return { ...record, status: 'EXPIRED' };
  if (existingInviterUserId && existingInviterUserId !== record.inviterUserId) {
    return { ...record, status: 'CONFLICT', conflictInviterUserId: existingInviterUserId };
  }
  return { ...record, status: 'CONFIRMED' };
}

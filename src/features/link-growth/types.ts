import type { LgDeferredPolicyKey } from './constants';

export type LinkGrowthRole = 'CAPTAIN' | 'RIDER';
export type LinkGrowthEdgeType = 'CAPTAIN_TO_CAPTAIN' | 'CAPTAIN_TO_RIDER';

export type LinkGrowthDestination =
  | { active: true; reason: null; destinationPath: string }
  | { active: false; reason: 'feature_flag_disabled' | 'invalid_link_code'; destinationPath: null };

export type PendingAttributionStatus = 'PENDING_VERIFICATION' | 'CONFIRMED' | 'CONFLICT' | 'EXPIRED';

export interface PendingAttributionInput {
  id: string;
  rawLinkCode: string;
  inviterUserId: string;
  inviterRole: 'CAPTAIN';
  inviteeUserId: string;
  inviteeRole: LinkGrowthRole;
  createdAtIso: string;
  expiresAtIso: string;
}

export interface PendingAttributionRecord extends PendingAttributionInput {
  edgeType: LinkGrowthEdgeType;
  status: PendingAttributionStatus;
  conflictInviterUserId: string | null;
}

/** A business decision that is still open. Its value stays null until the leadership sets it. */
export interface DeferredPolicySlot {
  key: LgDeferredPolicyKey;
  status: 'DEFERRED_CONFIG';
  value: null;
}

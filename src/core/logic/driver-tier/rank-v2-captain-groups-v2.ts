// V2.43 Isolated Pure Engine: 2-Layer Captain Advertising Groups (WHITE/GREEN + Blue Join),
// Independent 1:1 Automatic Group Ad Wallet (>= 2 Same-District Members, Rank-Independent / Zero Admin Quota,
// Home-District Only, Graceful Runout), Zero-PII Deduplicated Group Advertising Audience, & Atomic 4-Stage Exposure Cap.
// ZERO_FIREBASE_POLICY_LOCKED | LAW (99) | FLAG OFF BY DEFAULT | <= 250 LINES
import { hasGroupHierarchyCycle, hasMutualBlockedPair } from './rank-v2-captain-peer-guards';
import type { SlidingGroupMemberNode } from './rank-v2-captain-peer-linking';

export const CAPTAIN_GROUP_MAX_LAYERS_V2 = 2 as const;
export const CAPTAIN_GROUP_MEMBER_CAP_V2: number | null = null; // Unbounded per High Command decision
export const CAPTAIN_GROUP_WALLET_MIN_MEMBERS = 2 as const;

export type CaptainGroupLayerType = 'SELF' | 'WHITE' | 'GREEN';
export type CaptainRankTierOrUnranked = 'UNRANKED' | 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM' | 'DIAMOND';
export type AdMeasurementStage = 'SENT' | 'DELIVERED' | 'IMPRESSION' | 'EXPOSURE';

export const CAPTAIN_GROUPS_V2_INVARIANTS = {
  featureEnabledByDefault: false,
  maxLayers: 2,
  memberCap: null,
  blueJoinRequiresFounder: false,
  anyActiveMemberCanApproveBlueJoin: true,
  groupWalletMinMembers: 2,
  groupWalletCapacityPerMember: 1,
  groupWalletIndependentPerGroup: true,
  groupWalletRankIndependent: true,
  groupWalletAdminQuotaIntervention: false,
  groupWalletGeoScope: 'HOME_DISTRICT_ONLY',
  groupWalletGracefulRunoutOnShrink: true,
  corporateWalletSeparated: true,
  optOutBlocksRiderPhones: false,
  transientRidersIncludedInAudience: false,
} as const;
export type CaptainGroupsV2Invariants = typeof CAPTAIN_GROUPS_V2_INVARIANTS;

export interface TwoLayerGroupMember {
  captainId: string;
  displayName: string;
  serialId: string;
  layerType: CaptainGroupLayerType;
  relativeLayer: 1 | 2;
}

export interface TwoLayerGroupSnapshot {
  enabled: boolean;
  consentRequired: boolean;
  maxLayers: 2;
  memberCap: null;
  whiteLayer: TwoLayerGroupMember[];
  greenLayer: TwoLayerGroupMember[];
  allMembers: TwoLayerGroupMember[];
}

export interface RestrictedAccountLookup {
  restrictedCaptainIds?: ReadonlySet<string>;
  blockedPairs?: ReadonlyArray<readonly [string, string]>;
}


/**
 * Selects strictly 2 direct layers: WHITE (direct upward parent) and GREEN (direct invitees/members).
 * Unbounded member count, zero 3rd-layer (grandparent/grandchildren) exposure, zero phone numbers.
 */
export function selectTwoLayerCaptainGroup(
  viewerCaptainId: string,
  nodes: SlidingGroupMemberNode[],
  options: { enabled?: boolean } & RestrictedAccountLookup = {},
): TwoLayerGroupSnapshot {
  const empty: TwoLayerGroupSnapshot = { enabled: options.enabled === true, consentRequired: true, maxLayers: 2, memberCap: null, whiteLayer: [], greenLayer: [], allMembers: [] };
  if (options.enabled !== true || options.restrictedCaptainIds?.has(viewerCaptainId)) return empty;
  const viewer = nodes.find((n) => n.captainId === viewerCaptainId && n.status === 'ACTIVE' && Boolean(n.consentRecordId));
  if (!viewer) return empty;
  const whiteLayer: TwoLayerGroupMember[] = [];
  const greenLayer: TwoLayerGroupMember[] = [];
  const selfEntry: TwoLayerGroupMember = { captainId: viewer.captainId, displayName: viewer.displayName, serialId: viewer.serialId, layerType: 'SELF', relativeLayer: 1 };
  for (const node of nodes) {
    if (node.status !== 'ACTIVE' || !node.consentRecordId || node.captainId === viewerCaptainId) continue;
    if (options.restrictedCaptainIds?.has(node.captainId) || hasMutualBlockedPair(viewerCaptainId, node.captainId, options.blockedPairs)) continue;
    if (viewer.parentCaptainId && node.captainId === viewer.parentCaptainId) {
      whiteLayer.push({ captainId: node.captainId, displayName: node.displayName, serialId: node.serialId, layerType: 'WHITE', relativeLayer: 1 });
    } else if (node.parentCaptainId === viewerCaptainId) {
      greenLayer.push({ captainId: node.captainId, displayName: node.displayName, serialId: node.serialId, layerType: 'GREEN', relativeLayer: 2 });
    }
  }
  greenLayer.sort((a, b) => a.serialId.localeCompare(b.serialId));
  return { enabled: true, consentRequired: false, maxLayers: 2, memberCap: null, whiteLayer, greenLayer, allMembers: [selfEntry, ...whiteLayer, ...greenLayer] };
}

export interface BlueJoinReviewInput extends RestrictedAccountLookup {
  enabled?: boolean;
  requesterCaptainId: string;
  reviewerCaptainId: string;
  groupAnchorCaptainId: string;
  approve: boolean;
  nodes: SlidingGroupMemberNode[];
}

export interface BlueJoinReviewResult {
  allowed: boolean;
  status: 'FEATURE_DISABLED' | 'ACCOUNT_RESTRICTED' | 'SELF_REVIEW_BLOCKED' | 'NOT_ACTIVE_GROUP_MEMBER' | 'USER_BLOCK_ACTIVE' | 'CYCLE_BLOCKED' | 'REJECTED' | 'APPROVED';
  requiresFounder: false;
  penaltyApplied: 0;
}

/**
 * Evaluates Blue Join approval/rejection by ANY active member of the group (ZERO founder gate),
 * guarded by V2.40 ban/suspend checks, bidirectional blocks, and full recursive cycle detection.
 */
export function evaluateBlueGroupJoinReview(params: BlueJoinReviewInput): BlueJoinReviewResult {
  const base = { requiresFounder: false as const, penaltyApplied: 0 as const };
  if (params.enabled !== true) return { ...base, allowed: false, status: 'FEATURE_DISABLED' };
  if (params.requesterCaptainId === params.reviewerCaptainId) return { ...base, allowed: false, status: 'SELF_REVIEW_BLOCKED' };
  if (params.restrictedCaptainIds?.has(params.reviewerCaptainId)) return { ...base, allowed: false, status: 'ACCOUNT_RESTRICTED' };

  const reviewerNode = params.nodes.find((n) => n.captainId === params.reviewerCaptainId && n.status === 'ACTIVE' && Boolean(n.consentRecordId));
  const isActiveGroupMember = Boolean(
    reviewerNode && (reviewerNode.captainId === params.groupAnchorCaptainId || reviewerNode.parentCaptainId === params.groupAnchorCaptainId),
  );
  if (!isActiveGroupMember) return { ...base, allowed: false, status: 'NOT_ACTIVE_GROUP_MEMBER' };
  if (!params.approve) return { ...base, allowed: true, status: 'REJECTED' };

  if (params.restrictedCaptainIds?.has(params.requesterCaptainId) || params.restrictedCaptainIds?.has(params.groupAnchorCaptainId)) {
    return { ...base, allowed: false, status: 'ACCOUNT_RESTRICTED' };
  }
  if (
    hasMutualBlockedPair(params.requesterCaptainId, params.reviewerCaptainId, params.blockedPairs) ||
    hasMutualBlockedPair(params.requesterCaptainId, params.groupAnchorCaptainId, params.blockedPairs)
  ) {
    return { ...base, allowed: false, status: 'USER_BLOCK_ACTIVE' };
  }
  if (hasGroupHierarchyCycle(params.requesterCaptainId, params.groupAnchorCaptainId, params.nodes)) {
    return { ...base, allowed: false, status: 'CYCLE_BLOCKED' };
  }
  return { ...base, allowed: true, status: 'APPROVED' };
}

export interface GroupWalletMemberRecord {
  captainId: string;
  districtId: number | null;
  tier?: CaptainRankTierOrUnranked;
  status: 'ACTIVE' | 'PENDING_CONSENT' | 'LEFT' | 'SWITCHED';
  consentRecordId?: string | null;
  isRestricted?: boolean;
}

export interface GroupWalletCapacityEvaluationInput {
  enabled?: boolean;
  viewerCaptainId?: string;
  viewerDistrictId: number | null;
  groupMembers: ReadonlyArray<GroupWalletMemberRecord>;
  blockedPairs?: ReadonlyArray<readonly [string, string]>;
  activeGroupCampaignsCount: number;
  campaignIsLiveActive?: boolean;
  optIn: boolean;
}

export interface GroupWalletCapacityEvaluationResult {
  allowed: boolean;
  reason: 'FEATURE_DISABLED' | 'OPTED_OUT_CLEANLY' | 'HOME_DISTRICT_REQUIRED' | 'CAMPAIGN_NOT_LIVE_ACTIVE' | 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED' | 'GROUP_WALLET_CAPACITY_REACHED' | 'OPTED_IN';
  sameDistrictEligibleMembers: number;
  walletCapacity: number;
  walletActive: boolean;
  gracefulRunoutOnly: boolean;
  walletScope: 'HOME_DISTRICT_ONLY';
  rankIndependent: true;
  deductsCorporateWallet: false;
  blocksRiderPhones: false;
  penaltyApplied: 0;
}

export function evaluateGroupAutoWalletCapacity(params: GroupWalletCapacityEvaluationInput): GroupWalletCapacityEvaluationResult {
  const base = { walletScope: 'HOME_DISTRICT_ONLY' as const, rankIndependent: true as const, deductsCorporateWallet: false as const, blocksRiderPhones: false as const, penaltyApplied: 0 as const };
  const zero = { ...base, sameDistrictEligibleMembers: 0, walletCapacity: 0, walletActive: false, gracefulRunoutOnly: false };
  if (params.enabled !== true) return { ...zero, allowed: false, reason: 'FEATURE_DISABLED' };
  if (!params.optIn) return { ...zero, allowed: true, reason: 'OPTED_OUT_CLEANLY' };
  if (params.viewerDistrictId == null) return { ...zero, allowed: false, reason: 'HOME_DISTRICT_REQUIRED' };
  if (params.campaignIsLiveActive === false) return { ...zero, allowed: false, reason: 'CAMPAIGN_NOT_LIVE_ACTIVE' };
  const eligibleIds = new Set<string>();
  for (const m of params.groupMembers) {
    const blocked = params.viewerCaptainId ? hasMutualBlockedPair(params.viewerCaptainId, m.captainId, params.blockedPairs) : false;
    if (m.status === 'ACTIVE' && Boolean(m.consentRecordId) && !m.isRestricted && !blocked && m.districtId === params.viewerDistrictId) eligibleIds.add(m.captainId);
  }
  const count = eligibleIds.size;
  const walletActive = count >= CAPTAIN_GROUP_WALLET_MIN_MEMBERS;
  const walletCapacity = walletActive ? count : 0;
  const gracefulRunoutOnly = params.activeGroupCampaignsCount > walletCapacity;
  if (!walletActive) return { ...base, allowed: false, reason: 'MIN_TWO_SAME_DISTRICT_MEMBERS_REQUIRED', sameDistrictEligibleMembers: count, walletCapacity: 0, walletActive: false, gracefulRunoutOnly };
  if (params.activeGroupCampaignsCount >= walletCapacity) return { ...base, allowed: false, reason: 'GROUP_WALLET_CAPACITY_REACHED', sameDistrictEligibleMembers: count, walletCapacity, walletActive: true, gracefulRunoutOnly };
  return { ...base, allowed: true, reason: 'OPTED_IN', sameDistrictEligibleMembers: count, walletCapacity, walletActive: true, gracefulRunoutOnly: false };
}

export interface GroupAdvertisingAudienceEdge {
  captainId: string;
  riderId: string;
  source: 'ACTIVE_INVITE_LINK' | 'GREEN_HEART_FAVORITE' | 'TRANSIENT_TRIP';
  districtId?: number | null;
}

export function computeDeduplicatedGroupAdvertisingAudience(params: {
  sameDistrictGroupCaptainIds: ReadonlySet<string>;
  edges: ReadonlyArray<GroupAdvertisingAudienceEdge>;
  homeDistrictId: number;
}): { uniqueAdvertisingRiders: number; walletScope: 'HOME_DISTRICT_ONLY'; containsPii: false; transientExcluded: true } {
  const uniqueRiders = new Set<string>();
  for (const edge of params.edges) {
    if (edge.source === 'TRANSIENT_TRIP') continue;
    if (!params.sameDistrictGroupCaptainIds.has(edge.captainId)) continue;
    if (edge.districtId !== params.homeDistrictId) continue;
    uniqueRiders.add(edge.riderId);
  }
  return { uniqueAdvertisingRiders: uniqueRiders.size, walletScope: 'HOME_DISTRICT_ONLY', containsPii: false, transientExcluded: true };
}

export function evaluateAtomicExposureCap(params: {
  atomicKey: string;
  stage: AdMeasurementStage;
  alreadyRecordedKeysInWindow: ReadonlySet<string>;
  exposuresLastHour: number;
  exposuresLastDay: number;
  maxPerHour: number;
  maxPerDay: number;
}): { accepted: boolean; duplicate: boolean; capped: boolean; reason: 'ACCEPTED' | 'DUPLICATE_ATOMIC_KEY' | 'HOURLY_CAP_REACHED' | 'DAILY_CAP_REACHED' } {
  const compositeKey = `${params.atomicKey}::${params.stage}`;
  if (params.alreadyRecordedKeysInWindow.has(compositeKey)) {
    return { accepted: false, duplicate: true, capped: false, reason: 'DUPLICATE_ATOMIC_KEY' };
  }
  if (params.stage === 'EXPOSURE') {
    if (params.exposuresLastHour >= params.maxPerHour) return { accepted: false, duplicate: false, capped: true, reason: 'HOURLY_CAP_REACHED' };
    if (params.exposuresLastDay >= params.maxPerDay) return { accepted: false, duplicate: false, capped: true, reason: 'DAILY_CAP_REACHED' };
  }
  return { accepted: true, duplicate: false, capped: false, reason: 'ACCEPTED' };
}

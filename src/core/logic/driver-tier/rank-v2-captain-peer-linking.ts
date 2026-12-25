// V2.37 Isolated Pure Engine: Captain Peer Linking, Sliding 3-Layer Advertising Groups, & Legal Consent Gate
// ZERO_FIREBASE_POLICY_LOCKED | LAW (99) | FLAG OFF BY DEFAULT | <= 250 LINES
import { hasGroupHierarchyCycle, hasPeerBirthCycle } from './rank-v2-captain-peer-guards';

export const CAPTAIN_PEER_SLIDING_MAX_LAYERS = 3 as const;
export const CAPTAIN_PEER_BRONZE_MIN_VERIFIED_RIDERS = 5 as const;
export const CAPTAIN_PEER_BRONZE_MIN_REAL_TRIPS = 1 as const;
export const CAPTAIN_PEER_BRONZE_MIN_BAYESIAN_CREDIBILITY = 0.65 as const;

export type CaptainPeerQualificationStage = 'REGISTERED' | 'ACTIVE' | 'BRONZE_QUALIFIED';
export type CaptainGroupMembershipStatus = 'PENDING_CONSENT' | 'ACTIVE' | 'LEFT' | 'SWITCHED';
export type CaptainPeerLinkStatus =
  | 'FEATURE_DISABLED'
  | 'SELF_INVITE_BLOCKED'
  | 'ONE_TIME_BIRTH_LOCK_CONSUMED'
  | 'CYCLE_BLOCKED'
  | 'PENDING_GROUP_CONSENT';

export interface CaptainPeerPolicyInvariants {
  readonly featureEnabledByDefault: false;
  readonly maxSlidingLayers: 3;
  readonly unrestrictedInvitesForAllCaptains: true;
  readonly zeroFavoritesMutated: true;
  readonly zeroRankImpactOnFiveTiers: true;
  readonly zeroConsumptionLogic: true;
  readonly zeroPenaltyOnSwitchOrLeave: true;
  readonly zeroPhoneExposureInGroupList: true;
  readonly oneSidedImmediateConsent: true;
}

export const CAPTAIN_PEER_POLICY_INVARIANTS: CaptainPeerPolicyInvariants = {
  featureEnabledByDefault: false,
  maxSlidingLayers: 3,
  unrestrictedInvitesForAllCaptains: true,
  zeroFavoritesMutated: true,
  zeroRankImpactOnFiveTiers: true,
  zeroConsumptionLogic: true,
  zeroPenaltyOnSwitchOrLeave: true,
  zeroPhoneExposureInGroupList: true,
  oneSidedImmediateConsent: true,
};

export interface CaptainPeerBirthInput {
  enabled?: boolean;
  inviterCaptainId: string;
  inviterFullName: string;
  inviteeCaptainId: string;
  existingBirthInviterByCaptain: Record<string, string | undefined>;
}

export interface CaptainPeerBirthResult {
  allowed: boolean;
  status: CaptainPeerLinkStatus;
  maskedInviterLabel: string | null;
  writesToRiderFavorites: false;
  affectsFiveTierRanks: false;
  explanation: { ar: string; en: string };
}

export interface CaptainPeerQualificationInput {
  enabled?: boolean;
  isAccountVerified: boolean;
  verifiedRealRidersCount: number;
  completedOrAgreedRealTripsCount: number;
  bayesianAdCredibility: number;
  totalCredibilityRatingsCount: number;
}

export interface CaptainPeerQualificationResult {
  stage: CaptainPeerQualificationStage | 'FEATURE_DISABLED';
  countsAsActive: boolean;
  countsAsBronzeQualified: boolean;
  affectsInviterRank: false;
  explanation: { ar: string; en: string };
}

export interface SlidingGroupMemberNode {
  captainId: string;
  displayName: string;
  serialId: string;
  parentCaptainId: string | null;
  grandparentCaptainId: string | null;
  status: CaptainGroupMembershipStatus;
  consentRecordId: string | null;
}

export interface SlidingGroupVisibleMember {
  captainId: string;
  displayName: string;
  serialId: string;
  relativeLayer: 1 | 2 | 3;
}

export interface GroupJoinSwitchInput {
  enabled?: boolean;
  captainId: string;
  displayName: string;
  serialId: string;
  targetParentCaptainId: string | null;
  explicitConsentAccepted: boolean;
  existingNodes: SlidingGroupMemberNode[];
  deedId: string;
}

export interface GroupJoinSwitchResult {
  allowed: boolean;
  reason: 'FEATURE_DISABLED' | 'EXPLICIT_CONSENT_REQUIRED' | 'SELF_JOIN_BLOCKED' | 'CYCLE_BLOCKED' | 'CONSENTED_AND_ACTIVE';
  requiresInviterSecondApproval: false;
  penaltyApplied: 0;
  updatedNodes: SlidingGroupMemberNode[];
}

export function maskCaptainDisplayName(rawName: string): string {
  const clean = rawName.trim().replace(/\s+/g, ' ');
  if (!clean) return 'كابتن';
  const parts = clean.split(' ');
  const first = parts[0] ?? 'كابتن';
  const second = parts[1] ? `${parts[1].slice(0, 1)}.` : '';
  return second ? `${first} ${second}` : first;
}

export function evaluateCaptainPeerBirthLink(params: CaptainPeerBirthInput): CaptainPeerBirthResult {
  const base = { writesToRiderFavorites: false as const, affectsFiveTierRanks: false as const };
  if (params.enabled !== true) {
    return { ...base, allowed: false, status: 'FEATURE_DISABLED', maskedInviterLabel: null, explanation: { ar: 'محرك ربط الكباتن معزول ومغلق افتراضياً (Flag OFF).', en: 'Captain peer-linking engine is isolated and disabled by default (Flag OFF).' } };
  }
  const inviter = params.inviterCaptainId.trim();
  const invitee = params.inviteeCaptainId.trim();
  if (!inviter || !invitee || inviter === invitee) {
    return { ...base, allowed: false, status: 'SELF_INVITE_BLOCKED', maskedInviterLabel: null, explanation: { ar: 'لا يمكن للكابتن دعوة نفسه.', en: 'A captain cannot invite themselves.' } };
  }
  if (params.existingBirthInviterByCaptain[invitee]) {
    return { ...base, allowed: false, status: 'ONE_TIME_BIRTH_LOCK_CONSUMED', maskedInviterLabel: null, explanation: { ar: 'تم تسجيل رابط الدعوة لهذا الكابتن لمرة واحدة مسبقاً.', en: 'One-time birth invitation was already recorded for this captain.' } };
  }
  if (hasPeerBirthCycle(inviter, invitee, params.existingBirthInviterByCaptain)) {
    return { ...base, allowed: false, status: 'CYCLE_BLOCKED', maskedInviterLabel: null, explanation: { ar: 'يُحظر إنشاء دائرة دعوة مغلقة بين الكباتن.', en: 'Closed invitation cycles between captains are blocked.' } };
  }
  return {
    ...base,
    allowed: true,
    status: 'PENDING_GROUP_CONSENT',
    maskedInviterLabel: maskCaptainDisplayName(params.inviterFullName),
    explanation: {
      ar: 'تم توثيق سجل الدعوة المفصول للكابتن لمرة واحدة؛ بانتظار موافقته القانونية في «سجلاتي» لتفعيل عضوية المجموعة.',
      en: 'Separated one-time captain birth link recorded; pending legal consent in "My Records" to activate group membership.',
    },
  };
}

export function evaluateCaptainPeerQualification(params: CaptainPeerQualificationInput): CaptainPeerQualificationResult {
  if (params.enabled !== true) {
    return { stage: 'FEATURE_DISABLED', countsAsActive: false, countsAsBronzeQualified: false, affectsInviterRank: false, explanation: { ar: 'المحرك معزول ومغلق افتراضياً.', en: 'Engine is isolated and disabled by default.' } };
  }
  const stage1 = params.isAccountVerified && params.verifiedRealRidersCount >= 1;
  const credibilityShielded = params.totalCredibilityRatingsCount < 5 || params.bayesianAdCredibility >= CAPTAIN_PEER_BRONZE_MIN_BAYESIAN_CREDIBILITY;
  const stage2 = stage1 && params.verifiedRealRidersCount >= CAPTAIN_PEER_BRONZE_MIN_VERIFIED_RIDERS && params.completedOrAgreedRealTripsCount >= CAPTAIN_PEER_BRONZE_MIN_REAL_TRIPS && credibilityShielded;
  if (stage2) {
    return { stage: 'BRONZE_QUALIFIED', countsAsActive: true, countsAsBronzeQualified: true, affectsInviterRank: false, explanation: { ar: 'كابتن مؤهّل (مرحلة 2 — برونزي فعّال)؛ يُحتسب للانتشار فقط دون أثر على رتب الداعي.', en: 'Bronze-qualified captain (Stage 2); counts for reach metrics only with zero effect on inviter rank.' } };
  }
  if (stage1) {
    return { stage: 'ACTIVE', countsAsActive: true, countsAsBronzeQualified: false, affectsInviterRank: false, explanation: { ar: 'كابتن نشط (مرحلة 1 — موثّق ولديه راكب حقيقي واحد على الأقل).', en: 'Active captain (Stage 1 — verified with at least 1 real rider).' } };
  }
  return { stage: 'REGISTERED', countsAsActive: false, countsAsBronzeQualified: false, affectsInviterRank: false, explanation: { ar: 'كابتن مسجّل فقط ولم يحقق شروط التفعيل بعد.', en: 'Registered captain who has not yet reached Stage 1 activation.' } };
}

/**
 * Sliding 3-Layer Window (A -> B -> C):
 * Every consented captain sees their own sliding 3-layer group (self = Layer 1, direct children = Layer 2, grandchildren = Layer 3).
 * NO captain is ever restricted from inviting colleagues; layers slide automatically so Layer 2 becomes Layer 1 for its own group.
 * Strictly strips phone numbers — returns displayName + serialId ONLY.
 */
export function selectSliding3LayerGroup(viewerCaptainId: string, nodes: SlidingGroupMemberNode[]): SlidingGroupVisibleMember[] {
  const viewer = nodes.find((n) => n.captainId === viewerCaptainId && n.status === 'ACTIVE' && Boolean(n.consentRecordId));
  if (!viewer) return [];
  const visible: SlidingGroupVisibleMember[] = [];
  for (const node of nodes) {
    if (node.status !== 'ACTIVE' || !node.consentRecordId) continue;
    if (node.captainId === viewerCaptainId) {
      visible.push({ captainId: node.captainId, displayName: node.displayName, serialId: node.serialId, relativeLayer: 1 });
    } else if (node.parentCaptainId === viewerCaptainId) {
      visible.push({ captainId: node.captainId, displayName: node.displayName, serialId: node.serialId, relativeLayer: 2 });
    } else if (node.grandparentCaptainId === viewerCaptainId) {
      visible.push({ captainId: node.captainId, displayName: node.displayName, serialId: node.serialId, relativeLayer: 3 });
    }
  }
  return visible.sort((a, b) => a.relativeLayer - b.relativeLayer || a.serialId.localeCompare(b.serialId));
}

export function evaluateCaptainGroupConsentJoinOrSwitch(params: GroupJoinSwitchInput): GroupJoinSwitchResult {
  const base = { requiresInviterSecondApproval: false as const, penaltyApplied: 0 as const };
  if (params.enabled !== true) {
    return { ...base, allowed: false, reason: 'FEATURE_DISABLED', updatedNodes: params.existingNodes };
  }
  if (!params.explicitConsentAccepted || !params.deedId.trim()) {
    return { ...base, allowed: false, reason: 'EXPLICIT_CONSENT_REQUIRED', updatedNodes: params.existingNodes };
  }
  const targetParent = params.targetParentCaptainId ? params.targetParentCaptainId.trim() : null;
  if (targetParent === params.captainId) {
    return { ...base, allowed: false, reason: 'SELF_JOIN_BLOCKED', updatedNodes: params.existingNodes };
  }
  const parentNode = targetParent ? params.existingNodes.find((n) => n.captainId === targetParent && n.status === 'ACTIVE') ?? null : null;
  if (hasGroupHierarchyCycle(params.captainId, targetParent, params.existingNodes)) {
    return { ...base, allowed: false, reason: 'CYCLE_BLOCKED', updatedNodes: params.existingNodes };
  }
  const nextGrandparent = parentNode ? parentNode.parentCaptainId : null;
  const remaining = params.existingNodes.filter((n) => n.captainId !== params.captainId);
  // 1-Hop Atomic Grandparent Sync for direct children when a captain switches parent
  const synced = remaining.map((n) => (n.status === 'ACTIVE' && n.parentCaptainId === params.captainId ? { ...n, grandparentCaptainId: targetParent } : n));
  synced.push({
    captainId: params.captainId,
    displayName: params.displayName,
    serialId: params.serialId,
    parentCaptainId: targetParent,
    grandparentCaptainId: nextGrandparent,
    status: 'ACTIVE',
    consentRecordId: params.deedId.trim(),
  });
  return { ...base, allowed: true, reason: 'CONSENTED_AND_ACTIVE', updatedNodes: synced };
}

export interface GroupLeaveInput { enabled?: boolean; captainId: string; existingNodes: SlidingGroupMemberNode[]; deedId: string; }
export interface GroupLeaveResult {
  allowed: boolean;
  reason: 'FEATURE_DISABLED' | 'DEED_ID_REQUIRED' | 'NO_ACTIVE_MEMBERSHIP' | 'LEFT_CLEANLY';
  penaltyApplied: 0;
  preservesOneTimeBirthRecord: true;
  updatedNodes: SlidingGroupMemberNode[];
}
export function evaluateCaptainGroupLeave(params: GroupLeaveInput): GroupLeaveResult {
  const base = { penaltyApplied: 0 as const, preservesOneTimeBirthRecord: true as const };
  if (params.enabled !== true) return { ...base, allowed: false, reason: 'FEATURE_DISABLED', updatedNodes: params.existingNodes };
  if (!params.deedId.trim()) return { ...base, allowed: false, reason: 'DEED_ID_REQUIRED', updatedNodes: params.existingNodes };
  const target = params.existingNodes.find((n) => n.captainId === params.captainId && (n.status === 'ACTIVE' || n.status === 'PENDING_CONSENT'));
  if (!target) return { ...base, allowed: false, reason: 'NO_ACTIVE_MEMBERSHIP', updatedNodes: params.existingNodes };
  const updatedNodes = params.existingNodes.map((n): SlidingGroupMemberNode => {
    if (n.captainId === params.captainId) return { ...n, parentCaptainId: null, grandparentCaptainId: null, status: 'LEFT', consentRecordId: params.deedId.trim() };
    if (n.status === 'ACTIVE' && n.parentCaptainId === params.captainId) return { ...n, parentCaptainId: null, grandparentCaptainId: null };
    if (n.status === 'ACTIVE' && n.grandparentCaptainId === params.captainId) return { ...n, grandparentCaptainId: null };
    return n;
  });
  return { ...base, allowed: true, reason: 'LEFT_CLEANLY', updatedNodes };
}


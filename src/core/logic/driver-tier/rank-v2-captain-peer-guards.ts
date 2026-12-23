// V2.40 Isolated Pure Guards: Captain Peer Linking & Advertising Group Integrity
// Full N-hop cycle detection (with visited-set termination) + BANNED/SUSPENDED & user_blocks enforcement
// ZERO_FIREBASE_POLICY_LOCKED | LAW (99) | FLAG OFF BY DEFAULT | <= 250 LINES

export type CaptainAccountStatus = 'ACTIVE' | 'BANNED' | 'SUSPENDED' | string;

export interface CaptainPeerBlockPair {
  blockerId: string;
  blockedId: string;
}

export interface CaptainGroupAccessGuardInput {
  callerId: string;
  callerStatus?: CaptainAccountStatus | null;
  targetParentId?: string | null;
  targetParentStatus?: CaptainAccountStatus | null;
  blocks?: ReadonlyArray<CaptainPeerBlockPair>;
}

export type CaptainGroupAccessGuardResult =
  | { allowed: true }
  | {
      allowed: false;
      error: 'account_restricted' | 'captain_account_restricted' | 'user_block_active';
    };

export const CAPTAIN_PEER_CYCLE_MAX_TRAVERSAL_DEPTH = 256 as const;

export function isCaptainStatusRestricted(status?: CaptainAccountStatus | null): boolean {
  const normalized = typeof status === 'string' ? status.trim().toUpperCase() : 'ACTIVE';
  return normalized === 'BANNED' || normalized === 'SUSPENDED';
}

export function hasMutualCaptainBlock(
  captainA: string,
  captainB: string,
  blocks?: ReadonlyArray<CaptainPeerBlockPair>,
): boolean {
  if (!captainA || !captainB || !blocks || blocks.length === 0) return false;
  return blocks.some(
    (b) =>
      (b.blockerId === captainA && b.blockedId === captainB) ||
      (b.blockerId === captainB && b.blockedId === captainA),
  );
}

/** SSOT tuple-pair mutual block helper shared across Captain Group engines (Protocol 16 DRY). */
export function hasMutualBlockedPair(
  captainA: string,
  captainB: string,
  pairs?: ReadonlyArray<readonly [string, string]>,
): boolean {
  if (!captainA || !captainB || !pairs || pairs.length === 0) return false;
  return pairs.some(([x, y]) => (x === captainA && y === captainB) || (x === captainB && y === captainA));
}

/**
 * Mirrors Migration #12 access checks for accept_captain_group_invitation() & get_my_captain_advertising_group():
 * rejects BANNED/SUSPENDED callers, BANNED/SUSPENDED parent captains, and bidirectional user_blocks.
 */
export function checkCaptainGroupAccessGuard(
  params: CaptainGroupAccessGuardInput,
): CaptainGroupAccessGuardResult {
  if (isCaptainStatusRestricted(params.callerStatus)) {
    return { allowed: false, error: 'account_restricted' };
  }
  const parentId = params.targetParentId?.trim() || null;
  if (parentId) {
    if (isCaptainStatusRestricted(params.targetParentStatus)) {
      return { allowed: false, error: 'captain_account_restricted' };
    }
    if (hasMutualCaptainBlock(params.callerId, parentId, params.blocks)) {
      return { allowed: false, error: 'user_block_active' };
    }
  }
  return { allowed: true };
}

/**
 * Full N-hop cycle detector for Captain-to-Captain birth invitations (`A -> B -> C -> D -> E -> A`).
 * Uses a visited set and depth ceiling to guarantee O(N) termination even on corrupted graphs.
 */
export function hasPeerBirthCycle(
  inviterCaptainId: string,
  inviteeCaptainId: string,
  existingBirthInviterByCaptain: Record<string, string | undefined>,
  maxDepth: number = CAPTAIN_PEER_CYCLE_MAX_TRAVERSAL_DEPTH,
): boolean {
  const inviter = inviterCaptainId.trim();
  const invitee = inviteeCaptainId.trim();
  if (!inviter || !invitee) return false;
  if (inviter === invitee) return true;

  const visited = new Set<string>([inviter]);
  let cursor: string | undefined = inviter;

  for (let depth = 0; depth < maxDepth; depth += 1) {
    const up: string | undefined = cursor ? existingBirthInviterByCaptain[cursor] : undefined;
    if (!up) return false;
    if (up === invitee) return true;
    if (visited.has(up)) return false;
    visited.add(up);
    cursor = up;
  }
  return false;
}

/**
 * Full N-hop cycle detector for Captain Advertising Group joins/switches (`A -> B -> C -> D` then `A` under `D`).
 * Walks ACTIVE parent links upward from `targetParentCaptainId` with visited-set termination.
 */
export function hasGroupHierarchyCycle(
  captainId: string,
  targetParentCaptainId: string | null,
  nodes: ReadonlyArray<{ captainId: string; parentCaptainId: string | null; status: string }>,
  maxDepth: number = CAPTAIN_PEER_CYCLE_MAX_TRAVERSAL_DEPTH,
): boolean {
  const caller = captainId.trim();
  const parent = targetParentCaptainId?.trim() || null;
  if (!caller || !parent) return false;
  if (caller === parent) return true;

  const activeParentByCaptain = new Map<string, string | null>();
  for (const node of nodes) {
    if (node.status === 'ACTIVE') {
      activeParentByCaptain.set(node.captainId, node.parentCaptainId);
    }
  }

  const visited = new Set<string>([parent]);
  let cursor: string | null = parent;

  for (let depth = 0; depth < maxDepth; depth += 1) {
    const up: string | null = cursor ? activeParentByCaptain.get(cursor) ?? null : null;
    if (!up) return false;
    if (up === caller) return true;
    if (visited.has(up)) return false;
    visited.add(up);
    cursor = up;
  }
  return false;
}

/**
 * Filters active sliding 3-layer group members to exclude BANNED/SUSPENDED or mutually blocked captains.
 * Returns empty array immediately if the viewer captain themselves is BANNED or SUSPENDED.
 */
export function filterEligibleSlidingGroupMembers<
  T extends { captainId: string; accountStatus?: CaptainAccountStatus | null },
>(
  viewerCaptainId: string,
  viewerStatus: CaptainAccountStatus | null | undefined,
  members: ReadonlyArray<T>,
  blocks?: ReadonlyArray<CaptainPeerBlockPair>,
): T[] {
  if (isCaptainStatusRestricted(viewerStatus)) return [];
  return members.filter(
    (m) =>
      !isCaptainStatusRestricted(m.accountStatus) &&
      !hasMutualCaptainBlock(viewerCaptainId, m.captainId, blocks),
  );
}

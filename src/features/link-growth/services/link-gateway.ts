import { LG_DEFERRED_POLICY_KEYS, isLinkGrowthSectorEnabled } from '../constants';
import type { DeferredPolicySlot, LinkGrowthDestination, LinkGrowthEdgeType, LinkGrowthRole } from '../types';

const LINK_CODE = /^[A-Za-z0-9_-]{1,64}$/;

/** Trims a link code and refuses anything that is not a plain identifier. */
export function sanitizeLinkCode(rawCode: string | null | undefined): string | null {
  const code = (rawCode ?? '').trim();
  return LINK_CODE.test(code) ? code : null;
}

export function resolveLinkGrowthEdgeType(_inviterRole: 'CAPTAIN', inviteeRole: LinkGrowthRole): LinkGrowthEdgeType {
  return inviteeRole === 'CAPTAIN' ? 'CAPTAIN_TO_CAPTAIN' : 'CAPTAIN_TO_RIDER';
}

/** Where an invite link opens. A captain invite goes to the captain form, never to the rider one. */
export function resolveLinkGrowthDestination({
  rawCode,
  targetRole,
  enabled = isLinkGrowthSectorEnabled(),
}: {
  rawCode: string | null | undefined;
  targetRole: LinkGrowthRole;
  enabled?: boolean;
}): LinkGrowthDestination {
  if (!enabled) return { active: false, reason: 'feature_flag_disabled', destinationPath: null };
  const code = sanitizeLinkCode(rawCode);
  if (!code) return { active: false, reason: 'invalid_link_code', destinationPath: null };
  const page = targetRole === 'CAPTAIN' ? 'captain' : 'rider';
  return { active: true, reason: null, destinationPath: `/register/${page}?lg=${code}` };
}

export function createDeferredPolicySnapshot(): DeferredPolicySlot[] {
  return LG_DEFERRED_POLICY_KEYS.map((key) => ({ key, status: 'DEFERRED_CONFIG', value: null }));
}

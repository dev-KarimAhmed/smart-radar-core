// الواجهة العامة لقطاع الروابط والانتشار الإعلاني. Other features import only from here.
export {
  buildLinksInviteUrl,
  clearPendingLinksInvite,
  getPendingLinksInvite,
  isValidLinksInviteToken,
  readLinksInviteFromUrl,
  storePendingLinksInvite,
} from './services/links-invite-storage';
export type { LinksInviteKind } from './services/links-invite-storage';
export {
  claimLinksInvite,
  claimLinksPendingAttribution,
  getMyLinksNetwork,
  getOrCreateLinksInviteLink,
  isLinksSectorEnabled,
  revokeLinksInviteLink,
} from './services/links-api';
export type { LinksInviteLink, LinksMyNetwork, LinksGroupMember } from './services/links-api';
// UI lives in './components/contract' so sign-up code can use these helpers without loading React/auth.

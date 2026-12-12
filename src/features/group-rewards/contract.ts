// Client-safe public surface of the group-rewards feature. Server handlers live in
// ./services/group-link-rewards.server.ts and are imported directly by the API route.
export type {
  GroupLinkCaptainDefault,
  GroupLinkRewardCurrency,
  GroupLinkRewardRow,
  GroupLinkRewardsResponse,
  MyGroupLinkItem,
  MyGroupLinksResponse,
  SetGroupLinkRewardRatePayload,
} from './types';
export {
  MAX_REWARD_HOUR_RATE,
  computeRewardDue,
  consumedMinutesToHours,
  formatRewardNumber,
  parseRewardHourRate,
} from './reward-math';

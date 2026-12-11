import {
  handleGetGroupLinkRewards,
  handlePatchGroupLinkRewardRate,
} from '@/features/group-rewards/services/group-link-rewards.server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return handleGetGroupLinkRewards(req);
}

export async function PATCH(req: Request) {
  return handlePatchGroupLinkRewardRate(req);
}

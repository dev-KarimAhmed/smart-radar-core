import { handleGetMyGroupLinks } from '@/features/group-rewards/services/captain-group-links.server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return handleGetMyGroupLinks(req);
}

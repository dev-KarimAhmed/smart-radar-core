import {
  handleGetAdminWhatsAppGroups,
  handlePatchAdminWhatsAppGroups,
  handlePostAdminWhatsAppGroups,
} from '@/features/whatsapp-groups/services/admin-whatsapp-groups.server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return handleGetAdminWhatsAppGroups(req);
}

export async function POST(req: Request) {
  return handlePostAdminWhatsAppGroups(req);
}

export async function PATCH(req: Request) {
  return handlePatchAdminWhatsAppGroups(req);
}

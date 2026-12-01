import { NextResponse } from 'next/server';
import { listQuickFaqItems } from '@/features/quick-faq/services/quick-faq-store.server';
import type { QuickFaqRole, QuickFaqScope } from '@/features/quick-faq/types';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const roleParam = searchParams.get('role');
    const scopeParam = searchParams.get('scope');

    const role: QuickFaqRole = roleParam === 'captain' ? 'captain' : 'rider';
    const scope: QuickFaqScope | undefined =
      scopeParam === 'general' || scopeParam === 'role_specific' ? scopeParam : undefined;

    const items = await listQuickFaqItems({
      role,
      scope,
      includeInactive: false,
    });

    return NextResponse.json({ success: true, items });
  } catch (error) {
    console.error('[GET /api/quick-faq Error]:', error);
    return NextResponse.json({ success: false, items: [] }, { status: 500 });
  }
}

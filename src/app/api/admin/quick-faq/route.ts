import { NextResponse } from 'next/server';
import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import {
  createQuickFaqItem,
  deleteQuickFaqItem,
  listQuickFaqItems,
  updateQuickFaqItem,
} from '@/features/quick-faq/services/quick-faq-store.server';
import type { QuickFaqRole, QuickFaqScope } from '@/features/quick-faq/types';

export const dynamic = 'force-dynamic';

async function requireAdminCaller(req: Request) {
  const verified = await verifyAdminCaller(req);
  if (verified) return verified;

  if (process.env.NODE_ENV !== 'production') {
    const adminId = (req.headers.get('x-admin-id') || '').trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(adminId);
    if (isUuid) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', adminId)
        .maybeSingle();
      if (profile && String(profile.role || '').toUpperCase() === 'ADMIN') {
        return profile;
      }
    }
  }

  return null;
}

export async function GET(req: Request) {
  const caller = await requireAdminCaller(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const roleParam = searchParams.get('role');
  const scopeParam = searchParams.get('scope');

  const role: QuickFaqRole | undefined =
    roleParam === 'rider' || roleParam === 'captain' ? roleParam : undefined;
  const scope: QuickFaqScope | undefined =
    scopeParam === 'general' || scopeParam === 'role_specific' ? scopeParam : undefined;

  const items = await listQuickFaqItems({ role, scope, includeInactive: true });
  return NextResponse.json({ success: true, items });
}

export async function POST(req: Request) {
  const caller = await requireAdminCaller(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const questionAr = String(body?.questionAr || '').trim();
  const answerAr = String(body?.answerAr || '').trim();
  if (!questionAr || !answerAr) {
    return NextResponse.json(
      { success: false, error: 'Question and answer in Arabic are required.' },
      { status: 400 },
    );
  }

  const item = await createQuickFaqItem({
    role: body?.role === 'captain' ? 'captain' : 'rider',
    scope: body?.scope === 'role_specific' ? 'role_specific' : 'general',
    questionAr,
    answerAr,
    questionEn: String(body?.questionEn || ''),
    answerEn: String(body?.answerEn || ''),
    sortOrder: Number(body?.sortOrder) || 0,
    isActive: body?.isActive !== false,
  });

  return NextResponse.json({ success: true, item }, { status: 201 });
}

export async function PATCH(req: Request) {
  const caller = await requireAdminCaller(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const id = String(body?.id || '').trim();
  if (!id) {
    return NextResponse.json({ success: false, error: 'Missing item id' }, { status: 400 });
  }

  const updated = await updateQuickFaqItem(id, {
    role: body?.role === 'captain' || body?.role === 'rider' ? body.role : undefined,
    scope: body?.scope === 'general' || body?.scope === 'role_specific' ? body.scope : undefined,
    questionAr: body?.questionAr !== undefined ? String(body.questionAr) : undefined,
    answerAr: body?.answerAr !== undefined ? String(body.answerAr) : undefined,
    questionEn: body?.questionEn !== undefined ? String(body.questionEn) : undefined,
    answerEn: body?.answerEn !== undefined ? String(body.answerEn) : undefined,
    sortOrder: body?.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
    isActive: body?.isActive !== undefined ? Boolean(body.isActive) : undefined,
  });

  if (!updated) {
    return NextResponse.json({ success: false, error: 'Item not found' }, { status: 404 });
  }

  return NextResponse.json({ success: true, item: updated });
}

export async function DELETE(req: Request) {
  const caller = await requireAdminCaller(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const id = String(searchParams.get('id') || '').trim();
  if (!id) {
    return NextResponse.json({ success: false, error: 'Missing item id' }, { status: 400 });
  }

  const ok = await deleteQuickFaqItem(id);
  if (!ok) {
    return NextResponse.json({ success: false, error: 'Item not found' }, { status: 404 });
  }

  return NextResponse.json({ success: true });
}

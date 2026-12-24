import { NextResponse } from 'next/server';
import { verifyAssistantContentAdmin } from '@/lib/admin-auth-verifier';
import {
  createQuickFaqItem,
  deleteQuickFaqItem,
  listQuickFaqItems,
  updateQuickFaqItem,
} from '@/features/quick-faq/services/quick-faq-store.server';
import {
  isValidQuickFaqScope,
  type QuickFaqRole,
  type QuickFaqScope,
} from '@/features/quick-faq/types';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const caller = await verifyAssistantContentAdmin(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const roleParam = searchParams.get('role');
  const scopeParam = searchParams.get('scope');

  const role: QuickFaqRole | undefined =
    roleParam === 'rider' || roleParam === 'captain' ? roleParam : undefined;
  const scope: QuickFaqScope | undefined =
    isValidQuickFaqScope(scopeParam) ? scopeParam : undefined;

  const items = await listQuickFaqItems({ role, scope, includeInactive: true });
  return NextResponse.json({ success: true, items });
}

export async function POST(req: Request) {
  const caller = await verifyAssistantContentAdmin(req);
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
    scope: isValidQuickFaqScope(body?.scope) ? body.scope : 'general',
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
  const caller = await verifyAssistantContentAdmin(req);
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
    scope: isValidQuickFaqScope(body?.scope) ? body.scope : undefined,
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
  const caller = await verifyAssistantContentAdmin(req);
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

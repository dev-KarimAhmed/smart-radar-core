import { NextResponse } from 'next/server';
import { getClientIp, getVerifiedUser } from '@/shared/server/api-auth-guard';
import { checkAiAssistantRateLimit } from '@/features/quick-faq/services/ai-rate-limit.server';
import { sendRagChat } from '@/features/quick-faq/services/rag-client.server';

export const dynamic = 'force-dynamic';

type ScopeChoice = 'business' | 'personal';

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const caller = await getVerifiedUser(req);

  const rl = checkAiAssistantRateLimit({
    userId: caller?.id,
    role: caller?.role,
    ip,
  });

  if (!rl.allowed) {
    return NextResponse.json(
      { success: false, error: rl.message, retryAfterSeconds: rl.retryAfterSeconds },
      {
        status: 429,
        headers: {
          'Retry-After': String(rl.retryAfterSeconds),
          'X-RateLimit-Limit': String(rl.limit),
          'X-RateLimit-Remaining': '0',
        },
      },
    );
  }

  const body = await req.json().catch(() => null);
  const query = String(body?.query || '').trim();
  const scopeChoice: ScopeChoice = body?.scopeChoice === 'personal' ? 'personal' : 'business';
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : undefined;

  if (!query || query.length > 500) {
    return NextResponse.json(
      { success: false, error: 'يرجى كتابة سؤال صالح (من 1 إلى 500 حرف).' },
      { status: 400 },
    );
  }

  if (scopeChoice === 'personal' && !caller) {
    return NextResponse.json(
      {
        success: false,
        error: 'يرجى تسجيل الدخول أولاً للاستفسار عن بياناتك الخاصة.',
      },
      { status: 401 },
    );
  }

  const roleUpper = String(caller?.role || '').toUpperCase();
  const sector =
    roleUpper === 'CAPTAIN' || roleUpper === 'DRIVER'
      ? 'captain'
      : roleUpper === 'RIDER'
        ? 'rider'
        : 'all';

  try {
    const result = await sendRagChat({
      query,
      mode: scopeChoice === 'business' ? 'pdf' : 'database',
      sector: scopeChoice === 'business' ? 'all' : sector,
      sessionId,
      tenantId: scopeChoice === 'personal' ? caller?.id : undefined,
    });

    return NextResponse.json(
      {
        success: true,
        answer: result.answer,
        sources: result.sources,
        sessionId: result.sessionId,
        mode: scopeChoice,
        remainingToday: rl.remaining,
      },
      {
        headers: {
          'X-RateLimit-Limit': String(rl.limit),
          'X-RateLimit-Remaining': String(rl.remaining),
        },
      },
    );
  } catch (err: any) {
    console.error('[ai-assistant/chat] RAG error:', err?.message || err);
    return NextResponse.json(
      {
        success: false,
        error: 'تعذر إتمام الاستعلام حالياً. يرجى إعادة صياغة سؤالك أو المحاولة بعد قليل.',
      },
      { status: 502 },
    );
  }
}

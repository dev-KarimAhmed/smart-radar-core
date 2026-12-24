import { NextResponse } from 'next/server';
import { verifyAssistantContentAdmin } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { deleteRagSector, uploadRagPdf } from '@/features/quick-faq/services/rag-client.server';

export const dynamic = 'force-dynamic';

const MAX_PDF_BYTES = 15 * 1024 * 1024;

export async function GET(req: Request) {
  const caller = await verifyAssistantContentAdmin(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('ai_knowledge_uploads')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(15);

    if (error) {
      return NextResponse.json({ success: true, uploads: [] });
    }
    return NextResponse.json({ success: true, uploads: data || [] });
  } catch {
    return NextResponse.json({ success: true, uploads: [] });
  }
}

export async function POST(req: Request) {
  const caller = await verifyAssistantContentAdmin(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const formData = await req.formData().catch(() => null);
  const file = formData?.get('file');
  const rawSector = String(formData?.get('sector') || 'general').trim().toLowerCase();
  const sector = rawSector === 'rider' || rawSector === 'captain' ? rawSector : 'general';

  if (!(file instanceof File)) {
    return NextResponse.json({ success: false, error: 'Missing PDF file' }, { status: 400 });
  }

  const filename = file.name || 'knowledge.pdf';
  if (!filename.toLowerCase().endsWith('.pdf')) {
    return NextResponse.json({ success: false, error: 'Only .pdf files are supported' }, { status: 400 });
  }

  if (file.size === 0 || file.size > MAX_PDF_BYTES) {
    return NextResponse.json(
      { success: false, error: 'PDF size must be between 1 byte and 15 MB' },
      { status: 400 },
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    return NextResponse.json({ success: false, error: 'Invalid PDF file signature' }, { status: 400 });
  }

  try {
    const { data: existing } = await supabaseAdmin
      .from('ai_knowledge_uploads')
      .select('id, filename')
      .eq('sector', sector)
      .limit(1);

    if (existing && existing.length > 0) {
      return NextResponse.json(
        {
          success: false,
          error: `يوجد ملف PDF مرفوع بالفعل لهذا القسم (${existing[0].filename}). يرجى حذفه أولاً قبل رفع ملف جديد.`,
        },
        { status: 409 },
      );
    }

    const result = await uploadRagPdf({ fileBuffer: buffer, filename, sector });

    try {
      await supabaseAdmin.from('ai_knowledge_uploads').insert({
        filename: result.filename,
        sector,
        pages_parsed: result.pages_parsed,
        chunks_indexed: result.chunks_indexed,
        uploaded_by: caller.id || null,
      });
    } catch {}

    return NextResponse.json({ ...result, sector, success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: String(err?.message || 'Failed to upload PDF to RAG engine') },
      { status: 502 },
    );
  }
}

export async function DELETE(req: Request) {
  const caller = await verifyAssistantContentAdmin(req);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const rawSector = String(searchParams.get('sector') || '').trim().toLowerCase();
  const sector = rawSector === 'general' || rawSector === 'rider' || rawSector === 'captain' ? rawSector : null;
  if (!sector) {
    return NextResponse.json({ success: false, error: 'Invalid sector' }, { status: 400 });
  }

  try {
    await deleteRagSector(sector);
    await supabaseAdmin.from('ai_knowledge_uploads').delete().eq('sector', sector);
    return NextResponse.json({ success: true, sector });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: String(err?.message || 'Failed to delete sector PDF') },
      { status: 502 },
    );
  }
}

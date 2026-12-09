import { NextResponse } from 'next/server';
import { verifyAdminCaller } from '@/lib/admin-auth-verifier';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { uploadRagPdf } from '@/features/quick-faq/services/rag-client.server';

export const dynamic = 'force-dynamic';

const MAX_PDF_BYTES = 15 * 1024 * 1024;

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
  const caller = await requireAdminCaller(req);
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
    const result = await uploadRagPdf({ fileBuffer: buffer, filename, sector });

    try {
      await supabaseAdmin.from('ai_knowledge_uploads').insert({
        filename: result.filename,
        sector: result.sector,
        pages_parsed: result.pages_parsed,
        chunks_indexed: result.chunks_indexed,
        uploaded_by: caller.id || null,
      });
    } catch {}

    return NextResponse.json({ ...result, success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: String(err?.message || 'Failed to upload PDF to RAG engine') },
      { status: 502 },
    );
  }
}

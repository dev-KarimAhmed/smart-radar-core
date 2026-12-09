export type RagChatMode = 'pdf' | 'database' | 'auto';

export interface RagSourceCitation {
  source?: string;
  page?: number | string;
  sector?: string;
  score?: number;
  snippet?: string;
}

export interface RagChatResult {
  sessionId: string;
  sector: string;
  answer: string;
  sources: RagSourceCitation[];
}

export interface RagUploadResult {
  success: boolean;
  filename: string;
  sector: string;
  sectors_detected: string[];
  pages_parsed: number;
  chunks_indexed: number;
}

function getRagConfig() {
  const baseUrl = (process.env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const apiKey = (process.env.RAG_API_ACCESS_KEY || '').trim();
  return { baseUrl, apiKey };
}

function buildHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  return {
    ...(apiKey ? { 'X-API-Key': apiKey } : {}),
    ...extra,
  };
}

export async function sendRagChat(params: {
  query: string;
  mode: RagChatMode;
  sector?: string;
  sessionId?: string;
  tenantId?: string;
}): Promise<RagChatResult> {
  const { baseUrl, apiKey } = getRagConfig();
  const res = await fetch(`${baseUrl}/api/chat/`, {
    method: 'POST',
    headers: buildHeaders(apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      query: params.query,
      mode: params.mode,
      sector: params.sector || 'all',
      session_id: params.sessionId || undefined,
      tenant_id: params.tenantId || undefined,
    }),
    signal: AbortSignal.timeout(60_000),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.detail || data?.error || `RAG service error (${res.status})`);
  }

  return {
    sessionId: String(data?.session_id || params.sessionId || ''),
    sector: String(data?.sector || params.sector || 'all'),
    answer: String(data?.answer || ''),
    sources: Array.isArray(data?.sources) ? data.sources : [],
  };
}

export async function uploadRagPdf(params: {
  fileBuffer: Buffer;
  filename: string;
  sector?: string;
}): Promise<RagUploadResult> {
  const { baseUrl, apiKey } = getRagConfig();
  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.fileBuffer)], { type: 'application/pdf' });
  form.append('file', blob, params.filename);
  form.append('sector', params.sector || 'auto');

  const res = await fetch(`${baseUrl}/api/upload-pdf/`, {
    method: 'POST',
    headers: buildHeaders(apiKey),
    body: form,
    signal: AbortSignal.timeout(90_000),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.detail || data?.error || `RAG upload failed (${res.status})`);
  }
  return data as RagUploadResult;
}

export async function deleteRagSector(sector: string): Promise<void> {
  const { baseUrl, apiKey } = getRagConfig();
  const res = await fetch(`${baseUrl}/api/upload-pdf/${encodeURIComponent(sector)}`, {
    method: 'DELETE',
    headers: buildHeaders(apiKey),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.detail || data?.error || `RAG delete failed (${res.status})`);
  }
}

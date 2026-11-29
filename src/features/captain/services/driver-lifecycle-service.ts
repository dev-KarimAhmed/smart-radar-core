import { supabase } from '@/lib/supabase-client';
import type { User } from '@/core/types';

export type DriverStatus = 'active' | 'idle' | 'busy' | 'rating';

export function isDriverStatus(value: unknown): value is DriverStatus {
  return value === 'active' || value === 'idle' || value === 'busy' || value === 'rating';
}

export interface SetCaptainStatusResult {
  ok: boolean;
  errorCode?: string;
}

export async function setCaptainStatusDetailed(
  uid: string,
  status: DriverStatus,
): Promise<SetCaptainStatusResult> {
  let lastErrorCode: string | undefined;

  // 1. First attempt native database RPC
  try {
    const { data: result, error } = await supabase.rpc('set_captain_status', { p_status: status });
    if (!error) {
      const returnedStatus = (result as { status?: unknown } | null)?.status;
      if (String(returnedStatus || '').toLowerCase() === status) {
        return { ok: true };
      }
    } else if (error.message) {
      lastErrorCode = error.message;
    }
  } catch {}

  // 2. Fallback to server-side authoritative status endpoint
  try {
    const authSession = await supabase.auth.getSession();
    const token = authSession.data.session?.access_token;
    const res = await fetch('/api/captain/set-status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ status, uid }),
    });
    const json = await res.json();
    if (json?.success) {
      return { ok: true };
    }
    if (typeof json?.error === 'string') {
      lastErrorCode = json.error;
    }
  } catch {}

  return { ok: false, errorCode: lastErrorCode };
}

export async function setCaptainStatusRemotely(
  uid: string,
  status: DriverStatus,
): Promise<boolean> {
  const result = await setCaptainStatusDetailed(uid, status);
  return result.ok;
}

export async function updateCaptainProfileDoc(
  uid: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const { error } = await supabase
    .from('profiles')
    .update(payload)
    .eq('id', uid);

  return !error;
}

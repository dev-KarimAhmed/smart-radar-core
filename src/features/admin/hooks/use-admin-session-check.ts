'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AdminSession } from '../context/admin-session-context';
import { adminFetch } from '../lib/admin-api-client';

export type AdminSessionCheck =
  | { status: 'checking' }
  | { status: 'denied' }
  | { status: 'error' }
  | { status: 'allowed'; session: AdminSession };

type SettledCheck = Exclude<AdminSessionCheck, { status: 'checking' }>;

async function requestAdminSession(): Promise<SettledCheck> {
  try {
    const res = await adminFetch('/api/admin/session');
    if (res.status === 401 || res.status === 403) return { status: 'denied' };
    if (!res.ok) return { status: 'error' };
    const data = await res.json();
    return data?.success && data.session
      ? { status: 'allowed', session: data.session as AdminSession }
      : { status: 'error' };
  } catch {
    return { status: 'error' };
  }
}

export function useAdminSessionCheck(uid: string | undefined) {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ key: string; result: SettledCheck } | null>(null);
  const key = `${uid ?? ''}:${attempt}`;

  useEffect(() => {
    if (!uid) return;
    let active = true;
    void requestAdminSession().then((result) => {
      if (active) setSettled({ key, result });
    });
    return () => {
      active = false;
    };
  }, [uid, key]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // A result for a previous account or attempt never counts for the current one.
  const check: AdminSessionCheck = settled?.key === key ? settled.result : { status: 'checking' };
  return { check, retry };
}

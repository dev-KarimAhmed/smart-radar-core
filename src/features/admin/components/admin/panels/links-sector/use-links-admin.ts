'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '@/features/admin/lib/admin-api-client';
import type { LinksAdminState } from './links-admin-types';

export function useLinksAdmin() {
  const [state, setState] = useState<LinksAdminState | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/links', { cache: 'no-store' });
      const json = (await res.json()) as LinksAdminState;
      if (json.success) setState(json);
      else setError(json.error || 'failed_to_load');
    } catch {
      setError('failed_to_load');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const send = useCallback(
    async (body: Record<string, unknown>) => {
      setBusy(true);
      setError('');
      let ok = false;
      try {
        const res = await adminFetch('/api/admin/links', { method: 'POST', body: JSON.stringify(body) });
        const json = await res.json();
        ok = Boolean(json.success);
        if (!ok) setError(json.error || 'action_failed');
      } catch {
        setError('action_failed');
      }
      await refresh();
      return ok;
    },
    [refresh],
  );

  return { state, busy, error, send };
}

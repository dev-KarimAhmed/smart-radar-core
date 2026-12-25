'use client';

import { useCallback, useEffect, useState } from 'react';
import type { LinksRpcResult } from '../services/links-api';

/** Loads one server summary and reloads it after every action, keeping the last refusal code. */
export function useLinksResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);

  const refresh = useCallback(async () => {
    setData(await load());
    setBusy(false);
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async (action: () => Promise<LinksRpcResult>) => {
      setBusy(true);
      setError(undefined);
      const result = await action();
      if (!result.success) setError(result.error || 'unknown_error');
      await refresh();
      return Boolean(result.success);
    },
    [refresh],
  );

  return { data, busy, error, run };
}

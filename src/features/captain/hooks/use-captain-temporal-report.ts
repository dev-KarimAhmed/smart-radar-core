'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase-client';
import type { TemporalReportResultV211 } from '@/core/logic/driver-tier/rank-v2-temporal-reports';

const TEMPORAL_REPORTS_ENABLED =
  process.env.NEXT_PUBLIC_ENABLE_CAPTAIN_TEMPORAL_REPORTS === 'true';

function buildRecentMonthKeys(count = 6): string[] {
  const now = new Date();
  const keys: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

export function useCaptainTemporalReport() {
  const monthOptions = useMemo(() => buildRecentMonthKeys(6), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(monthOptions[0]);
  const [report, setReport] = useState<TemporalReportResultV211 | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [hasError, setHasError] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const handleSelectMonth = useCallback((monthKey: string) => {
    setSelectedMonth(monthKey);
  }, []);

  const handleRefresh = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!TEMPORAL_REPORTS_ENABLED) return;
    const controller = new AbortController();
    let active = true;

    async function loadReport() {
      setIsLoading(true);
      setHasError(false);
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) {
          if (active) setReport(null);
          return;
        }

        const res = await fetch(
          `/api/captain/reports/temporal?month=${encodeURIComponent(selectedMonth)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
          },
        );
        if (!res.ok) throw new Error(`HTTP_${res.status}`);
        const json = await res.json();
        if (!active) return;
        setReport(json?.enabled && json?.report ? (json.report as TemporalReportResultV211) : null);
      } catch (err: any) {
        if (!active || err?.name === 'AbortError') return;
        setHasError(true);
      } finally {
        if (active) setIsLoading(false);
      }
    }

    void loadReport();
    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedMonth, reloadNonce]);

  return {
    isFeatureEnabled: TEMPORAL_REPORTS_ENABLED,
    monthOptions,
    selectedMonth,
    report,
    isLoading,
    hasError,
    handleSelectMonth,
    handleRefresh,
  };
}

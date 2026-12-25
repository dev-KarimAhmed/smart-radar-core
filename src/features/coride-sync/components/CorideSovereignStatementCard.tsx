'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCorideSyncEnabled } from '../services/coride-gate';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';
import {
  CORIDE_STATEMENT_ARABIC_LABELS,
  buildReconciledSovereignStatement,
  formatMinorCurrencyArabic,
  formatStatementTextSummaryArabic,
  type CorideStatementLegInput,
  type ReconciledCorideStatement,
} from '../services/coride-statement-engine';

const styles = {
  card: 'w-full rounded-2xl border border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-lg',
  header: 'flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/80 pb-4',
  title: 'text-base font-semibold tracking-tight text-slate-100',
  subtitle: 'mt-1 text-xs leading-5 text-slate-400',
  metaRow: 'mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums',
  reconciledOk: 'rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300 whitespace-nowrap',
  reconciledWarn: 'rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-xs font-semibold text-blue-200 whitespace-nowrap',
  kpiGrid: 'mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4',
  kpiBox: 'rounded-xl border border-slate-800 bg-slate-900/70 p-3',
  kpiLabel: 'text-xs text-slate-400',
  kpiValue: 'mt-1 text-sm font-semibold text-slate-100 tabular-nums',
  kpiAccent: 'mt-1 text-sm font-semibold text-teal-300 tabular-nums',
  kpiEmerald: 'mt-1 text-sm font-semibold text-emerald-300 tabular-nums',
  tableWrap: 'mt-4 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60',
  table: 'w-full border-collapse text-right text-xs tabular-nums',
  th: 'border-b border-slate-800 bg-slate-900 px-3 py-2.5 font-semibold text-teal-300 whitespace-nowrap',
  td: 'border-b border-slate-800/70 px-3 py-2.5 text-slate-200 whitespace-nowrap',
  tdMuted: 'border-b border-slate-800/70 px-3 py-2.5 text-slate-400 whitespace-nowrap',
  tdNet: 'border-b border-slate-800/70 px-3 py-2.5 font-semibold text-emerald-300 whitespace-nowrap',
  tdRunning: 'border-b border-slate-800/70 px-3 py-2.5 font-semibold text-teal-200 whitespace-nowrap',
  emptyBox: 'mt-4 rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-center text-xs text-slate-400',
  footer: 'mt-4 flex flex-col gap-3 border-t border-slate-800/80 pt-3 sm:flex-row sm:items-center sm:justify-between',
  purgeNote: 'text-xs leading-5 text-slate-400',
  exportBtn: 'min-h-11 shrink-0 rounded-xl border border-teal-500/40 bg-teal-600/15 px-4 py-2 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-600/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 whitespace-nowrap',
  doctrineLine: 'mt-3 text-xs text-slate-400',
} as const;

export interface CorideSovereignStatementCardProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  viewerRole: 'CAPTAIN' | 'RIDER' | 'AUDIT_SUMMARY';
  legs: readonly CorideStatementLegInput[];
  currencyCode?: string | null;
  minorUnitsPerMajor?: number | null;
  generatedAt?: string;
  onExportSummary?: (summaryText: string, statement: ReconciledCorideStatement) => void | Promise<void>;
}

/**
 * Single Consolidated Dual Fail-Closed Bank-Statement Card for Co-Ride Sync (Article 100 Card Consolidation).
 * Renders chronological reconciled leg fares, running cumulative balance, Transactional Backing Audit digest,
 * and 0% sovereign neutrality notice — 100% browser-safe and strictly isolated from platform wallets.
 */
export const CorideSovereignStatementCard: React.FC<CorideSovereignStatementCardProps> = ({
  clientFlag,
  serverFlag,
  viewerRole,
  legs,
  currencyCode,
  minorUnitsPerMajor,
  generatedAt,
  onExportSummary,
}) => {
  const [copied, setCopied] = useState(false);
  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const statement = useMemo(
    () =>
      buildReconciledSovereignStatement({
        viewerRole,
        legs,
        currencyCode,
        minorUnitsPerMajor,
        generatedAt,
      }),
    [viewerRole, legs, currencyCode, minorUnitsPerMajor, generatedAt],
  );

  const handleExport = useCallback(() => {
    const text = formatStatementTextSummaryArabic(statement);
    try {
      if (onExportSummary) {
        void Promise.resolve(onExportSummary(text, statement)).catch(() => undefined);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => undefined);
      }
      if (mountedRef.current) {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          if (mountedRef.current) setCopied(false);
        }, 2000);
      }
    } catch {
      // Fail safely on restricted clipboard environments
    }
  }, [onExportSummary, statement]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  const L = CORIDE_STATEMENT_ARABIC_LABELS;
  const title = viewerRole === 'CAPTAIN'
    ? L.cardTitleCaptain
    : viewerRole === 'RIDER'
      ? L.cardTitleRider
      : L.cardTitleAudit;

  const fmt = (minor: number) =>
    formatMinorCurrencyArabic(minor, statement.currencyCode, statement.minorUnitsPerMajor);

  return (
    <section dir="rtl" aria-label={title} className={styles.card}>
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>{title}</h2>
          <p className={styles.subtitle}>{L.subtitleNeutral}</p>
          <div className={styles.metaRow}>
            <span>{L.kpiReconciliationDigest}: {statement.reconciliationDigest}</span>
            <span aria-hidden="true">·</span>
            <span>العملة: {statement.currencyCode}</span>
            <span aria-hidden="true">·</span>
            <span>{L.kpiPlatformCommission}: 0%</span>
          </div>
        </div>
        <span className={statement.reconciled ? styles.reconciledOk : styles.reconciledWarn}>
          {statement.reconciled ? L.reconciledBadge : L.unreconciledBadge}
        </span>
      </div>

      <div className={styles.kpiGrid}>
        <div className={styles.kpiBox}>
          <p className={styles.kpiLabel}>{L.kpiLegsCount}</p>
          <p className={styles.kpiValue}>{statement.totalLegsCount}</p>
        </div>
        <div className={styles.kpiBox}>
          <p className={styles.kpiLabel}>{L.kpiGrossBase}</p>
          <p className={styles.kpiValue}>{fmt(statement.totalBaseFareMinor)}</p>
        </div>
        <div className={styles.kpiBox}>
          <p className={styles.kpiLabel}>{L.kpiCaptainDiscounts}</p>
          <p className={styles.kpiAccent}>{fmt(statement.totalDiscountSavingsMinor)}</p>
        </div>
        <div className={styles.kpiBox}>
          <p className={styles.kpiLabel}>{L.kpiNetTotal}</p>
          <p className={styles.kpiEmerald}>{fmt(statement.totalSettledMinor)}</p>
        </div>
      </div>

      {statement.entries.length === 0 ? (
        <div role="status" className={styles.emptyBox}>
          {L.emptyStatement}
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table} aria-label={title}>
            <thead>
              <tr>
                <th scope="col" className={styles.th}>#</th>
                <th scope="col" className={styles.th}>{L.colDateAndRef}</th>
                <th scope="col" className={styles.th}>{L.colSegments}</th>
                <th scope="col" className={styles.th}>{L.colBaseFare}</th>
                <th scope="col" className={styles.th}>{L.colCaptainDiscount}</th>
                <th scope="col" className={styles.th}>{L.colNetFare}</th>
                <th scope="col" className={styles.th}>{L.colRunningTotal}</th>
              </tr>
            </thead>
            <tbody>
              {statement.entries.map((entry) => (
                <tr key={entry.legId}>
                  <td className={styles.tdMuted}>{entry.lineNumber}</td>
                  <td className={styles.td}>
                    <div>{entry.settledAt}</div>
                    <div className="text-slate-400">
                      {entry.legId}
                      {entry.riderAtomicRefLabel ? ` · ${entry.riderAtomicRefLabel}` : ''}
                    </div>
                  </td>
                  <td className={styles.tdMuted}>
                    {L.soloTag}: {(entry.soloDistanceMeters / 1000).toFixed(2)} كم · {L.sharedTag}: {(entry.sharedDistanceMeters / 1000).toFixed(2)} كم
                  </td>
                  <td className={styles.td}>{fmt(entry.baseFareMinor)}</td>
                  <td className={styles.tdMuted}>{entry.appliedDiscountPercent.toFixed(1)}%</td>
                  <td className={styles.tdNet}>{fmt(entry.finalFareMinor)}</td>
                  <td className={styles.tdRunning}>{fmt(entry.runningTotalMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className={styles.footer}>
        <p className={styles.purgeNote}>{L.purgeWindowNotice}</p>
        <button type="button" onClick={handleExport} className={styles.exportBtn}>
          {copied ? L.copiedSummaryBtn : L.copySummaryBtn}
        </button>
      </div>

      <p className={styles.doctrineLine}>{CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.shortBadgeText}</p>
    </section>
  );
};

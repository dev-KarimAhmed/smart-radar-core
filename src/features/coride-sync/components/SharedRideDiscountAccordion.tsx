'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { isCorideSyncEnabled } from '../services/coride-gate';
import {
  RIDER_ORDINAL_LABELS_AR,
  assertCaptainVehicleSeatCapacityConfigured,
  buildZeroSharedDiscountMatrix,
  validateAndFreezeSharedDiscountMatrix,
  type SharedRideDiscountMatrix,
} from '../services/coride-seat-capacity-and-matrix';
import { CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE } from '../services/coride-sovereign-doctrine';

const styles = {
  section: 'w-full rounded-2xl border border-slate-800 bg-slate-950 text-slate-100 shadow-lg',
  toggleBtn: 'flex w-full min-h-12 items-center justify-between gap-3 rounded-2xl px-4 py-3 text-right transition-colors hover:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500',
  toggleTitle: 'text-sm font-semibold text-slate-100',
  toggleMeta: 'flex items-center gap-2 text-xs text-teal-300 tabular-nums',
  chevron: 'inline-block text-xs text-slate-400 transition-transform',
  chevronOpen: 'inline-block rotate-180 text-xs text-teal-300 transition-transform',
  body: 'border-t border-slate-800/80 px-4 pb-4 pt-3',
  gateWarning: 'rounded-xl border border-amber-500/40 bg-slate-900 p-3 text-xs leading-6 text-amber-200',
  guidanceNote: 'mb-3 rounded-xl border border-teal-500/30 bg-slate-900/90 p-3 text-xs leading-6 text-slate-300',
  tableWrap: 'overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/70',
  table: 'w-full border-collapse text-center text-xs tabular-nums',
  th: 'border border-slate-800 bg-slate-900 px-2.5 py-2 font-semibold text-teal-300 whitespace-nowrap',
  tdLabel: 'border border-slate-800 bg-slate-900/90 px-2.5 py-2 font-semibold text-slate-100 whitespace-nowrap',
  tdEmpty: 'border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-slate-600',
  tdCell: 'border border-slate-800 bg-slate-900/50 p-1.5',
  inputWrap: 'flex items-center justify-center gap-1',
  input: 'w-14 rounded-lg border border-slate-700 bg-slate-950 px-1.5 py-1 text-center text-xs font-semibold text-emerald-300 focus-visible:border-teal-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-teal-400',
  pctUnit: 'text-slate-400',
  footerRow: 'mt-3 flex flex-wrap items-center justify-between gap-2',
  resetBtn: 'min-h-10 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-300 transition-colors hover:border-teal-500/50 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500',
  zeroBtn: 'min-h-10 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-300 transition-colors hover:border-emerald-500/50 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400',
  doctrineNote: 'mt-3 border-t border-slate-800/80 pt-2.5 text-xs text-slate-400',
} as const;

export interface SharedRideDiscountAccordionProps {
  clientFlag?: string | boolean | null;
  serverFlag?: string | boolean | null;
  /** Registered vehicle passenger seat capacity from advertiser captain's professional account (PEND-CORIDE-01). */
  passengerSeatCapacity: number | null | undefined;
  seatCapacityConfirmedAtRegistration: boolean;
  initialMatrix?: SharedRideDiscountMatrix | null;
  defaultOpen?: boolean;
  onMatrixChange?: (matrix: SharedRideDiscountMatrix) => void;
}

/**
 * Dual Fail-Closed accordion ("خصم الرحلات المشتركة") for the advertiser captain's pricing screen.
 * - Blocked until vehicle passenger seat capacity (1..8) is explicitly configured at professional account setup.
 * - Dynamically sizes rows and columns to S×S based on registered vehicle seats.
 * - Initialized strictly at 0% across all cells; advertiser captain sets any optional percentage freely (0% platform discount).
 */
export const SharedRideDiscountAccordion: React.FC<SharedRideDiscountAccordionProps> = ({
  clientFlag,
  serverFlag,
  passengerSeatCapacity,
  seatCapacityConfirmedAtRegistration,
  initialMatrix = null,
  defaultOpen = false,
  onMatrixChange,
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const seatGate = useMemo(
    () => assertCaptainVehicleSeatCapacityConfigured({ passengerSeatCapacity, seatCapacityConfirmedAtRegistration }),
    [passengerSeatCapacity, seatCapacityConfirmedAtRegistration],
  );

  const defaultMatrix = useMemo(
    () => (seatGate.allowed && seatGate.passengerSeatCapacity ? buildZeroSharedDiscountMatrix(seatGate.passengerSeatCapacity) : null),
    [seatGate],
  );

  const [customCells, setCustomCells] = useState<readonly (readonly (number | null)[])[] | null>(
    () => (initialMatrix && seatGate.passengerSeatCapacity === initialMatrix.passengerSeatCapacity ? initialMatrix.cells : null),
  );

  useEffect(() => {
    setCustomCells(
      initialMatrix && seatGate.passengerSeatCapacity === initialMatrix.passengerSeatCapacity
        ? initialMatrix.cells
        : null,
    );
  }, [initialMatrix, seatGate.passengerSeatCapacity]);

  const activeCells = useMemo(() => {
    if (!defaultMatrix) return null;
    if (customCells && customCells.length === defaultMatrix.passengerSeatCapacity) return customCells;
    return defaultMatrix.cells;
  }, [customCells, defaultMatrix]);

  const commitCells = useCallback(
    (nextCells: (number | null)[][]) => {
      if (!seatGate.allowed || !seatGate.passengerSeatCapacity) return;
      const frozen = validateAndFreezeSharedDiscountMatrix(nextCells, seatGate.passengerSeatCapacity);
      setCustomCells(frozen.cells);
      onMatrixChange?.(frozen);
    },
    [onMatrixChange, seatGate],
  );

  const handleCellInput = useCallback(
    (rowIdx: number, colIdx: number, raw: string) => {
      if (!activeCells) return;
      const parsed = raw.trim() === '' ? 0 : Number(raw);
      if (!Number.isFinite(parsed)) return;
      const clamped = Math.min(100, Math.max(0, Number(parsed.toFixed(2))));
      const next = activeCells.map((row, r) => row.map((val, c) => (r === rowIdx && c === colIdx ? clamped : val)));
      commitCells(next);
    },
    [activeCells, commitCells],
  );

  const handleZeroAll = useCallback(() => {
    if (!activeCells) return;
    const zeroed = activeCells.map((row, r) => row.map((_, c) => (c < r ? null : 0)));
    commitCells(zeroed);
  }, [activeCells, commitCells]);

  if (!isCorideSyncEnabled({ clientFlag, serverFlag })) {
    return null;
  }

  const seatsCount = seatGate.passengerSeatCapacity;

  return (
    <section dir="rtl" aria-label="خصم الرحلات المشتركة" className={styles.section}>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={styles.toggleBtn}
      >
        <span className={styles.toggleTitle}>خصم الرحلات المشتركة</span>
        <span className={styles.toggleMeta}>
          <span>{seatsCount ? `${seatsCount} مقاعد مسجّلة` : 'يلزم ضبط مقاعد المركبة أولاً'}</span>
          <span aria-hidden="true" className={isOpen ? styles.chevronOpen : styles.chevron}>▾</span>
        </span>
      </button>

      {isOpen ? (
        <div className={styles.body}>
          {!seatGate.allowed || !activeCells || !seatsCount ? (
            <div role="alert" className={styles.gateWarning}>
              لا يمكن تفعيل أو عرض جدول خصم الرحلات المشتركة قبل ضبط عدد مقاعد المركبة (1–8) بشكل إجباري في شاشة فتح الحساب المهني للكابتن المعلن.
            </div>
          ) : (
            <>
              <p className={styles.guidanceNote}>
                الخصم على المسافات المشتركة فقط: يبدأ الجدول بقيمة صفرية (0%) دون أي نسب مقترحة من الشبكة، ولك كامل الحرية في تحديد أي نسبة اختيارية أو إبقائها صفراً. الشبكة لا تفرض أي سعر أو خصم أو عمولة.
              </p>

              <div className={styles.tableWrap}>
                <table className={styles.table} aria-label="الخصم على المسافات المشتركة">
                  <thead>
                    <tr>
                      <th scope="col" className={styles.th}>الراكب</th>
                      {Array.from({ length: seatsCount }, (_, colIdx) => (
                        <th key={`col-${colIdx + 1}`} scope="col" className={styles.th}>
                          {colIdx === seatsCount - 1 ? 'الخصم' : 'نسبة الخصم'} ({colIdx + 1})
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeCells.map((row, rowIdx) => (
                      <tr key={`row-${rowIdx + 1}`}>
                        <td className={styles.tdLabel}>{RIDER_ORDINAL_LABELS_AR[rowIdx] ?? `الراكب ${rowIdx + 1}`}</td>
                        {row.map((val, colIdx) =>
                          val === null ? (
                            <td key={`cell-${rowIdx}-${colIdx}`} className={styles.tdEmpty} aria-label="غير مطبق">—</td>
                          ) : (
                            <td key={`cell-${rowIdx}-${colIdx}`} className={styles.tdCell}>
                              <div className={styles.inputWrap}>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step={1}
                                  value={val}
                                  aria-label={`خصم الراكب ${RIDER_ORDINAL_LABELS_AR[rowIdx] ?? rowIdx + 1} عند ${colIdx + 1} ركاب`}
                                  onChange={(e) => handleCellInput(rowIdx, colIdx, e.target.value)}
                                  className={styles.input}
                                />
                                <span className={styles.pctUnit}>%</span>
                              </div>
                            </td>
                          ),
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className={styles.footerRow}>
                <button type="button" onClick={handleZeroAll} className={styles.zeroBtn}>
                  تصفير جميع الخصومات (0%)
                </button>
              </div>
            </>
          )}

          <p className={styles.doctrineNote}>{CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE.shortBadgeText}</p>
        </div>
      ) : null}
    </section>
  );
};

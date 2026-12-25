import { RANK_V2_ORDER, type RankV2Tier } from '@/core/logic/driver-tier/rank-v2-types';

/**
 * Protocol 16 (SSOT) shared server utilities for Rank V2.x & Temporal Report routes.
 * Eliminates duplicated regexes, rank normalizers, 1-step demotion helpers, and UTC month-key helpers.
 */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const VALID_RANK_V2_TIERS = new Set<string>(RANK_V2_ORDER);

export function isValidRankV2Tier(raw: string): raw is RankV2Tier {
  return VALID_RANK_V2_TIERS.has(raw);
}

export function normalizeRankV2Tier(raw: unknown): RankV2Tier {
  const upper = String(raw || '').trim().toUpperCase();
  return isValidRankV2Tier(upper) ? upper : 'BRONZE';
}

export function stepDownOneRankV2(current: RankV2Tier): RankV2Tier {
  const idx = RANK_V2_ORDER.indexOf(current);
  return idx <= 0 ? 'BRONZE' : RANK_V2_ORDER[idx - 1];
}

export function getCurrentUtcMonthParts(): {
  year: number;
  month: number;
  day: number;
  monthKey: string;
} {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const day = now.getUTCDate();
  return { year, month, day, monthKey: `${year}-${String(month).padStart(2, '0')}` };
}

export function parseMonthKeyOrCurrent(
  raw: string | null,
): { year: number; month: number; monthKey: string } | null {
  if (!raw) {
    const cur = getCurrentUtcMonthParts();
    return { year: cur.year, month: cur.month, monthKey: cur.monthKey };
  }
  const trimmed = raw.trim();
  if (!MONTH_KEY_RE.test(trimmed)) return null;
  const [year, month] = trimmed.split('-').map(Number);
  return { year, month, monthKey: trimmed };
}

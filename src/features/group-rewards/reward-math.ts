import type { GroupLinkCaptainDefault, ZoneHourRateTables, ZoneProfileRef } from './types';

export const MAX_REWARD_HOUR_RATE = 100000;

function positiveOrNull(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/** Same resolution order the radar billing uses: district, then governorate, then country. */
export function resolveZoneHourRate(profile: ZoneProfileRef | null | undefined, tables: ZoneHourRateTables): GroupLinkCaptainDefault {
  const districtId = profile?.district_id != null ? Number(profile.district_id) : null;
  const governorateId = profile?.governorate_id != null ? Number(profile.governorate_id) : null;
  const gov = governorateId != null ? tables.governorates.get(governorateId) : undefined;
  const countryId = profile?.country_id != null ? Number(profile.country_id) : gov?.countryId ?? null;
  const country = countryId != null ? tables.countries.get(countryId) : undefined;
  const rate = positiveOrNull(districtId != null ? tables.districts.get(districtId) : null)
    ?? positiveOrNull(gov?.rate)
    ?? positiveOrNull(country?.rate)
    ?? 0;
  return { hourRate: rate, currencyAr: country?.currencyAr || '', currencyEn: country?.currencyEn || '' };
}

/** Parses an admin-typed rate. Returns null for empty/invalid input. Accepts Arabic-Indic digits and comma decimals. */
export function parseRewardHourRate(input: string): number | null {
  const normalized = String(input || '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, '.');
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > MAX_REWARD_HOUR_RATE) return null;
  return Math.round(value * 1000) / 1000;
}

export function consumedMinutesToHours(minutes: number): number {
  const safe = Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
  return safe / 60;
}

/** hours (= minutes / 60) x hourly rate, rounded to 3 decimals (e.g. 120 min x 0.12 = 0.24). */
export function computeRewardDue(consumedMinutes: number, hourRate: number): number {
  const rate = Number.isFinite(hourRate) && hourRate > 0 ? hourRate : 0;
  return Math.round(consumedMinutesToHours(consumedMinutes) * rate * 1000) / 1000;
}

export function formatRewardNumber(value: number, maxFractionDigits = 3): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits, useGrouping: false });
}

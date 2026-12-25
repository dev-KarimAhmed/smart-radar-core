/**
 * Single source for "how many radar minutes does this captain have".
 * The captain's wallet and the admin screens both call these, so the two numbers cannot drift apart.
 */

export interface HourlyRatesMatrix {
  governorates?: Record<string, number | string>;
  districts?: Record<string, number | string>;
}

export function parseHourlyRatesMatrix(note: unknown): HourlyRatesMatrix | null {
  if (typeof note !== 'string' || !note) return null;
  try {
    const parsed = JSON.parse(note);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** The country whose hourly price applies; Jordan (1) unless the captain is Egyptian (2). */
export function resolvePricingCountryId(countryId?: number | null, phone?: string | null): number {
  return countryId || (String(phone || '').startsWith('+20') ? 2 : 1);
}

/** Hour price by precedence: district, then governorate, then country. */
export function resolveRadarHourPrice(input: {
  countryId?: number | null;
  phone?: string | null;
  governorateId?: number | string | null;
  districtId?: number | string | null;
  countryPrice?: number | string | null;
  matrix?: HourlyRatesMatrix | null;
}): number {
  const isEgypt = input.countryId === 2 || String(input.phone || '').startsWith('+20');
  const districtPrice = input.districtId ? input.matrix?.districts?.[String(input.districtId)] : undefined;
  const governoratePrice = input.governorateId
    ? input.matrix?.governorates?.[String(input.governorateId)]
    : undefined;

  const price = Number(
    districtPrice || governoratePrice || Number(input.countryPrice) || (isEgypt ? 300 : 1),
  );
  return price > 0 ? price : 1;
}

/** Stored minutes plus the minutes the cash balance is worth at the captain's hour price. */
export function computeCaptainMinutes(input: {
  paidMinutes?: number | null;
  bonusMinutes?: number | null;
  balance?: number | null;
  hourPrice: number;
}) {
  const paid = Number(input.paidMinutes ?? 0);
  const bonus = Number(input.bonusMinutes ?? 0);
  const cashEquivalentMinutes =
    input.hourPrice > 0 ? Math.floor((Number(input.balance ?? 0) * 60) / input.hourPrice) : 0;
  return { cashEquivalentMinutes, totalMinutes: paid + bonus + cashEquivalentMinutes };
}

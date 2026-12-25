import type { CaptainAdPackage } from './captain-ads-types';

/** End date of a running free month, or null when there is none to show. */
export function formatFreeMonthEnd(
  adPackage: Pick<CaptainAdPackage, 'status' | 'expiresAt'> | undefined,
  language: 'ar' | 'en',
  now: number = Date.now(),
): string | null {
  if (adPackage?.status !== 'ACTIVE' || !adPackage.expiresAt) return null;
  const end = new Date(adPackage.expiresAt);
  if (Number.isNaN(end.getTime()) || end.getTime() <= now) return null;
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    day: 'numeric',
    month: 'long',
  }).format(end);
}

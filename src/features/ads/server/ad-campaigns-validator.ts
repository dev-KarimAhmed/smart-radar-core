/** Campaign status as stored: upper case, PENDING when missing. Unknown values pass through unchanged. */
export function normalizeCampaignStatus(status: unknown): string {
  return String(status ?? '').trim().toUpperCase() || 'PENDING';
}

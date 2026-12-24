// V2.41 Isolated Adapter: Bridges Cloud Captain Group Legal Consents (captain_legal_consent_records)
// into "My Records" (HistoryLegalDeclarations) strictly behind FLAG OFF (NEXT_PUBLIC_CAPTAIN_PEER_LINKING_ENABLED).
// LAW (99) | ZERO_FIREBASE_POLICY_LOCKED | <= 250 LINES
import type { CaptainLegalConsentRecord } from '@/features/referral/contract';
import type { LegalDeclarationRecord } from './legal-log-service';

export const CAPTAIN_GROUP_CONSENT_ACTION_TYPES = [
  'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED',
  'CAPTAIN_GROUP_LEFT_OR_SWITCHED',
] as const;

export type CaptainGroupConsentActionType = (typeof CAPTAIN_GROUP_CONSENT_ACTION_TYPES)[number];

/**
 * Strict FLAG OFF guard: returns true ONLY when NEXT_PUBLIC_CAPTAIN_PEER_LINKING_ENABLED === 'true'.
 * Guarantees 0 extra Supabase reads and 0 visual delta on live Driver/Rider UI while Stage B flag is OFF.
 */
export function isCaptainPeerLinkingUiEnabled(
  flagValue: string | undefined = process.env.NEXT_PUBLIC_CAPTAIN_PEER_LINKING_ENABLED,
): boolean {
  return String(flagValue ?? '').trim().toLowerCase() === 'true';
}

export function isCaptainGroupConsentActionType(actionType: string): boolean {
  return (
    actionType === 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED' ||
    actionType === 'CAPTAIN_GROUP_LEFT_OR_SWITCHED'
  );
}

function formatCloudTimestamp(iso: string): { timestamp: number; preciseTime: string } {
  const parsed = new Date(iso);
  const safe = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return {
    timestamp: safe.getTime(),
    preciseTime: `${pad2(safe.getHours())}:${pad2(safe.getMinutes())}:${pad2(safe.getSeconds())}.${pad3(safe.getMilliseconds())} — ${safe.getFullYear()}/${pad2(safe.getMonth() + 1)}/${pad2(safe.getDate())}`,
  };
}

export function mapCaptainConsentRecordsToLegalDeclarations(
  records: ReadonlyArray<CaptainLegalConsentRecord>,
  isArabic: boolean,
): LegalDeclarationRecord[] {
  return records
    .filter((r) => Boolean(r && r.deed_id && r.captain_id))
    .map((r) => {
      const { timestamp, preciseTime } = formatCloudTimestamp(r.recorded_at);
      const isLeave = r.consent_type === 'CAPTAIN_GROUP_LEFT_OR_SWITCHED';
      const actionLabel = isArabic
        ? isLeave
          ? 'إقرار انسحاب أو انتقال من مجموعة كباتن إعلانية'
          : 'موافقة انضمام لمجموعة كباتن إعلانية'
        : isLeave
          ? 'Captain Advertising Group Leave / Switch Deed'
          : 'Captain Advertising Group Join Consent';
      const declarationText = isArabic
        ? r.declaration_text_ar || r.declaration_text_en
        : r.declaration_text_en || r.declaration_text_ar;

      return {
        id: r.deed_id,
        userId: r.captain_id,
        userSerialId: r.captain_serial_id,
        actionType: r.consent_type,
        actionLabel,
        declarationText,
        timestamp,
        preciseTime,
        declarationVersion: r.consent_version || 'V1.0',
        status: 'VERIFIED' as const,
      };
    });
}

/**
 * Merges local declarations with immutable cloud captain-group deeds (deduplicated by deed ID, newest first).
 * Cloud records take precedence on duplicate IDs since they are DB-immutable.
 */
export function mergeLegalDeclarationsWithCloudConsents(
  localItems: ReadonlyArray<LegalDeclarationRecord>,
  cloudItems: ReadonlyArray<LegalDeclarationRecord>,
): LegalDeclarationRecord[] {
  const byId = new Map<string, LegalDeclarationRecord>();
  for (const item of localItems) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of cloudItems) {
    if (item?.id) byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

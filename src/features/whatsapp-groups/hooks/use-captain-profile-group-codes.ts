'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWhatsAppGroupLeaderMinutes } from './use-whatsapp-group-leader-minutes';
import { buildWhatsAppGroupShareUrl } from '../services/whatsapp-group-formatting';

export interface CaptainProfileGroupLinkItem {
  groupId: string;
  groupCode: string;
  groupName: string;
  status: 'ACTIVE' | 'INACTIVE';
  shareUrl: string;
}

export interface UseCaptainProfileGroupCodesResult {
  groups: CaptainProfileGroupLinkItem[];
  loading: boolean;
  copiedKey: string | null;
  copyValue: (key: string, text: string) => Promise<boolean>;
}

/**
 * Exposes WhatsApp group codes and share URLs assigned to a captain leader
 * for display inside the Captain Profile ("حسابي") tab.
 */
export function useCaptainProfileGroupCodes(
  userId?: string | null,
): UseCaptainProfileGroupCodesResult {
  const { data, loading } = useWhatsAppGroupLeaderMinutes(Boolean(userId), userId);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const groups = useMemo<CaptainProfileGroupLinkItem[]>(() => {
    if (!data?.isGroupLeader || !Array.isArray(data.links)) return [];
    return data.links
      .filter((link) => Boolean(link.groupCode))
      .map((link) => ({
        groupId: link.groupId,
        groupCode: link.groupCode,
        groupName: link.groupName,
        status: link.status,
        shareUrl: buildWhatsAppGroupShareUrl(link.groupCode),
      }));
  }, [data]);

  const copyValue = useCallback(async (key: string, text: string): Promise<boolean> => {
    if (!text) return false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      } else if (typeof document !== 'undefined') {
        const textArea = document.createElement('textarea');
        textArea.value = text;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
      }
      setCopiedKey(key);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => setCopiedKey(null), 2500);
      return true;
    } catch {
      return false;
    }
  }, []);

  return { groups, loading, copiedKey, copyValue };
}

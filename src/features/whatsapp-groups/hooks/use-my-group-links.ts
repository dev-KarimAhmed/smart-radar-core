'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getSupabaseAuthHeaders } from '@/shared/services/supabase-auth-headers';
import { useToast } from '@/hooks/use-toast';
import type { MyGroupLinkItem, MyGroupLinksResponse } from '@/features/group-rewards/contract';
import { buildWhatsAppGroupShareUrl, formatOperationalDuration } from '../services/whatsapp-group-formatting';

export const MY_GROUP_LINKS_ENDPOINT = '/api/captain/my-group-links';

export interface MyGroupLinkCardView {
  item: MyGroupLinkItem;
  usageDuration: string;
  sharePath: string;
  isCopied: boolean;
  onCopyLink: () => void;
  isConfirmingUnlink: boolean;
  isUnlinking: boolean;
  onRequestUnlink: () => void;
  onConfirmUnlink: () => void;
  onCancelUnlink: () => void;
}

export interface UseMyGroupLinksResult {
  loading: boolean;
  hasLinks: boolean;
  cards: MyGroupLinkCardView[];
  reload: () => Promise<void>;
}

/** Loads the group links an admin created for the signed-in captain ("سجل مجموعتي"). */
export function useMyGroupLinks(enabled: boolean, userId?: string | null): UseMyGroupLinksResult {
  const t = useTranslations('whatsappGroupHistory');
  const [links, setLinks] = useState<MyGroupLinkItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);
  const { toast } = useToast();
  const mountedRef = useRef(true);
  const reqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false; reqRef.current += 1;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const reload = useCallback(async () => {
    if (!enabled || !userId) { setLinks([]); return; }
    const req = ++reqRef.current;
    setLoading(true);
    try {
      const headers = await getSupabaseAuthHeaders();
      const res = await fetch(MY_GROUP_LINKS_ENDPOINT, { headers, cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as MyGroupLinksResponse | null;
      if (!mountedRef.current || req !== reqRef.current) return;
      setLinks(res.ok && data?.success && Array.isArray(data.links) ? data.links : []);
    } catch {
      if (mountedRef.current && req === reqRef.current) setLinks([]);
    } finally {
      if (mountedRef.current && req === reqRef.current) setLoading(false);
    }
  }, [enabled, userId]);

  useEffect(() => { void reload(); }, [reload]);

  const copyLink = useCallback(async (item: MyGroupLinkItem) => {
    if (item.status !== 'ACTIVE' || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(buildWhatsAppGroupShareUrl(item.groupCode));
      if (!mountedRef.current) return;
      setCopiedId(item.id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => { if (mountedRef.current) setCopiedId(null); }, 1500);
    } catch {
      /* clipboard unavailable: the link is still visible on the card */
    }
  }, []);

  const unlink = useCallback(async (item: MyGroupLinkItem) => {
    setConfirmingId(null); setUnlinkingId(item.id);
    try {
      const headers = await getSupabaseAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(MY_GROUP_LINKS_ENDPOINT, { method: 'POST', headers, body: JSON.stringify({ id: item.id, action: 'UNLINK' }) });
      const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
      if (!mountedRef.current) return;
      if (!res.ok || !data?.success) throw new Error('unlink_failed');
      setLinks((prev) => prev.map((l) => (l.id === item.id ? { ...l, status: 'INACTIVE', selfUnlinked: true } : l)));
      toast({ title: t('myGroupUnlinkedTitle'), description: t('myGroupUnlinkedDesc', { name: item.groupName }) });
    } catch {
      if (mountedRef.current) toast({ variant: 'destructive', title: t('myGroupUnlinkError') });
    } finally {
      if (mountedRef.current) setUnlinkingId(null);
    }
  }, [t, toast]);

  const cards = useMemo<MyGroupLinkCardView[]>(() => {
    const labels = { hoursUnit: t('hoursUnit'), minutesUnit: t('minutesUnit'), secondsUnit: t('secondsUnit') };
    return links.map((item) => ({
      item,
      usageDuration: formatOperationalDuration(item.consumedMinutes * 60, labels),
      sharePath: buildWhatsAppGroupShareUrl(item.groupCode, ''),
      isCopied: copiedId === item.id,
      onCopyLink: () => { void copyLink(item); },
      isConfirmingUnlink: confirmingId === item.id,
      isUnlinking: unlinkingId === item.id,
      onRequestUnlink: () => setConfirmingId(item.id),
      onConfirmUnlink: () => { void unlink(item); },
      onCancelUnlink: () => setConfirmingId(null),
    }));
  }, [confirmingId, copiedId, copyLink, links, t, unlink, unlinkingId]);

  return { loading, hasLinks: links.length > 0, cards, reload };
}

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/hooks/use-toast';
import {
  computeRewardDue, consumedMinutesToHours, formatRewardNumber, parseRewardHourRate,
  type GroupLinkCaptainDefault, type GroupLinkRewardRow,
} from '@/features/group-rewards/contract';
import { formatOperationalDuration } from '@/features/whatsapp-groups/contract';
import { fetchGroupLinkRewards, GroupLinkRewardsApiError, setGroupLinkRewardRate } from '@/features/admin/lib/group-link-rewards-api';

export interface GroupLinkRewardCardView {
  ready: boolean;
  schemaReady: boolean;
  usageDuration: string;
  consumedMinutesText: string;
  /** Free-month minutes left out of the reward; empty when there are none. */
  freeMinutesText: string;
  contributingCaptains: number;
  hoursText: string;
  rateInput: string;
  defaultRateText: string;
  isCustomRate: boolean;
  isDirty: boolean;
  isInvalid: boolean;
  isSaving: boolean;
  dueText: string;
  currency: string;
  onRateChange: (value: string) => void;
  onSave: () => void;
  onResetToDefault: () => void;
}

export interface UseAdminGroupLinkRewardsResult {
  loading: boolean;
  /** Available-time minutes per group link; undefined until the figures arrive. */
  minutesByGroup: Record<string, { total: number; month: number }> | undefined;
  reload: () => Promise<void>;
  getCardView: (groupId: string) => GroupLinkRewardCardView;
  getCaptainDefault: (captainId: string) => GroupLinkCaptainDefault | null;
  getCaptainDefaultInfo: (captainId: string) => { hourRate: number; unitLabel: string } | null;
  parseRate: (input: string) => number | null;
  saveRateForNewLink: (groupId: string, hourRate: number | null) => Promise<void>;
}

const EMPTY_ROW: Omit<GroupLinkRewardRow, 'groupId'> = {
  consumedMinutes: 0, contributingCaptains: 0, defaultHourRate: 0, customHourRate: null, currencyAr: '', currencyEn: '',
};

export function useAdminGroupLinkRewards(isArabic: boolean): UseAdminGroupLinkRewardsResult {
  const t = useTranslations('adminGroupLinkRewards');
  const tUnits = useTranslations('adminWhatsappGroups');
  const { toast } = useToast();
  const [rows, setRows] = useState<Record<string, GroupLinkRewardRow>>({});
  const [captainDefaults, setCaptainDefaults] = useState<Record<string, GroupLinkCaptainDefault>>({});
  const [schemaReady, setSchemaReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestRef.current += 1; };
  }, []);

  const reload = useCallback(async () => {
    const req = ++requestRef.current;
    setLoading(true);
    try {
      const data = await fetchGroupLinkRewards(t('loadError'));
      if (!mountedRef.current || req !== requestRef.current) return;
      setRows(data.groups || {}); setCaptainDefaults(data.captainDefaults || {});
      setSchemaReady(data.schemaReady !== false); setLoaded(true);
    } catch (err: unknown) {
      if (!mountedRef.current || req !== requestRef.current) return;
      toast({ variant: 'destructive', title: t('loadError'), description: err instanceof Error ? err.message : undefined });
    } finally {
      if (mountedRef.current && req === requestRef.current) setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => { void reload(); }, [reload]);

  const persistRate = useCallback(async (groupId: string, hourRate: number | null) => {
    setSavingId(groupId);
    try {
      const saved = await setGroupLinkRewardRate({ id: groupId, hourRate }, t('saveError'));
      if (!mountedRef.current) return;
      setRows((prev) => (prev[groupId] ? { ...prev, [groupId]: { ...prev[groupId], customHourRate: saved } } : prev));
      setDrafts((prev) => { const next = { ...prev }; delete next[groupId]; return next; });
      toast({ title: t('saveSuccess') });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const code = err instanceof GroupLinkRewardsApiError ? err.errorCode : undefined;
      toast({ variant: 'destructive', title: t('saveError'), description: code === 'SCHEMA_NOT_READY' ? t('schemaNotReady') : err instanceof Error ? err.message : undefined });
    } finally {
      if (mountedRef.current) setSavingId(null);
    }
  }, [t, toast]);

  const unitLabels = useMemo(() => ({ hoursUnit: tUnits('hoursUnit'), minutesUnit: tUnits('minutesUnit'), secondsUnit: tUnits('secondsUnit') }), [tUnits]);

  const getCardView = useCallback((groupId: string): GroupLinkRewardCardView => {
    const row = rows[groupId] || { groupId, ...EMPTY_ROW };
    const savedRate = row.customHourRate ?? row.defaultHourRate;
    const draft = drafts[groupId];
    const rateInput = draft ?? formatRewardNumber(savedRate);
    const parsedDraft = draft === undefined ? savedRate : parseRewardHourRate(draft);
    const effectiveRate = parsedDraft ?? savedRate;
    const minutes = Math.floor(row.consumedMinutes);
    const free = Math.floor(row.freeMinutes ?? 0);
    const billable = Math.max(0, minutes - free);
    return {
      ready: loaded,
      schemaReady,
      usageDuration: loaded ? formatOperationalDuration(minutes * 60, unitLabels) : '…',
      consumedMinutesText: formatRewardNumber(billable, 0),
      freeMinutesText: free > 0 ? formatRewardNumber(free, 0) : '',
      contributingCaptains: row.contributingCaptains,
      hoursText: formatRewardNumber(consumedMinutesToHours(billable), 2),
      rateInput,
      defaultRateText: formatRewardNumber(row.defaultHourRate),
      isCustomRate: row.customHourRate !== null,
      isDirty: draft !== undefined && parsedDraft !== null && parsedDraft !== savedRate,
      isInvalid: draft !== undefined && parsedDraft === null,
      isSaving: savingId === groupId,
      dueText: formatRewardNumber(computeRewardDue(billable, effectiveRate)),
      currency: (isArabic ? row.currencyAr : row.currencyEn) || row.currencyAr || row.currencyEn,
      onRateChange: (value: string) => setDrafts((prev) => ({ ...prev, [groupId]: value })),
      onSave: () => { if (parsedDraft !== null) void persistRate(groupId, parsedDraft); },
      onResetToDefault: () => { void persistRate(groupId, null); },
    };
  }, [drafts, isArabic, loaded, persistRate, rows, savingId, schemaReady, unitLabels]);

  const minutesByGroup = useMemo(
    () => (loaded ? Object.fromEntries(Object.values(rows).map((r) => [r.groupId, { total: Math.floor(r.consumedMinutes), month: Math.floor(r.monthMinutes ?? 0) }])) : undefined),
    [loaded, rows],
  );

  const getCaptainDefault = useCallback((captainId: string) => captainDefaults[captainId] || null, [captainDefaults]);
  const getCaptainDefaultInfo = useCallback((captainId: string) => {
    const def = captainDefaults[captainId];
    if (!def) return null;
    const currency = (isArabic ? def.currencyAr : def.currencyEn) || def.currencyAr || def.currencyEn;
    return { hourRate: def.hourRate, unitLabel: currency ? t('perHourUnit', { currency }) : '' };
  }, [captainDefaults, isArabic, t]);

  const saveRateForNewLink = useCallback(async (groupId: string, hourRate: number | null) => {
    if (hourRate !== null) {
      try {
        await setGroupLinkRewardRate({ id: groupId, hourRate }, t('saveError'));
      } catch (err: unknown) {
        toast({ variant: 'destructive', title: t('saveError'), description: err instanceof Error ? err.message : undefined });
      }
    }
    await reload();
  }, [reload, t, toast]);

  return { loading, minutesByGroup, reload, getCardView, getCaptainDefault, getCaptainDefaultInfo, parseRate: parseRewardHourRate, saveRateForNewLink };
}

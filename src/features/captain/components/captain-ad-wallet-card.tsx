'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Award, Globe2, Layers, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { useCaptainAdWallet } from '../hooks/use-captain-ad-wallet';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

interface CaptainAdWalletCardProps {
  language: 'ar' | 'en';
}

const styles = {
  card: 'relative overflow-hidden rounded-3xl border border-teal-500/25 bg-[#0B0F19]/90 p-4 sm:p-5 shadow-xl backdrop-blur-xl',
  topLine: 'absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-teal-400/60 to-transparent',
  headerRow: 'mb-4 flex flex-wrap items-center justify-between gap-3',
  titleGroup: 'flex items-center gap-2.5',
  iconWrap: 'grid h-9 w-9 place-items-center rounded-xl border border-teal-500/30 bg-teal-500/10 text-teal-300',
  title: 'text-sm font-black text-white',
  subtitle: 'text-[11px] text-slate-400',
  badgeRow: 'mb-4 flex flex-wrap items-center gap-2',
  entitlementBadge: 'inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-950/35 px-2.5 py-1 text-[11px] font-bold text-emerald-200',
  refreshBtn: 'grid h-8 w-8 place-items-center rounded-xl border border-teal-500/30 bg-teal-500/10 text-teal-300 transition hover:bg-teal-500/20 disabled:opacity-50',
  grid: 'mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4',
  metricBox: 'rounded-2xl border border-white/[0.06] bg-[#0F172A]/90 p-3 space-y-1',
  metricLabel: 'flex items-center gap-1.5 text-[11px] font-bold text-slate-400',
  metricVal: 'text-lg font-black text-white font-mono',
  metricSub: 'text-[10px] text-teal-300/85',
  geoBar: 'mb-4 rounded-2xl border border-slate-700/70 bg-[#0F172A]/85 p-3 flex flex-wrap items-center justify-between gap-2',
  geoText: 'flex items-center gap-2 text-xs font-bold text-slate-200',
  geoTag: 'rounded-lg border border-blue-500/30 bg-blue-950/40 px-2 py-0.5 text-[10px] font-bold text-blue-200',
  listHeading: 'mb-2 text-xs font-black text-slate-300',
  slotList: 'grid grid-cols-1 gap-2 sm:grid-cols-2',
  slotCard: 'rounded-2xl border border-white/[0.06] bg-[#0F172A]/90 p-3 flex items-center justify-between gap-2',
  slotTitle: 'text-xs font-bold text-white truncate',
  slotMeta: 'text-[10px] text-slate-400 font-mono',
  waveTag: 'shrink-0 rounded-lg border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 text-[10px] font-black text-teal-300',
  emptyBox: 'rounded-2xl border border-white/[0.06] bg-[#0F172A]/70 p-4 text-center text-xs text-slate-400',
} as const;

export function CaptainAdWalletCard({ language }: CaptainAdWalletCardProps) {
  const t = useTranslations('captainAdWallet');
  const { isFeatureEnabled, wallet, isLoading, hasError, handleRefresh } = useCaptainAdWallet();

  const geoLabel = useMemo(
    () => (wallet ? (language === 'ar' ? wallet.geographicScopeLabel.ar : wallet.geographicScopeLabel.en) : ''),
    [wallet, language],
  );

  if (!isFeatureEnabled) return null;

  return (
    <section className={styles.card} aria-label={t('title')}>
      <div className={styles.topLine} />
      <div className={styles.headerRow}>
        <div className={styles.titleGroup}>
          <div className={styles.iconWrap}><Layers className="h-4 w-4" /></div>
          <div>
            <div className="flex items-center gap-1.5">
              <h3 className={styles.title}>{t('title')}</h3>
              <CqmHelpButton topic="captainAdWalletHelp" size="xs" />
            </div>
            <p className={styles.subtitle}>{t('subtitle')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={isLoading}
          aria-label={t('refreshLabel')}
          className={styles.refreshBtn}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className={styles.badgeRow}>
        <span className={styles.entitlementBadge}>
          <Award className="h-3.5 w-3.5 shrink-0" />
          {t('operationalRewardBadge')}
        </span>
        <span className={styles.geoTag}>{t('zeroAdTrappingBadge')}</span>
      </div>

      {hasError ? (
        <div className={styles.emptyBox}>{t('loadError')}</div>
      ) : !wallet ? (
        <div className={styles.emptyBox}>{isLoading ? t('loading') : t('emptyState')}</div>
      ) : (
        <>
          <div className={styles.grid}>
            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><Award className="h-3.5 w-3.5 text-emerald-400" />{t('capacityLabel')}</p>
              <p className={styles.metricVal}>{wallet.totalCapacity}</p>
              <p className={styles.metricSub}>{t('baseCapacityMeta', { count: wallet.baseCapacity })}</p>
            </div>

            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><Layers className="h-3.5 w-3.5 text-teal-400" />{t('activeSlotsLabel')}</p>
              <p className={styles.metricVal}>{wallet.filledSlotsCount}</p>
              <p className={styles.metricSub}>{t('emptySlotsMeta', { count: wallet.remainingEmptySlots })}</p>
            </div>

            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><Users className="h-3.5 w-3.5 text-teal-400" />{t('networkExpansionLabel')}</p>
              <p className={styles.metricVal}>+{wallet.extraExpansionSlots}</p>
              <p className={styles.metricSub}>
                {wallet.expansionConfigPendingApproval
                  ? t('expansionPendingTag')
                  : t('qualifiedNetworkCount', { count: wallet.qualifiedSubscribersCount })}
              </p>
            </div>

            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />{t('waveCycleLabel')}</p>
              <p className={styles.metricVal}>#{wallet.highestDoseWave}</p>
              <p className={styles.metricSub}>{t('uniformRiderDeliveryTag')}</p>
            </div>
          </div>

          <div className={styles.geoBar}>
            <div className={styles.geoText}>
              <Globe2 className="h-4 w-4 text-teal-300" />
              <span>{t('geoScopeLabel')}: {geoLabel}</span>
            </div>
            <span className={styles.geoTag}>{t('noDuplicateRuleTag')}</span>
          </div>

          <p className={styles.listHeading}>{t('activeAllocationsHeading')}</p>
          {wallet.allocations.length === 0 ? (
            <div className={styles.emptyBox}>{t('noActiveAllocations')}</div>
          ) : (
            <div className={styles.slotList}>
              {wallet.allocations.map((slot) => (
                <div key={slot.campaignId} className={styles.slotCard}>
                  <div className="min-w-0">
                    <p className={styles.slotTitle}>{slot.title || t('untitledCampaign')}</p>
                    <p className={styles.slotMeta}>{slot.geoScope}</p>
                  </div>
                  <span className={styles.waveTag}>{t('doseWaveTag', { wave: slot.doseWaveNumber })}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

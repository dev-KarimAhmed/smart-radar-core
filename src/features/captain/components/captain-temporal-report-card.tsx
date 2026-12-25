'use client';

import { useCallback, useMemo, type ChangeEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Activity, Award, Calendar, Car, Heart, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCaptainTemporalReport } from '../hooks/use-captain-temporal-report';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

interface CaptainTemporalReportCardProps {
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
  controls: 'flex items-center gap-2',
  select: 'rounded-xl border border-white/10 bg-[#0F172A] px-2.5 py-1.5 text-xs font-bold text-slate-200 focus:border-teal-400/50 focus:outline-none',
  refreshBtn: 'grid h-8 w-8 place-items-center rounded-xl border border-teal-500/30 bg-teal-500/10 text-teal-300 transition hover:bg-teal-500/20 disabled:opacity-50',
  banner: 'mb-4 flex items-center gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200',
  grid: 'mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3',
  metricBox: 'rounded-2xl border border-white/[0.06] bg-[#0F172A]/90 p-3 space-y-1',
  metricLabel: 'flex items-center gap-1.5 text-[11px] font-bold text-slate-400',
  metricVal: 'text-lg font-black text-white font-mono',
  metricSub: 'text-[10px] text-teal-300/80',
  vehicleBox: 'mb-4 rounded-2xl border border-slate-700/70 bg-[#0F172A]/80 p-3 flex flex-wrap items-center justify-between gap-2',
  vehicleTitle: 'flex items-center gap-2 text-xs font-bold text-slate-200',
  vehicleBadge: 'rounded-lg border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 text-[10px] font-bold text-teal-300',
  partsTitle: 'mb-2 text-xs font-black text-slate-300',
  partsGrid: 'grid grid-cols-2 gap-2 sm:grid-cols-4',
  partCard: 'rounded-2xl border border-white/[0.06] bg-[#0F172A]/90 p-2.5 space-y-1',
  partCardBest: 'rounded-2xl border border-emerald-500/40 bg-emerald-950/25 p-2.5 space-y-1',
  partHead: 'flex items-center justify-between text-[11px] font-bold text-white',
  bestTag: 'rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-black text-emerald-300',
  partMeta: 'text-[10px] text-slate-400 font-mono',
  partScore: 'text-sm font-black text-teal-300 font-mono',
  emptyBox: 'rounded-2xl border border-white/[0.06] bg-[#0F172A]/70 p-4 text-center text-xs text-slate-400',
} as const;

export function CaptainTemporalReportCard({ language }: CaptainTemporalReportCardProps) {
  const t = useTranslations('captainTemporalReport');
  const {
    isFeatureEnabled,
    monthOptions,
    selectedMonth,
    report,
    isLoading,
    hasError,
    handleSelectMonth,
    handleRefresh,
  } = useCaptainTemporalReport();

  const handleMonthChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      handleSelectMonth(e.target.value);
    },
    [handleSelectMonth],
  );

  const noticeText = useMemo(
    () => (report ? (language === 'ar' ? report.notice.ar : report.notice.en) : null),
    [report, language],
  );

  const govBannerText = useMemo(() => {
    const govDecision = report?.governanceStatus?.decision;
    if (govDecision === 'PROMOTION_FREEZE') return t('governanceFreezeBanner');
    if (govDecision === 'ELIGIBILITY_REVIEW') return t('governanceReviewBanner');
    if (govDecision === 'ONE_STEP_DEMOTE') return t('governanceDemoteBanner');
    return null;
  }, [report?.governanceStatus?.decision, t]);

  if (!isFeatureEnabled) return null;

  const ind = report?.indicators;

  return (
    <section className={styles.card} aria-label={t('title')}>
      <div className={styles.topLine} />
      <div className={styles.headerRow}>
        <div className={styles.titleGroup}>
          <div className={styles.iconWrap}><Calendar className="h-4 w-4" /></div>
          <div>
            <div className="flex items-center gap-1.5">
              <h3 className={styles.title}>{t('title')}</h3>
              <CqmHelpButton topic="captainTemporalReportHelp" size="xs" />
            </div>
            <p className={styles.subtitle}>{t('subtitle')}</p>
          </div>
        </div>
        <div className={styles.controls}>
          <select
            aria-label={t('monthSelectorLabel')}
            value={selectedMonth}
            onChange={handleMonthChange}
            className={styles.select}
          >
            {monthOptions.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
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
      </div>

      {hasError ? (
        <div className={styles.emptyBox}>{t('loadError')}</div>
      ) : !report || !ind ? (
        <div className={styles.emptyBox}>{isLoading ? t('loading') : t('emptyState')}</div>
      ) : (
        <>
          {noticeText ? (
            <div className={styles.banner}>
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300" />
              <span>{noticeText}</span>
            </div>
          ) : null}
          {govBannerText ? (
            <div className={styles.banner}>
              <ShieldCheck className="h-4 w-4 shrink-0 text-teal-300" />
              <span>{govBannerText}</span>
            </div>
          ) : null}

          <div className={styles.grid}>
            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><Activity className="h-3.5 w-3.5 text-teal-400" />{t('indicatorActivity')}</p>
              <p className={styles.metricVal}>{ind.fieldActivity.rawTrips}</p>
              <p className={styles.metricSub}>{t('normalizedTrips', { count: ind.fieldActivity.normalizedTrips })}</p>
            </div>

            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><Heart className="h-3.5 w-3.5 text-emerald-400" />{t('indicatorFavorites')}</p>
              <p className={styles.metricVal}>
                {ind.favoritesMovement.netDelta >= 0 ? `+${ind.favoritesMovement.netDelta}` : ind.favoritesMovement.netDelta}
              </p>
              <p className={styles.metricSub}>
                {t('favoritesBreakdown', { added: ind.favoritesMovement.added, removed: ind.favoritesMovement.removed })}
              </p>
              <p className={styles.metricSub}>
                {t('inviteWithdrawalsSummary', { count: ind.favoritesMovement.inviteWithdrawals })}
              </p>
            </div>

            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><ShieldCheck className="h-3.5 w-3.5 text-teal-400" />{t('indicatorCredibility')}</p>
              <p className={styles.metricVal}>{Math.round(ind.adCredibility.bayesianNormalized * 100)}%</p>
              <p className={styles.metricSub}>
                {t('credibilityCounts', { pos: ind.adCredibility.positiveCount, neg: ind.adCredibility.verifiedNegativeCount })}
              </p>
            </div>

            <div className={styles.metricBox}>
              <p className={styles.metricLabel}><Award className="h-3.5 w-3.5 text-emerald-400" />{t('indicatorRankTrajectory')}</p>
              <p className={styles.metricVal}>{ind.rankTrajectory.currentRank}</p>
              <p className={styles.metricSub}>
                {ind.rankTrajectory.monthStartNeutralActive
                  ? t('neutralMonthStart')
                  : t('bestTwoScore', { score: ind.rankTrajectory.bestTwoAverageScore })}
              </p>
            </div>
          </div>

          <div className={styles.vehicleBox}>
            <div className={styles.vehicleTitle}>
              <Car className="h-4 w-4 text-teal-300" />
              <span>{t('indicatorVehicleIsolated')}</span>
              <span className="font-mono text-xs text-slate-300">
                (+{ind.isolatedVehicleTrack.positiveCount} / -{ind.isolatedVehicleTrack.negativeCount})
              </span>
            </div>
            <span className={styles.vehicleBadge}>{t('vehicleZeroImpactBadge')}</span>
          </div>

          <p className={styles.partsTitle}>{t('fourPartsHeading')}</p>
          <div className={styles.partsGrid}>
            {report.parts.map((part) => (
              <div key={part.partNumber} className={part.includedInBestTwo ? styles.partCardBest : styles.partCard}>
                <div className={styles.partHead}>
                  <span>{t('partLabel', { part: part.partNumber })}</span>
                  {part.includedInBestTwo ? <span className={styles.bestTag}>{t('bestTwoTag')}</span> : null}
                </div>
                <p className={styles.partMeta}>{t('partDays', { start: part.window.startDay, end: part.window.endDay })}</p>
                <p className={styles.partScore}>{part.partScore.toFixed(1)}</p>
                <p className={styles.partMeta}>{t('partTrips', { trips: part.rawExecutedTrips })}</p>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

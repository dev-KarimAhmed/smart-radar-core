'use client';

import React from 'react';
import {
  ChevronDown,
  Clock,
  Info,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { User } from '@/core/types';
import { cn } from '@/lib/utils';
import { toHoursMinutes } from '../../types/driver-wallet-types';
import { resolveUserCurrency } from '@/shared/services/currency-label';
import type { CaptainAdPackage } from '../../services/captain-ads-package';
import { formatFreeMonthEnd } from '../../services/free-month-label';
import { LaunchPackageFreeTrialBanner } from './launch-package-free-trial-banner';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

interface DriverWalletBalanceCardProps {
  user: User | null;
  language: 'ar' | 'en';
  wallet: any;
  walletIsReady: boolean;
  walletIsMissing: boolean;
  walletHasError: boolean;
  isBalanceOpen: boolean;
  setIsBalanceOpen: React.Dispatch<React.SetStateAction<boolean>>;
  adPackage?: CaptainAdPackage;
  t: (key: string, values?: any) => string;
  onOpenAdPackage?: () => void;
}

export function DriverWalletBalanceCard({
  user,
  language,
  wallet,
  walletIsReady,
  walletIsMissing,
  walletHasError,
  isBalanceOpen,
  setIsBalanceOpen,
  adPackage,
  t,
  onOpenAdPackage,
}: DriverWalletBalanceCardProps) {
  const radarHourPrice = wallet.radarHourPrice || 1;
  const totalMinutes = wallet.totalUsableMinutes;
  const bonusMinutes = wallet.bonusMinutesRemaining || 0;
  const currencySymbol = resolveUserCurrency(user, language);
  const hourUnit = language === 'ar' ? 'ساعة' : 'hr';
  // During the free month nothing is deducted, so "0 hours" would wrongly read as "blocked".
  const freeMonthEnd = formatFreeMonthEnd(adPackage, language);
  const openUntilLabel = freeMonthEnd
    ? language === 'ar'
      ? `تشغيل مفتوح لحد ${freeMonthEnd}`
      : `Unlimited until ${freeMonthEnd}`
    : null;

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-3xl border border-cyan-500/25 bg-gradient-to-br from-slate-900/95 via-[#071324] to-[#040812] shadow-2xl backdrop-blur-xl transition-all duration-300',
        isBalanceOpen ? 'p-5 sm:p-7 space-y-6' : 'p-4 sm:p-5'
      )}
    >
      <CqmHelpButton topic="captainWalletBalance" size="xs" className="absolute top-3 end-3 z-20" />
      <div className="pointer-events-none absolute -left-20 -top-20 h-56 w-56 rounded-full bg-cyan-500/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-20 -right-20 h-56 w-56 rounded-full bg-emerald-500/15 blur-3xl" />

      {/* Clickable Header Dropdown Toggle */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setIsBalanceOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsBalanceOpen((prev) => !prev);
          }
        }}
        className={cn(
          'group relative z-10 flex w-full items-center justify-between cursor-pointer select-none transition-colors',
          isBalanceOpen ? 'border-b border-white/10 pb-4' : ''
        )}
        aria-expanded={isBalanceOpen}
        aria-label={t('balance')}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-cyan-400/30 bg-cyan-500/10 text-[#14F5D5] transition-transform duration-300 group-hover:scale-105 shadow-[0_0_15px_rgba(20,245,213,0.15)]">
            <Clock className="h-5 w-5" />
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-sm sm:text-base font-black text-white group-hover:text-cyan-300 transition-colors">
              {t('balance')}
            </h2>

            {/* Quick Summary Badges (Minutes Only) */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-0.5 text-xs font-mono font-bold text-[#14F5D5]">
                <Clock className="h-3 w-3" />
                <span>{openUntilLabel ?? (walletIsReady ? t('durationFormat', toHoursMinutes(totalMinutes)) : '...')}</span>
              </span>
              {bonusMinutes > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                  +{bonusMinutes} {language === 'ar' ? 'مكافأة' : 'bonus'}
                </span>
              ) : null}
              {adPackage?.status === 'ACTIVE' ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/30 bg-teal-500/15 px-2 py-0.5 text-[11px] font-bold text-teal-300">
                  <Sparkles className="h-3 w-3 text-[#14F5D5]" />
                  <span>{language === 'ar' ? 'العرض المجاني نشط (30 يوم)' : 'Free Trial (30 Days)'}</span>
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {radarHourPrice > 0 ? (
            <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-950/60 px-3 py-1 text-xs font-mono font-bold text-cyan-300">
              <Zap className="h-3.5 w-3.5 text-cyan-400" />
              <span>
                {t('hourlyRateCard')}: {radarHourPrice.toFixed(2)} {currencySymbol}/{hourUnit}
              </span>
            </span>
          ) : null}

          {/* Dropdown Chevron Toggle Icon */}
          <div
            className={cn(
              'flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-300 transition-all duration-300 group-hover:border-cyan-400/50 group-hover:bg-cyan-950/30 group-hover:text-cyan-300',
              isBalanceOpen ? 'rotate-180 border-cyan-500/40 bg-cyan-950/50 text-cyan-300' : ''
            )}
          >
            <ChevronDown className="h-4 w-4" />
          </div>
        </div>
      </div>

      {/* Dropdown Content */}
      {isBalanceOpen && (
        <div className="relative z-10 space-y-6 animate-in fade-in slide-in-from-top-2 duration-200">
          {radarHourPrice > 0 && (
            <div className="flex md:hidden items-center justify-end">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-950/60 px-3 py-1 text-xs font-mono font-bold text-cyan-300">
                <Zap className="h-3.5 w-3.5 text-cyan-400" />
                <span>
                  {t('hourlyRateCard')}: {radarHourPrice.toFixed(2)} {currencySymbol}/{hourUnit}
                </span>
                <span className="text-cyan-400/70 text-[11px]">
                  ({(radarHourPrice / 60).toFixed(3)} {currencySymbol}/{language === 'ar' ? 'د' : 'm'})
                </span>
              </span>
            </div>
          )}

          {/* Main Radar Minutes Display */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 rounded-2xl border border-cyan-500/20 bg-gradient-to-r from-cyan-950/40 via-slate-900/40 to-slate-900/60 p-5 shadow-inner">
            <div className="flex items-center gap-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-cyan-400/30 bg-cyan-500/10 text-cyan-300 shadow-[0_0_20px_rgba(20,245,213,0.2)]">
                <Clock className="h-7 w-7 text-[#14F5D5]" />
              </div>
              <div className="space-y-1">
                <div className="font-mono text-3xl sm:text-4xl font-black text-[#14F5D5] tracking-tight">
                  {openUntilLabel ?? (walletIsReady ? t('durationFormat', toHoursMinutes(totalMinutes)) : '...')}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-400 font-mono font-medium">
                    {openUntilLabel
                      ? language === 'ar'
                        ? `من غير خصم. رصيدك المحفوظ: ${totalMinutes} دقيقة`
                        : `No deduction. Saved balance: ${totalMinutes} mins`
                      : `(${totalMinutes} ${language === 'ar' ? 'دقيقة رادار للتشغيل' : 'operating radar mins'})`}
                  </span>
                  {bonusMinutes > 0 ? (
                    <span className="rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                      +{bonusMinutes} {language === 'ar' ? 'مكافأة' : 'bonus'}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            {radarHourPrice > 0 && (
              <div className="hidden sm:flex flex-col items-end justify-center border-r border-white/10 pr-6 space-y-1">
                <span className="text-xs text-slate-400">{t('hourlyRateCard')}</span>
                <span className="font-mono text-base font-bold text-cyan-300">
                  {radarHourPrice.toFixed(2)} {currencySymbol}/{hourUnit}
                </span>
                <span className="text-[11px] font-mono text-cyan-400/70">
                  ({(radarHourPrice / 60).toFixed(3)} {currencySymbol}/{language === 'ar' ? 'دقيقة' : 'min'})
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 rounded-2xl border border-cyan-500/20 bg-cyan-950/30 px-4 py-2.5 text-xs text-cyan-200/90 leading-relaxed">
            <Info className="h-4 w-4 shrink-0 text-cyan-400" />
            <span>
              {openUntilLabel
                ? language === 'ar'
                  ? 'خلال الشهر المجاني تقدر تفعّل «متاح» وتقفله براحتك من غير خصم. الخصم من رصيد الدقائق يبدأ بعد انتهاء العرض.'
                  : 'During the free month you can switch Available on and off with no deduction. Minutes are deducted only after it ends.'
                : t('rateLinkingNote')}
            </span>
          </div>

          {/* 30-Day Free Trial Notice & Countdown / Launch Package Banner */}
          {onOpenAdPackage && (
            <LaunchPackageFreeTrialBanner
              adPackage={adPackage}
              language={language}
              onOpenAdPackage={onOpenAdPackage}
            />
          )}

          {walletIsMissing || walletHasError ? (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
              <p className="font-bold">{walletIsMissing ? t('walletMissingTitle') : t('walletErrorTitle')}</p>
              <p className="mt-1 text-amber-200/80">{walletIsMissing ? t('walletMissingBody') : t('walletErrorBody')}</p>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

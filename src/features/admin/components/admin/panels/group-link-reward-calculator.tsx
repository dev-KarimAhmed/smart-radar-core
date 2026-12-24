'use client';

import { Calculator, Loader2, RotateCcw, Save } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { GroupLinkRewardCardView } from '@/features/admin/hooks/use-admin-group-link-rewards';

const styles = {
  box: 'bg-[#0B0F19] border border-teal-500/20 rounded-xl p-3 space-y-2.5 text-xs',
  titleRow: 'flex items-center justify-between gap-2',
  title: 'flex items-center gap-1.5 font-black text-teal-300',
  icon: 'w-4 h-4',
  hint: 'text-[10px] text-slate-400',
  formulaRow: 'flex items-center gap-1.5 flex-wrap text-slate-300 font-mono',
  formulaStrong: 'text-white font-black',
  rateRow: 'flex items-center gap-1.5 flex-wrap',
  rateLabel: 'text-slate-400 shrink-0',
  rateInput: 'bg-[#090e1a] border-white/15 text-white text-xs h-8 w-24 rounded-lg font-mono',
  rateInputInvalid: 'bg-[#090e1a] border-amber-500/60 text-white text-xs h-8 w-24 rounded-lg font-mono',
  currency: 'text-slate-400',
  saveBtn: 'bg-[#14B8A6] hover:bg-teal-400 text-[#0B0F19] font-black text-xs h-8 rounded-lg',
  resetBtn: 'border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-xs h-8 rounded-lg',
  btnIcon: 'w-3.5 h-3.5',
  spinner: 'w-3.5 h-3.5 animate-spin',
  dueRow: 'flex items-center justify-between gap-2 pt-2 border-t border-white/5',
  dueLabel: 'text-slate-300 font-bold',
  dueValue: 'text-base font-black text-emerald-400 font-mono',
  warn: 'text-[10px] text-amber-300',
} as const;

export interface GroupLinkRewardCalculatorProps {
  view: GroupLinkRewardCardView;
}

export function GroupLinkRewardCalculator({ view }: GroupLinkRewardCalculatorProps) {
  const t = useTranslations('adminGroupLinkRewards');
  return (
    <div className={styles.box}>
      <div className={styles.titleRow}>
        <span className={styles.title}><Calculator className={styles.icon} />{t('title')}</span>
        <span className={styles.hint}>{view.isCustomRate ? t('customRateHint', { rate: view.defaultRateText }) : t('defaultRateHint')}</span>
      </div>
      <div className={styles.formulaRow} dir="ltr">
        <span>{t('minutesShort', { minutes: view.consumedMinutesText })}</span>
        <span>=</span>
        <span className={styles.formulaStrong}>{t('hoursShort', { hours: view.hoursText })}</span>
        <span>×</span>
        <span>{view.rateInput || '0'}</span>
      </div>
      {view.freeMinutesText ? <p className={styles.warn}>{t('freeMinutesNote', { minutes: view.freeMinutesText })}</p> : null}
      <div className={styles.rateRow}>
        <span className={styles.rateLabel}>{t('rateLabel')}</span>
        <Input
          value={view.rateInput}
          inputMode="decimal"
          dir="ltr"
          disabled={!view.ready || view.isSaving}
          onChange={(e) => view.onRateChange(e.target.value)}
          className={view.isInvalid ? styles.rateInputInvalid : styles.rateInput}
        />
        <span className={styles.currency}>{view.currency}</span>
        {view.isDirty ? (
          <Button size="sm" disabled={view.isSaving || !view.schemaReady} onClick={view.onSave} className={styles.saveBtn}>
            {view.isSaving ? <Loader2 className={styles.spinner} /> : <Save className={styles.btnIcon} />}
            <span>{t('saveRate')}</span>
          </Button>
        ) : null}
        {view.isCustomRate && !view.isDirty ? (
          <Button size="sm" variant="outline" disabled={view.isSaving} onClick={view.onResetToDefault} className={styles.resetBtn}>
            {view.isSaving ? <Loader2 className={styles.spinner} /> : <RotateCcw className={styles.btnIcon} />}
            <span>{t('resetRate')}</span>
          </Button>
        ) : null}
      </div>
      {view.isInvalid ? <p className={styles.warn}>{t('invalidRate')}</p> : null}
      {!view.schemaReady ? <p className={styles.warn}>{t('schemaNotReady')}</p> : null}
      <div className={styles.dueRow}>
        <span className={styles.dueLabel}>{t('dueLabel')}</span>
        <span className={styles.dueValue} dir="ltr">{view.dueText} {view.currency}</span>
      </div>
    </div>
  );
}

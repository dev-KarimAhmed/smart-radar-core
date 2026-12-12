'use client';

import { Ban, Car, Check, CheckCircle2, Clock, Link2, Loader2, MapPin, MessageSquare, Unlink, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { MyGroupLinkCardView } from '../hooks/use-my-group-links';

const styles = {
  section: 'space-y-3',
  headerRow: 'flex items-center gap-2.5',
  headerIconWrap: 'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-teal-500/30 bg-teal-500/10 text-[#14F5D5]',
  icon: 'h-4 w-4',
  headerTitle: 'text-sm font-black text-white',
  headerSub: 'text-xs text-slate-400',
  list: 'grid grid-cols-1 lg:grid-cols-2 gap-3',
  card: 'bg-[#090e1a] border border-white/10 rounded-2xl overflow-hidden text-white',
  cardHeader: 'p-4 pb-3 border-b border-white/5 flex items-start justify-between gap-3',
  groupName: 'text-sm font-black text-white',
  zoneTag: 'inline-flex items-center gap-1 mt-1.5 text-[11px] font-bold text-teal-300 bg-teal-500/10 border border-teal-500/25 rounded-lg px-2 py-0.5',
  badgeActive: 'inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300 shrink-0',
  badgeInactive: 'inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-bold text-red-300 shrink-0',
  badgeIcon: 'w-3 h-3',
  content: 'p-4 pt-3 space-y-3',
  infoPanel: 'bg-[#0B0F19] border border-white/5 rounded-xl p-3 flex items-center justify-between gap-2 text-xs',
  infoLabel: 'text-slate-400',
  infoValue: 'text-slate-200 font-bold font-mono truncate max-w-[220px]',
  statsGrid: 'grid grid-cols-2 sm:grid-cols-4 gap-2',
  statTile: 'bg-[#0B0F19] border border-white/5 rounded-xl p-2.5 text-center',
  statValTeal: 'text-sm font-black text-teal-400 font-mono flex items-center justify-center gap-1',
  statValEmerald: 'text-sm font-black text-emerald-400 font-mono flex items-center justify-center gap-1',
  statValWhite: 'text-sm font-black text-white font-mono flex items-center justify-center gap-1',
  statLabel: 'text-[10px] text-slate-400 mt-0.5 block',
  statSub: 'text-[10px] text-slate-400 mt-0.5 block font-mono',
  actionsRow: 'flex items-center justify-between gap-2 flex-wrap',
  copyBtn: 'inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 h-8 text-xs text-slate-200 hover:bg-white/10 disabled:opacity-50',
  btnGroup: 'flex items-center gap-1.5 flex-wrap',
  unlinkBtn: 'inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 h-8 text-xs font-bold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50',
  unlinkConfirmBtn: 'inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/25 px-3 h-8 text-xs font-black text-amber-100 hover:bg-amber-500/35 disabled:opacity-50',
  confirmHint: 'text-[11px] text-amber-200/90 leading-relaxed',
  spinner: 'h-4 w-4 animate-spin',
  disabledNote: 'text-[11px] text-red-300/80 font-bold flex items-center gap-1',
} as const;

export interface HistoryMyGroupLogProps {
  cards: MyGroupLinkCardView[];
}

export function HistoryMyGroupLog({ cards }: HistoryMyGroupLogProps) {
  const t = useTranslations('whatsappGroupHistory');
  if (cards.length === 0) return null;
  return (
    <div className={styles.section} data-testid="history-my-group-log">
      <div className={styles.headerRow}>
        <div className={styles.headerIconWrap}><MessageSquare className={styles.icon} /></div>
        <div>
          <p className={styles.headerTitle}>{t('myGroupTitle')}</p>
          <p className={styles.headerSub}>{t('myGroupSubtitle')}</p>
        </div>
      </div>
      <div className={styles.list}>
        {cards.map(({ item, usageDuration, sharePath, isCopied, onCopyLink, isConfirmingUnlink, isUnlinking, onRequestUnlink, onConfirmUnlink, onCancelUnlink }) => {
          const isActive = item.status === 'ACTIVE';
          const zone = [item.governorateName, item.districtName].filter(Boolean).join(' • ');
          return (
            <div key={item.id} className={styles.card}>
              <div className={styles.cardHeader}>
                <div>
                  <p className={styles.groupName}>{item.groupName}</p>
                  {zone ? <span className={styles.zoneTag}><MapPin className={styles.badgeIcon} /><span>{zone}</span></span> : null}
                </div>
                <span className={isActive ? styles.badgeActive : styles.badgeInactive}>
                  {isActive ? <CheckCircle2 className={styles.badgeIcon} /> : <Ban className={styles.badgeIcon} />}
                  <span>{isActive ? t('myGroupStatusActive') : item.selfUnlinked ? t('myGroupStatusUnlinked') : t('myGroupStatusDisabled')}</span>
                </span>
              </div>
              <div className={styles.content}>
                <div className={styles.infoPanel}>
                  <span className={styles.infoLabel}>{t('myGroupLinkLabel')}</span>
                  <span className={styles.infoValue} dir="ltr">{sharePath}</span>
                </div>
                <div className={styles.statsGrid}>
                  <div className={styles.statTile}>
                    <span className={styles.statValWhite}><Car className={styles.badgeIcon} />{item.captainsCount}</span>
                    <span className={styles.statLabel}>{t('myGroupCaptains')}</span>
                    <span className={styles.statSub}>{t('myGroupActiveOps', { count: item.activeCaptainsCount })}</span>
                  </div>
                  <div className={styles.statTile}>
                    <span className={styles.statValEmerald}><Users className={styles.badgeIcon} />{item.ridersCount}</span>
                    <span className={styles.statLabel}>{t('myGroupRiders')}</span>
                    <span className={styles.statSub}>{t('myGroupActiveOps', { count: item.activeRidersCount })}</span>
                  </div>
                  <div className={styles.statTile}>
                    <span className={styles.statValTeal}><Clock className={styles.badgeIcon} />{usageDuration}</span>
                    <span className={styles.statLabel}>{t('myGroupCaptainsMinutes')}</span>
                    <span className={styles.statSub}>{t('myGroupCaptainsMinutesSub', { count: item.contributingCaptains })}</span>
                  </div>
                  <div className={styles.statTile}>
                    <span className={styles.statValWhite}>{item.qualifiedTripsCount}</span>
                    <span className={styles.statLabel}>{t('myGroupTrips')}</span>
                    <span className={styles.statSub}>{t('myGroupTotalJoined', { count: item.totalJoinedCount })}</span>
                  </div>
                </div>
                <div className={styles.actionsRow}>
                  <button type="button" disabled={!isActive} onClick={onCopyLink} className={styles.copyBtn}>
                    {isCopied ? <Check className={styles.icon} /> : <Link2 className={styles.icon} />}
                    <span>{isCopied ? t('myGroupCopied') : t('myGroupCopyLink')}</span>
                  </button>
                  {!isActive ? (
                    <span className={styles.disabledNote}><Ban className={styles.badgeIcon} />{item.selfUnlinked ? t('myGroupUnlinkedNote') : t('myGroupDisabledNote')}</span>
                  ) : isConfirmingUnlink ? (
                    <span className={styles.btnGroup}>
                      <button type="button" disabled={isUnlinking} onClick={onConfirmUnlink} className={styles.unlinkConfirmBtn}>
                        <Unlink className={styles.icon} /><span>{t('myGroupConfirmUnlink')}</span>
                      </button>
                      <button type="button" disabled={isUnlinking} onClick={onCancelUnlink} className={styles.copyBtn}>
                        <span>{t('myGroupCancel')}</span>
                      </button>
                    </span>
                  ) : (
                    <button type="button" disabled={isUnlinking} onClick={onRequestUnlink} className={styles.unlinkBtn}>
                      {isUnlinking ? <Loader2 className={styles.spinner} /> : <Unlink className={styles.icon} />}
                      <span>{t('myGroupUnlink')}</span>
                    </button>
                  )}
                </div>
                {isConfirmingUnlink ? <p className={styles.confirmHint}>{t('myGroupUnlinkHint')}</p> : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

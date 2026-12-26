'use client';

import { useState } from 'react';
import { Check, Copy, Loader2, RefreshCw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { LinksInviteKind } from '../services/links-invite-storage';
import type { LinksNetworkState } from '../hooks/use-links-network';
import { LinksCampaignsPanel } from './links-campaigns-panel';
import { LinksGroupPanel } from './links-group-panel';

const styles = {
  dialogContent: 'bg-[#090e1a] border border-teal-500/25 text-white w-[calc(100vw-1.5rem)] max-w-lg grid-cols-[minmax(0,1fr)] max-h-[85dvh] overflow-y-auto rounded-2xl p-4 sm:p-6',
  dialogHeader: 'space-y-1.5',
  dialogTitle: 'text-base font-black text-white',
  dialogDesc: 'text-xs text-slate-400 leading-relaxed',
  body: 'min-w-0 space-y-4 py-2',
  loadingRow: 'flex items-center justify-center gap-2 py-6 text-xs text-slate-400',
  spinner: 'h-4 w-4 animate-spin',
  errorBox: 'text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2',
  statsGrid: 'grid grid-cols-3 gap-2',
  statCard: 'rounded-xl border border-white/10 bg-[#0B0F19] p-3 text-center',
  statValue: 'block text-lg font-black text-[#14F5D5]',
  statLabel: 'block text-[10px] text-slate-400 leading-snug',
  linkCard: 'rounded-xl border border-white/10 bg-[#0B0F19] p-3 space-y-2',
  linkTitle: 'text-xs font-bold text-slate-200',
  linkHint: 'text-[11px] text-slate-400 leading-relaxed',
  linkRow: 'flex items-center gap-2',
  linkValue: 'min-w-0 flex-1 truncate rounded-lg bg-black/30 px-2 py-1.5 font-mono text-[10px] text-teal-200',
  iconBtn: 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#14B8A6]/30 bg-[#14B8A6]/10 text-[#14F5D5] transition hover:bg-[#14B8A6]/20 cursor-pointer',
  iconBtnDone: 'border-emerald-500/50 bg-emerald-500/20 text-emerald-300',
  icon: 'h-3.5 w-3.5',
  sectionTitle: 'text-xs font-bold text-slate-200',
  memberList: 'max-h-40 overflow-y-auto divide-y divide-white/5 rounded-xl border border-white/10 bg-[#0B0F19]',
  memberRow: 'flex items-center justify-between gap-2 px-3 py-2 text-xs',
  memberName: 'truncate font-bold',
  memberSerial: 'shrink-0 font-mono text-[11px] text-slate-400',
  emptyText: 'p-3 text-center text-[11px] text-slate-400',
  invitedBy: 'text-[11px] text-slate-400',
  tabs: 'grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-[#0B0F19] p-1',
  tab: 'rounded-lg py-1.5 text-[11px] font-bold text-slate-300 transition cursor-pointer',
  tabActive: 'bg-[#14B8A6] text-[#0B0F19]',
} as const;

interface LinksNetworkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isArabic: boolean;
  state: LinksNetworkState;
}

const KINDS: LinksInviteKind[] = ['RIDER', 'CAPTAIN'];

type Tab = 'links' | 'group' | 'ads';

export function LinksNetworkDialog({ open, onOpenChange, isArabic, state }: LinksNetworkDialogProps) {
  const [copiedKind, setCopiedKind] = useState<LinksInviteKind | null>(null);
  const [tab, setTab] = useState<Tab>('links');
  const { loading, network, links, error, renewLink } = state;
  const tabs: { id: Tab; label: string }[] = [
    { id: 'links', label: isArabic ? 'الروابط' : 'Links' },
    { id: 'group', label: isArabic ? 'مجموعتي' : 'My group' },
    { id: 'ads', label: isArabic ? 'الإعلانات' : 'Ads' },
  ];

  const copy = async (kind: LinksInviteKind) => {
    const url = links[kind];
    if (!url || typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(url);
    setCopiedKind(kind);
    window.setTimeout(() => setCopiedKind(null), 2500);
  };

  const kindTitle = (kind: LinksInviteKind) =>
    kind === 'RIDER' ? (isArabic ? 'رابط دعوة مستخدم' : 'User invite link') : (isArabic ? 'رابط دعوة كابتن معلن' : 'Advertising captain invite link');
  const kindHint = (kind: LinksInviteKind) =>
    kind === 'RIDER'
      ? (isArabic ? 'المستخدم بيتسجل من الرابط ده. هيبقى من جمهورك لما يضيفك للمفضلة بنفسه.' : 'Users sign up with this link. They join your audience only when they favorite you.')
      : (isArabic ? 'الكابتن المعلن اللي يتسجل من الرابط ده توصله دعوة لمجموعتك، ويدخلها لو وافق. ما بتاخدش أي صلاحية على حسابه.' : 'Advertising captains who sign up with this link are invited to your group and join if they agree. You get no control over their account.');

  const stats = [
    { value: network?.audience_size ?? 0, label: isArabic ? 'جمهورك (فضّلوك)' : 'Audience (favorited you)' },
    { value: network?.invited_riders ?? 0, label: isArabic ? 'مستخدمين دعيتهم' : 'Users invited' },
    { value: network?.invited_captains ?? 0, label: isArabic ? 'كباتن معلنين دعيتهم' : 'Advertising captains invited' },
  ];
  const members = network?.group_members ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={styles.dialogContent} dir={isArabic ? 'rtl' : 'ltr'}>
        <DialogHeader className={styles.dialogHeader}>
          <DialogTitle className={styles.dialogTitle}>{isArabic ? 'شبكتي' : 'My network'}</DialogTitle>
          <DialogDescription className={styles.dialogDesc}>
            {isArabic ? 'روابط الدعوة بتاعتك، ومين دخل من خلالك. مفيش أرقام تليفونات هنا.' : 'Your invite links and who joined through you. No phone numbers are shown.'}
          </DialogDescription>
        </DialogHeader>

        <div className={styles.tabs}>
          {tabs.map((item) => (
            <button key={item.id} type="button" onClick={() => setTab(item.id)} className={cn(styles.tab, tab === item.id ? styles.tabActive : undefined)}>
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'group' ? (
          <LinksGroupPanel isArabic={isArabic} />
        ) : tab === 'ads' ? (
          <LinksCampaignsPanel isArabic={isArabic} />
        ) : loading ? (
          <div className={styles.loadingRow}>
            <Loader2 className={styles.spinner} />
            <span>{isArabic ? 'جاري التحميل...' : 'Loading...'}</span>
          </div>
        ) : (
          <div className={styles.body}>
            {error && <div className={styles.errorBox}>{isArabic ? 'حصلت مشكلة في التحميل: ' : 'Could not load: '}{error}</div>}

            <div className={styles.statsGrid}>
              {stats.map((stat) => (
                <div key={stat.label} className={styles.statCard}>
                  <span className={styles.statValue}>{stat.value}</span>
                  <span className={styles.statLabel}>{stat.label}</span>
                </div>
              ))}
            </div>

            {KINDS.map((kind) => (
              <div key={kind} className={styles.linkCard}>
                <p className={styles.linkTitle}>{kindTitle(kind)}</p>
                <p className={styles.linkHint}>{kindHint(kind)}</p>
                <div className={styles.linkRow}>
                  <span className={styles.linkValue} dir="ltr">{links[kind] || '—'}</span>
                  <button type="button" onClick={() => void copy(kind)} disabled={!links[kind]} aria-label={isArabic ? 'نسخ' : 'Copy'} className={cn(styles.iconBtn, copiedKind === kind ? styles.iconBtnDone : undefined)}>
                    {copiedKind === kind ? <Check className={styles.icon} /> : <Copy className={styles.icon} />}
                  </button>
                  <button type="button" onClick={() => void renewLink(kind)} aria-label={isArabic ? 'رابط جديد' : 'New link'} title={isArabic ? 'إلغاء الرابط ده وعمل رابط جديد' : 'Revoke this link and make a new one'} className={styles.iconBtn}>
                    <RefreshCw className={styles.icon} />
                  </button>
                </div>
              </div>
            ))}

            <div>
              <p className={styles.sectionTitle}>{isArabic ? 'كباتن معلنين سجلوا من رابطك' : 'Advertising captains who joined through your link'}</p>
              <div className={styles.memberList}>
                {members.length === 0 ? (
                  <p className={styles.emptyText}>{isArabic ? 'لسه مفيش كباتن معلنين دخلوا من رابطك.' : 'No advertising captains joined through your link yet.'}</p>
                ) : (
                  members.map((member) => (
                    <div key={`${member.serial_id}-${member.joined_at}`} className={styles.memberRow}>
                      <span className={styles.memberName}>{member.name}</span>
                      <span className={styles.memberSerial}>{member.serial_id || ''}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {network?.invited_by && (
              <p className={styles.invitedBy}>
                {isArabic ? 'دخلت عن طريق: ' : 'You joined through: '}{network.invited_by.name} {network.invited_by.serial_id || ''}
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

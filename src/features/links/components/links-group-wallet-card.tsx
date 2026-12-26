'use client';

import { setCaptainGroupAdParticipation } from '@/features/referral/contract';
import type { LinksRpcResult } from '../services/links-api';
import type { LinksGroupAd, LinksGroupWallet } from '../services/links-group-api';
import { LinksGroupAdRow } from './links-group-ad-row';
import { linksPanelStyles } from './links-panel-styles';

const styles = {
  ...linksPanelStyles,
  members: 'max-h-36 overflow-y-auto divide-y divide-white/5',
  member: 'flex items-center justify-between gap-2 py-1.5 text-xs',
  serial: 'shrink-0 font-mono text-[11px] text-slate-400',
} as const;

interface LinksGroupWalletCardProps {
  wallet: LinksGroupWallet;
  ads: LinksGroupAd[];
  isArabic: boolean;
  busy: boolean;
  run: (action: () => Promise<LinksRpcResult>) => Promise<boolean>;
}

/** One group: its members, its shared ad seats and the ads running in it. */
export function LinksGroupWalletCard({ wallet, ads, isArabic, busy, run }: LinksGroupWalletCardProps) {
  const t = (ar: string, en: string) => (isArabic ? ar : en);
  const running = new Set(wallet.activeAds.map((item) => item.ad_id));
  const addable = ads.filter((ad) => ad.mine && !running.has(ad.ad_id));
  const set = (adId: string, join: boolean) => run(() => setCaptainGroupAdParticipation(adId, join, wallet.anchorId));

  return (
    <div className={styles.card}>
      <div className={styles.row}>
        <span className={styles.grow}>{wallet.layer === 'WHITE' ? t('المجموعة اللي أنا فيها', 'The group I joined') : t('مجموعتي', 'My own group')}</span>
        <span className={styles.badge}>{t('إعلانات: ', 'Ads: ')}{wallet.used} / {wallet.capacity}</span>
      </div>
      <p className={styles.hint}>
        {wallet.capacity === 0
          ? t('الإعلانات المشتركة بتفتح لما يبقى فيه كابتنين معلنين على الأقل من نفس اللواء.', 'Shared ads open once two advertising captains of the same district are in the group.')
          : `${t('كل كابتن معلن من نفس اللواء بيزود مكان لإعلان. مستخدمين المجموعة: ', 'Each advertising captain of your district adds one ad seat. Users reached: ')}${wallet.audience}`}
      </p>

      <div className={styles.members}>
        {wallet.members.length === 0 && <p className={styles.hint}>{wallet.layer === 'WHITE'
          ? t('الكابتن المعلن اللي دعاك لسه ما بدأش المجموعة. أول ما يبدأها هتظهروا لبعض.', 'The advertising captain who invited you has not started the group yet. You will see each other once they do.')
          : t('لسه مفيش كباتن معلنين هنا. ابعت رابط دعوة كابتن معلن من تبويب الروابط.', 'No advertising captains here yet. Send an advertising captain invite link from the links tab.')}</p>}
        {wallet.members.map((member) => (
          <div key={member.captain_id} className={styles.member}>
            <span className={styles.grow}>{member.display_name}{member.white_role === 'ANCHOR' ? t(' (صاحب الدعوة)', ' (invited you)') : ''}</span>
            <span className={styles.serial}>{member.serial_id || ''}</span>
          </div>
        ))}
      </div>

      {wallet.activeAds.map((item) => {
        const ad = ads.find((x) => x.ad_id === item.ad_id);
        const views = item.caller_opted_in && ad ? `${t(' · شافه ', ' · seen by ')}${ad.views}` : '';
        return (
          <LinksGroupAdRow key={item.ad_id} ad={ad} isArabic={isArabic} detail={`${t('كباتن معلنين مشاركين: ', 'Advertising captains carrying it: ')}${item.participants_count}${views}`}>
            <button type="button" disabled={busy} className={item.caller_opted_in ? styles.ghostBtn : styles.primaryBtn} onClick={() => void set(item.ad_id, !item.caller_opted_in)}>
              {item.caller_opted_in ? t('إيقاف مشاركتي', 'Stop') : t('شارك', 'Carry it')}
            </button>
          </LinksGroupAdRow>
        );
      })}

      {wallet.used < wallet.capacity && addable.map((ad) => (
        <LinksGroupAdRow key={ad.ad_id} ad={ad} isArabic={isArabic} detail={t('إعلانك، لسه مش في المجموعة', 'Your ad, not in the group yet')}>
          <button type="button" disabled={busy} className={styles.primaryBtn} onClick={() => void set(ad.ad_id, true)}>{t('ضيفه للمجموعة', 'Add to group')}</button>
        </LinksGroupAdRow>
      ))}
    </div>
  );
}

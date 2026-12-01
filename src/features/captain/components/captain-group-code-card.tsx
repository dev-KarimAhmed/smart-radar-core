'use client';

import React from 'react';
import { Check, Copy, Link2, Users } from 'lucide-react';
import type { User } from '@/core/types';
import { useToast } from '@/hooks/use-toast';
import { useCaptainProfileGroupCodes } from '@/features/whatsapp-groups/contract';

interface CaptainGroupCodeCardProps {
  user: User | null;
  language: 'ar' | 'en';
}

export function CaptainGroupCodeCard({ user, language }: CaptainGroupCodeCardProps) {
  const isArabic = language === 'ar';
  const { toast } = useToast();
  const { groups, copiedKey, copyValue } = useCaptainProfileGroupCodes(user?.uid);

  if (groups.length === 0) {
    return null;
  }

  const handleCopy = async (key: string, value: string, kind: 'code' | 'link') => {
    const ok = await copyValue(key, value);
    if (ok) {
      toast({
        title: isArabic
          ? kind === 'code'
            ? 'تم نسخ رمز المجموعة'
            : 'تم نسخ رابط المجموعة'
          : kind === 'code'
            ? 'Group code copied'
            : 'Group link copied',
        description: value,
      });
    } else {
      toast({
        variant: 'destructive',
        title: isArabic ? 'تعذّر النسخ' : 'Copy failed',
        description: isArabic ? 'يرجى نسخ الرمز يدوياً.' : 'Please copy the code manually.',
      });
    }
  };

  return (
    <div
      className="relative overflow-hidden rounded-3xl border border-teal-500/25 bg-[#0B0F19]/90 p-4 sm:p-5 shadow-xl backdrop-blur-xl"
      data-testid="captain-profile-whatsapp-group-card"
    >
      <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-[#14F5D5]/60 to-transparent" />

      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="grid h-8 w-8 place-items-center rounded-xl border border-teal-500/30 bg-teal-500/10 text-[#14F5D5]">
            <Users className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-black text-white">
              {isArabic ? 'رمز مجموعة الواتساب الخاصة بك' : 'Your WhatsApp Group Code'}
            </h3>
            <p className="text-[11px] text-slate-400">
              {isArabic
                ? 'شارك هذا الرمز أو الرابط مع أعضاء مجموعتك لربطهم بك.'
                : 'Share this code or link with your group members to link them to you.'}
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-2.5">
        {groups.map((group) => {
          const codeKey = `code:${group.groupId}`;
          const linkKey = `link:${group.groupId}`;
          const isActive = group.status === 'ACTIVE';

          return (
            <div
              key={group.groupId || group.groupCode}
              className="rounded-2xl border border-white/10 bg-black/45 p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white truncate">
                  {group.groupName || group.groupCode}
                </span>
                <span
                  className={
                    isActive
                      ? 'rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300'
                      : 'rounded-full border border-slate-600/50 bg-slate-800/60 px-2 py-0.5 text-[10px] font-bold text-slate-400'
                  }
                >
                  {isActive ? (isArabic ? 'نشط' : 'Active') : isArabic ? 'معطل' : 'Inactive'}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-500/20 bg-slate-950/70 px-3 py-2">
                <span
                  className="font-mono text-sm font-black tracking-wide text-[#14F5D5]"
                  dir="ltr"
                  data-testid="captain-profile-group-code-value"
                >
                  {group.groupCode}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopy(codeKey, group.groupCode, 'code')}
                    className="inline-flex items-center gap-1 rounded-lg border border-teal-500/30 bg-teal-500/15 px-2.5 py-1 text-[11px] font-bold text-[#14F5D5] transition hover:bg-teal-500/25"
                  >
                    {copiedKey === codeKey ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedKey === codeKey ? (isArabic ? 'تم النسخ' : 'Copied') : isArabic ? 'نسخ الرمز' : 'Copy Code'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy(linkKey, group.shareUrl, 'link')}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 transition hover:bg-emerald-500/25"
                  >
                    {copiedKey === linkKey ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
                    <span>{copiedKey === linkKey ? (isArabic ? 'تم النسخ' : 'Copied') : isArabic ? 'نسخ الرابط' : 'Copy Link'}</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

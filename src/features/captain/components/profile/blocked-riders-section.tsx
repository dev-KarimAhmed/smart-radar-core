import React, { useState } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2, ShieldAlert, ShieldCheck, UserX, Star, Phone, Ban, ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useBlockedRiders } from '../../hooks/use-blocked-riders';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

const styles = {} as const;

interface BlockedRidersSectionProps {
  isArabic: boolean;
}

export function BlockedRidersSection({ isArabic }: BlockedRidersSectionProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const {
    isLoadingBlocks,
    blockedRiders,
    confirmingUnblockId,
    setConfirmingUnblockId,
    handleUnblockRider,
    refreshBlockedRiders,
  } = useBlockedRiders(isArabic ? 'ar' : 'en');

  const handleToggle = () => {
    if (!isExpanded) {
      refreshBlockedRiders();
    }
    setIsExpanded(!isExpanded);
  };

  return (
    <Card className="relative overflow-hidden rounded-3xl border border-rose-500/20 bg-[#0B0F19]/90 shadow-2xl backdrop-blur-xl w-full">
      {/* Top glowing accent gradient */}
      <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-rose-500/50 to-transparent" />

      <CardHeader 
        className="p-4 sm:p-5 pb-3.5 sm:pb-3 cursor-pointer select-none transition-colors hover:bg-white/[0.02]" 
        onClick={handleToggle}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
          {/* Top on Mobile: Icon + Full Title */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-400 shadow-[0_0_15px_rgba(244,63,94,0.15)]">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <CardTitle className="flex items-center gap-2 text-base font-black text-white font-sans">
                <span>{isArabic ? 'الركاب المحظورون' : 'Blocked Riders'}</span>
                <CqmHelpButton topic="captainBlockedRiders" size="xs" />
              </CardTitle>
              <CardDescription className="hidden sm:block text-xs text-slate-400 mt-0.5 leading-relaxed font-sans">
                {isArabic
                  ? 'قائمة بالركاب المحظورين من استقبال طلباتهم'
                  : 'List of riders you blocked from receiving requests'}
              </CardDescription>
            </div>
          </div>

          {/* Bottom on Mobile: Subtitle + Badge + Chevron */}
          <div className="flex items-center justify-between sm:justify-end gap-2.5 pt-2 sm:pt-0 border-t border-white/[0.05] sm:border-0 shrink-0">
            <CardDescription className="sm:hidden text-xs text-slate-400 leading-relaxed font-sans truncate min-w-0 flex-1">
              {isArabic
                ? 'قائمة بالركاب المحظورين'
                : 'List of blocked riders'}
            </CardDescription>

            <div className="flex items-center gap-2 shrink-0">
              <span className="shrink-0 rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 sm:px-3 py-1 text-xs font-bold text-rose-300 flex items-center gap-1.5 shadow-sm font-mono">
                <Ban className="h-3 w-3 text-rose-400 shrink-0" />
                <span>{blockedRiders.length} {isArabic ? 'محظور' : 'blocked'}</span>
              </span>
              <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-rose-500/20 bg-rose-500/10 text-rose-400 transition-all hover:bg-rose-500/20 shrink-0">
                <ChevronDown className={cn("h-4 w-4 transition-transform duration-200", isExpanded && "rotate-180")} />
              </div>
            </div>
          </div>
        </div>
      </CardHeader>

      {isExpanded && (
        <CardContent className="p-5 pt-2">
          {isLoadingBlocks ? (
            <div className="flex items-center justify-center py-8 gap-2 text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin text-rose-400" />
              <span className="text-xs font-semibold">{isArabic ? 'جاري تحميل قائمة الحظر...' : 'Loading blocked list...'}</span>
            </div>
          ) : blockedRiders.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-black/20 p-4 sm:p-5 flex items-center gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[#14B8A6]/30 bg-[#14B8A6]/10 text-[#14F5D5] shadow-sm">
                <ShieldCheck className="h-5 w-5 stroke-[1.5]" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-slate-200">
                  {isArabic ? 'لا يوجد مستخدمون محظورون حالياً' : 'No blocked riders currently'}
                </p>
                <p className="text-[11px] text-slate-500 leading-relaxed mt-0.5">
                  {isArabic
                    ? 'سجلك نظيف، لم تقم بحظر أي مستخدم حتى الآن.'
                    : 'You have not blocked any riders yet.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {blockedRiders.map((rider) => (
                <div
                  key={rider.id}
                  className="group relative rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-transparent hover:border-rose-500/40 p-3.5 transition-all duration-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  {/* Right side: Rider identity */}
                  <div className="flex items-center gap-3 min-w-0 shrink-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/25 bg-rose-500/10 text-rose-400">
                      <UserX className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="font-black text-white text-sm truncate" dir="auto">
                        {rider.name}
                      </h5>
                      {rider.serialId && (
                        <span className="text-[10px] font-mono text-slate-400 bg-white/5 border border-white/10 px-1.5 py-0.5 rounded mt-0.5 inline-block">
                          #{rider.serialId}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Center: Rating & Phone */}
                  <div className="flex-1 min-w-0 flex items-center justify-around gap-3 text-xs bg-black/40 border border-white/5 rounded-xl px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                      <span className="text-slate-400 text-[11px]">{isArabic ? 'التقييم:' : 'Rating:'}</span>
                      <span className="font-bold text-amber-400 font-mono">{(Number(rider.rating) || 5).toFixed(1)}</span>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-slate-300 text-[11px]">
                      <Phone className="h-3 w-3 text-slate-500" />
                      <span>{rider.phone || (isArabic ? 'غير متوفر' : 'Unavailable')}</span>
                    </div>
                  </div>

                  {/* Left side: Action */}
                  <div className="shrink-0">
                    {confirmingUnblockId === rider.id ? (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => {
                            void handleUnblockRider(rider.id);
                            setConfirmingUnblockId(null);
                          }}
                          className="h-9 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-600/20 px-3 cursor-pointer"
                        >
                          {isArabic ? 'تأكيد إلغاء الحظر' : 'Confirm'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmingUnblockId(null)}
                          className="h-9 rounded-xl text-xs font-bold border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 px-3 cursor-pointer"
                        >
                          {isArabic ? 'تراجع' : 'Cancel'}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setConfirmingUnblockId(rider.id)}
                        className="h-9 px-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs font-bold text-rose-300 hover:bg-rose-500 hover:text-white transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>{isArabic ? 'إلغاء الحظر' : 'Unblock'}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

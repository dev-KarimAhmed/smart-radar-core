'use client';

import React from 'react';
import { Users } from 'lucide-react';

interface CorideSyncEntryPillProps {
  isArabic: boolean;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  className?: string;
}

export function CorideSyncEntryPill({ isArabic, onClick, active = true, disabled = false, className = '' }: CorideSyncEntryPillProps) {
  if (process.env.NEXT_PUBLIC_CORIDE_SYNC_ENABLED !== 'true') {
    return null;
  }

  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? (isArabic ? 'اشحن رصيدك أولاً لتفعيل المزامنة' : 'Top up your balance first to enable Sync') : undefined}
      onClick={() => { if (!disabled) onClick(); }}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-black backdrop-blur-md transition ${
        disabled
          ? 'cursor-not-allowed border-white/10 bg-[#0B0F19]/80 text-slate-500 opacity-45 shadow-none'
          : active
            ? 'cursor-pointer border-[#14B8A6]/50 bg-[#0B0F19]/95 text-[#14F5D5] shadow-[0_6px_22px_rgba(20,184,166,0.3)] hover:scale-105 hover:border-[#14F5D5]'
            : 'cursor-pointer border-white/15 bg-[#0B0F19]/85 text-slate-400 opacity-75 hover:opacity-100 hover:border-white/30 hover:text-slate-200'
      } ${className}`}
    >
      <Users className="h-4 w-4 shrink-0" />
      <span>{isArabic ? 'مزامنة وتشارك (Co-Ride)' : 'Co-Ride Sync'}</span>
    </button>
  );
}

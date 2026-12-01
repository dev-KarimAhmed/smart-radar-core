'use client';

import React from 'react';
import { MessageSquareText } from 'lucide-react';

interface QuickFaqTriggerButtonProps {
  isArabic?: boolean;
}

export function shouldShowForRiderRoute(pathname: string | null, userRole?: string | null): boolean {
  const path = pathname || '/';
  if (
    path.startsWith('/admin') ||
    path.startsWith('/captain') ||
    path.startsWith('/driver') ||
    path.startsWith('/advertiser') ||
    path.startsWith('/delegate') ||
    path.startsWith('/blocked-region') ||
    path.startsWith('/track')
  ) {
    return false;
  }
  if (path.startsWith('/login/rider') || path.startsWith('/register/rider') || path === '/register') {
    return true;
  }
  if (path.startsWith('/login') || path.startsWith('/register')) {
    return false;
  }
  if (path.startsWith('/rider')) {
    return true;
  }
  return String(userRole || '').toUpperCase() === 'RIDER';
}

export function QuickFaqTriggerButton({ isArabic = true }: QuickFaqTriggerButtonProps) {
  const label = isArabic ? 'المستشار الذكي' : 'Smart Advisor';
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent('toggle-quick-faq'))}
      aria-label={label}
      title={label}
      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#14B8A6]/50 bg-[#0B0F19] p-0 text-xs font-black text-[#14F5D5] shadow-md transition-all duration-300 hover:scale-105 hover:shadow-[0_0_15px_rgba(20,184,166,0.5)] active:scale-95 cursor-pointer sm:w-auto sm:gap-1.5 sm:px-3"
    >
      <MessageSquareText className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" />
      <span className="hidden whitespace-nowrap text-[11px] sm:inline">{label}</span>
    </button>
  );
}

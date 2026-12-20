'use client';

import React from 'react';
import { MessageSquareText, Globe2, UserCheck, Link2, Megaphone } from 'lucide-react';
import type { QuickFaqRole, QuickFaqScope } from '../types';

export function getQuickFaqScopeIcon(scope: QuickFaqScope) {
  if (scope === 'general') return Globe2;
  if (scope === 'referral') return Link2;
  if (scope === 'advertiser') return Megaphone;
  return UserCheck;
}

interface QuickFaqTriggerButtonProps {
  isArabic?: boolean;
}

export function getQuickFaqRoleForRoute(
  pathname: string | null,
  userRole?: string | null,
): QuickFaqRole | null {
  const path = pathname || '/';
  if (
    path.startsWith('/admin') ||
    path.startsWith('/advertiser') ||
    path.startsWith('/delegate') ||
    path.startsWith('/blocked-region') ||
    path.startsWith('/track') ||
    path.includes('/login/admin') ||
    path.includes('/login/advertiser') ||
    path.includes('/login/delegate')
  ) {
    return null;
  }

  if (path.startsWith('/login/rider') || path.startsWith('/register/rider') || path === '/register') {
    return 'rider';
  }
  if (path.startsWith('/login/driver') || path.startsWith('/register/driver')) {
    return 'captain';
  }
  if (path.startsWith('/login') || path.startsWith('/register')) {
    return null;
  }
  if (path.startsWith('/rider')) {
    return 'rider';
  }
  if (path.startsWith('/captain') || path.startsWith('/driver')) {
    return 'captain';
  }

  const roleUpper = String(userRole || '').toUpperCase();
  if (roleUpper === 'RIDER') return 'rider';
  if (roleUpper === 'CAPTAIN' || roleUpper === 'DRIVER') return 'captain';
  return null;
}

export function shouldShowFloatingQuickFaqTrigger(pathname: string | null): boolean {
  const path = pathname || '/';
  return (
    path.startsWith('/login/rider') ||
    path.startsWith('/register/rider') ||
    path === '/register' ||
    path.startsWith('/login/driver') ||
    path.startsWith('/register/driver') ||
    path.startsWith('/rider') ||
    path.startsWith('/captain') ||
    path.startsWith('/driver')
  );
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

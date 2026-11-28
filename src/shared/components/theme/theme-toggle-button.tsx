'use client';

import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { useLocale } from 'next-intl';
import { cn } from '@/lib/utils';
import { useTheme } from '@/shared/components/providers/theme-provider';

interface ThemeToggleButtonProps {
  className?: string;
  showLabel?: boolean;
}

export function ThemeToggleButton({ className, showLabel = false }: ThemeToggleButtonProps) {
  const { isLight, toggleTheme } = useTheme();
  const locale = useLocale();
  const isArabic = locale !== 'en';

  const label = isLight
    ? (isArabic ? 'الوضع الداكن' : 'Dark Mode')
    : (isArabic ? 'الوضع الفاتح' : 'Light Mode');

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-xl border border-app-border bg-app-muted px-2.5 py-1.5 text-app-fg transition hover:border-app-border-accent hover:text-app-accent active:scale-95 cursor-pointer sm:rounded-2xl sm:px-3 sm:py-2',
        className,
      )}
    >
      {isLight ? (
        <Moon className="h-4 w-4 shrink-0 text-app-accent" />
      ) : (
        <Sun className="h-4 w-4 shrink-0 text-amber-300" />
      )}
      {showLabel ? <span className="text-xs font-bold">{label}</span> : null}
    </button>
  );
}

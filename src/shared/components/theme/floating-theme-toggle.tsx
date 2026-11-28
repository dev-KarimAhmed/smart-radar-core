'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { ThemeToggleButton } from './theme-toggle-button';

const PAGES_WITH_HEADER_TOGGLE = new Set(['/', '/captain', '/rider', '/admin', '/register']);

export function FloatingThemeToggle() {
  const pathname = usePathname() || '/';
  if (PAGES_WITH_HEADER_TOGGLE.has(pathname)) {
    return null;
  }

  return (
    <div className="fixed bottom-4 end-4 z-[90]">
      <ThemeToggleButton className="shadow-lg backdrop-blur-md" />
    </div>
  );
}

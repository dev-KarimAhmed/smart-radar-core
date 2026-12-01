'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { QuickFaqRole } from '@/features/quick-faq/types';

interface QuickFaqRoleSelectProps {
  value: QuickFaqRole;
  onChange: (role: QuickFaqRole) => void;
  isArabic: boolean;
}

export function QuickFaqRoleSelect({ value, onChange, isArabic }: QuickFaqRoleSelectProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const options: Array<{ value: QuickFaqRole; label: string }> = [
    { value: 'rider', label: isArabic ? 'المستخدم (الراكب)' : 'User (Rider)' },
    { value: 'captain', label: isArabic ? 'الكابتن المعلن' : 'Captain' },
  ];

  const selectedLabel = options.find((opt) => opt.value === value)?.label ?? options[0].label;

  return (
    <div ref={containerRef} dir={isArabic ? 'rtl' : 'ltr'} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex h-9 min-w-[165px] items-center justify-between gap-2 rounded-xl border border-white/15 bg-black/40 px-3 text-xs font-bold text-white transition hover:border-[#14B8A6]/50 focus:outline-none focus:border-[#14B8A6]/60 cursor-pointer"
      >
        <span>{selectedLabel}</span>
        <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute top-full z-50 mt-1.5 w-full min-w-[165px] rounded-xl border border-emerald-900 bg-black p-1 text-white shadow-2xl shadow-black/50"
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-start text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'text-slate-200 hover:bg-emerald-500/10 hover:text-emerald-300'
                }`}
              >
                <span>{opt.label}</span>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

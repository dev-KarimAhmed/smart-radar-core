'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Layers, Pause, Play, Waves } from 'lucide-react';
import { cn } from '@/lib/utils';

export type AdLayoutMode = 'river' | 'layers';

interface AdStageControlsProps {
  layoutMode: AdLayoutMode;
  onChangeLayout: (mode: AdLayoutMode) => void;
  isPaused: boolean;
  onTogglePause: () => void;
  isArabic: boolean;
  hasMultipleAds: boolean;
}

export function AdStageControls({
  layoutMode,
  onChangeLayout,
  isPaused,
  onTogglePause,
  isArabic,
  hasMultipleAds,
}: AdStageControlsProps) {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const options: Array<{ value: AdLayoutMode; label: string; icon: React.ReactNode }> = [
    {
      value: 'river',
      label: isArabic ? 'عرض نهري' : 'River',
      icon: <Waves className="h-3.5 w-3.5 text-[#14F5D5]" />,
    },
    {
      value: 'layers',
      label: isArabic ? 'عرض طبقات' : 'Layers',
      icon: <Layers className="h-3.5 w-3.5 text-[#14F5D5]" />,
    },
  ];

  const activeOption = options.find((opt) => opt.value === layoutMode) ?? options[0];

  return (
    <div
      className="relative z-20 flex w-full items-center justify-between gap-2 px-3 pt-1 pb-0.5 sm:px-6"
      dir={isArabic ? 'rtl' : 'ltr'}
    >
      <div ref={dropdownRef} className="relative">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-haspopup="listbox"
          aria-expanded={open}
          className="inline-flex items-center gap-2 rounded-xl border border-[#14B8A6]/30 bg-[#111827]/85 px-3 py-1.5 text-[11px] sm:text-xs font-bold text-white shadow-sm backdrop-blur-md transition hover:border-[#14F5D5]/60 cursor-pointer"
        >
          {activeOption.icon}
          <span>{activeOption.label}</span>
          <ChevronDown
            className={cn('h-3.5 w-3.5 text-slate-400 transition-transform', open && 'rotate-180')}
          />
        </button>

        {open && (
          <div
            role="listbox"
            className="absolute top-full mt-1.5 start-0 z-30 min-w-[140px] overflow-hidden rounded-xl border border-[#14B8A6]/30 bg-[#0B1220]/95 p-1 shadow-[0_12px_30px_rgba(0,0,0,0.65)] backdrop-blur-xl"
          >
            {options.map((opt) => {
              const selected = opt.value === layoutMode;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onChangeLayout(opt.value);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[11px] sm:text-xs font-bold transition cursor-pointer text-start',
                    selected
                      ? 'bg-[#14B8A6]/20 text-[#14F5D5]'
                      : 'text-slate-200 hover:bg-white/[0.06]',
                  )}
                >
                  {opt.icon}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {hasMultipleAds && (
        <button
          type="button"
          onClick={onTogglePause}
          aria-pressed={isPaused}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] sm:text-xs font-bold backdrop-blur-md transition cursor-pointer',
            isPaused
              ? 'border-[#14F5D5]/70 bg-[#14B8A6]/20 text-[#14F5D5] shadow-[0_0_14px_rgba(20,245,213,0.22)]'
              : 'border-white/15 bg-[#111827]/85 text-slate-200 hover:border-[#14B8A6]/50 hover:text-white',
          )}
        >
          {isPaused ? (
            <>
              <Play className="h-3.5 w-3.5 fill-[#14F5D5] text-[#14F5D5]" />
              <span>{isArabic ? 'تشغيل' : 'Play'}</span>
            </>
          ) : (
            <>
              <Pause className="h-3.5 w-3.5" />
              <span>{isArabic ? 'إيقاف' : 'Pause'}</span>
            </>
          )}
        </button>
      )}
    </div>
  );
}

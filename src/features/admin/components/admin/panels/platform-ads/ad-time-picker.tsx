'use client';

import React, { useMemo, useState } from 'react';
import { Clock, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { styles as signUpStyles } from '@/features/auth/components/steps/personal-step.styles';
import { cn } from '@/lib/utils';

interface AdTimePickerProps {
  value: string; // 'HH:mm' or ''
  onChange: (val: string) => void;
  minTime?: string; // 'HH:mm'
  placeholder: string;
  isArabic: boolean;
}

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

export function AdTimePicker({
  value,
  onChange,
  minTime,
  placeholder,
  isArabic,
}: AdTimePickerProps) {
  const [open, setOpen] = useState(false);

  const [selHour, selMin] = useMemo(() => {
    if (!value || !value.includes(':')) return ['', ''];
    const [h, m] = value.split(':');
    return [h, m];
  }, [value]);

  const [minHour, minMin] = useMemo(() => {
    if (!minTime || !minTime.includes(':')) return [0, 0];
    const [h, m] = minTime.split(':').map(Number);
    return [Number.isFinite(h) ? h : 0, Number.isFinite(m) ? m : 0];
  }, [minTime]);

  const activeHour = selHour || String(minHour).padStart(2, '0');

  const handleNow = () => {
    const now = new Date();
    const nowStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const chosen = minTime && nowStr < minTime ? minTime : nowStr;
    onChange(chosen);
    setOpen(false);
  };

  const handleSelectHour = (h: string) => {
    const hNum = Number(h);
    let nextMin = selMin || '00';
    if (minTime && hNum === minHour && Number(nextMin) < minMin) {
      nextMin = String(minMin).padStart(2, '0');
    }
    onChange(`${h}:${nextMin}`);
  };

  const handleSelectMinute = (m: string) => {
    onChange(`${activeHour}:${m}`);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            signUpStyles.customSelectTrigger,
            'flex items-center justify-between gap-2 cursor-pointer',
            !value && 'text-slate-400',
          )}
        >
          <span className="truncate" dir="ltr">
            {value || placeholder}
          </span>
          {value ? (
            <X
              className="h-3.5 w-3.5 text-slate-400 hover:text-white shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
            />
          ) : (
            <Clock className="h-3.5 w-3.5 text-[#14F5D5] shrink-0" />
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="w-60 p-2.5 border-white/10 bg-[#0B1220] text-white shadow-2xl rounded-xl"
      >
        <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-white/10">
          <button
            type="button"
            onClick={handleNow}
            className="rounded-lg bg-[#14B8A6] px-2.5 py-1 text-[11px] font-black text-[#041315] hover:bg-[#2DD4BF] cursor-pointer"
          >
            {isArabic ? 'الآن (Now)' : 'Now'}
          </button>
          <span className="text-[11px] font-bold text-slate-400" dir="ltr">
            {value || '--:--'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2" dir="ltr">
          <div className="space-y-1">
            <p className="text-center text-[10px] font-bold text-slate-400">
              {isArabic ? 'ساعة' : 'Hour'}
            </p>
            <div className="max-h-40 overflow-y-auto space-y-0.5 pe-1">
              {HOURS.map((h) => {
                const disabled = Boolean(minTime && Number(h) < minHour);
                const selected = h === activeHour && Boolean(value);
                return (
                  <button
                    key={h}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleSelectHour(h)}
                    className={cn(
                      'w-full rounded-lg py-1 text-xs font-bold transition',
                      disabled
                        ? 'text-slate-600 opacity-30 line-through pointer-events-none'
                        : selected
                          ? 'bg-[#14B8A6] text-[#041315] font-black cursor-pointer'
                          : 'text-slate-200 hover:bg-[#14B8A6]/15 hover:text-[#14F5D5] cursor-pointer',
                    )}
                  >
                    {h}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <p className="text-center text-[10px] font-bold text-slate-400">
              {isArabic ? 'دقيقة' : 'Min'}
            </p>
            <div className="max-h-40 overflow-y-auto space-y-0.5 pe-1">
              {MINUTES.map((m) => {
                const disabled = Boolean(
                  minTime && Number(activeHour) === minHour && Number(m) < minMin,
                );
                const selected = m === selMin && Boolean(value);
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleSelectMinute(m)}
                    className={cn(
                      'w-full rounded-lg py-1 text-xs font-bold transition',
                      disabled
                        ? 'text-slate-600 opacity-30 line-through pointer-events-none'
                        : selected
                          ? 'bg-[#14B8A6] text-[#041315] font-black cursor-pointer'
                          : 'text-slate-200 hover:bg-[#14B8A6]/15 hover:text-[#14F5D5] cursor-pointer',
                    )}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

'use client';

import React, { useMemo, useState } from 'react';
import { format, parseISO, isValid } from 'date-fns';
import { Calendar as CalendarIcon, Clock, Globe, MapPin, X } from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  EGYPT_GOVERNORATE_ENTRIES,
  JORDAN_GOVERNORATE_ENTRIES,
} from '@/shared/utils/location/governorates-catalog';
import { styles as signUpStyles } from '@/features/auth/components/steps/personal-step.styles';
import { cn } from '@/lib/utils';
import { AdTimePicker } from './ad-time-picker';

interface AdTargetingFieldsProps {
  isArabic: boolean;
  country: string;
  region: string;
  targetDate: string;
  timeFrom: string;
  timeTo: string;
  onCountryChange: (v: string) => void;
  onRegionChange: (v: string) => void;
  onDateChange: (v: string) => void;
  onTimeFromChange: (v: string) => void;
  onTimeToChange: (v: string) => void;
}

const ALL_VALUE = '__ALL__';

export function AdTargetingFields({
  isArabic,
  country,
  region,
  targetDate,
  timeFrom,
  timeTo,
  onCountryChange,
  onRegionChange,
  onDateChange,
  onTimeFromChange,
  onTimeToChange,
}: AdTargetingFieldsProps) {
  const [calOpen, setCalOpen] = useState(false);

  const governorates = useMemo(() => {
    if (country === 'EG') return EGYPT_GOVERNORATE_ENTRIES;
    if (country === 'JO') return JORDAN_GOVERNORATE_ENTRIES;
    return [];
  }, [country]);

  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const todayStr = useMemo(() => format(todayStart, 'yyyy-MM-dd'), [todayStart]);
  const currentHm = useMemo(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }, []);
  const isTodayOrUnset = !targetDate || targetDate === todayStr;

  const parsedDate = useMemo(() => {
    if (!targetDate) return undefined;
    const d = parseISO(targetDate);
    return isValid(d) ? d : undefined;
  }, [targetDate]);

  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-3">
      <p className="text-[11px] font-bold text-[#14F5D5]">
        {isArabic
          ? 'الاستهداف الجغرافي والزمني (اختياري — اتركه فارغاً ليظهر للجميع في كل الأوقات)'
          : 'Optional Targeting & Schedule (leave empty to show everywhere anytime)'}
      </p>
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="flex flex-col gap-1 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1">
            <Globe className="h-3 w-3 text-[#14F5D5]" />
            {isArabic ? 'الدولة' : 'Country'}
          </span>
          <Select
            dir={isArabic ? 'rtl' : 'ltr'}
            value={country || ALL_VALUE}
            onValueChange={(val) => {
              onCountryChange(val === ALL_VALUE ? '' : val);
              onRegionChange('');
            }}
          >
            <SelectTrigger className={signUpStyles.customSelectTrigger}>
              <SelectValue placeholder={isArabic ? 'كل الدول' : 'All countries'} />
            </SelectTrigger>
            <SelectContent className={signUpStyles.customSelectContent}>
              <SelectItem value={ALL_VALUE} className={signUpStyles.customSelectItem}>
                {isArabic ? 'كل الدول' : 'All countries'}
              </SelectItem>
              <SelectItem value="JO" className={signUpStyles.customSelectItem}>
                {isArabic ? 'الأردن' : 'Jordan'}
              </SelectItem>
              <SelectItem value="EG" className={signUpStyles.customSelectItem}>
                {isArabic ? 'مصر' : 'Egypt'}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3 w-3 text-[#14F5D5]" />
            {isArabic ? 'المنطقة / المحافظة' : 'Governorate'}
          </span>
          <Select
            dir={isArabic ? 'rtl' : 'ltr'}
            value={region || ALL_VALUE}
            onValueChange={(val) => onRegionChange(val === ALL_VALUE ? '' : val)}
            disabled={!country}
          >
            <SelectTrigger className={signUpStyles.customSelectTrigger}>
              <SelectValue
                placeholder={
                  !country
                    ? isArabic ? 'اختر الدولة أولاً' : 'Select country first'
                    : isArabic ? 'كل المحافظات' : 'All governorates'
                }
              />
            </SelectTrigger>
            <SelectContent className={signUpStyles.customSelectContent}>
              <SelectItem value={ALL_VALUE} className={signUpStyles.customSelectItem}>
                {isArabic ? 'كل المحافظات' : 'All governorates'}
              </SelectItem>
              {governorates.map((g) => (
                <SelectItem key={g.key} value={g.nameAr} className={signUpStyles.customSelectItem}>
                  {isArabic ? g.nameAr : g.nameEn}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1">
            <CalendarIcon className="h-3 w-3 text-[#14F5D5]" />
            {isArabic ? 'اليوم' : 'Date'}
          </span>
          <Popover open={calOpen} onOpenChange={setCalOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  signUpStyles.customSelectTrigger,
                  'flex items-center justify-between gap-2 cursor-pointer',
                  !parsedDate && 'text-slate-400',
                )}
              >
                <span className="truncate">{parsedDate ? format(parsedDate, 'yyyy-MM-dd') : (isArabic ? 'اختر اليوم' : 'Pick date')}</span>
                {parsedDate ? (
                  <X
                    className="h-3.5 w-3.5 text-slate-400 hover:text-white shrink-0"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDateChange('');
                    }}
                  />
                ) : (
                  <CalendarIcon className="h-3.5 w-3.5 text-[#14F5D5] shrink-0" />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0 border-white/10 bg-[#0F172A] text-white shadow-2xl" align="start">
              <Calendar
                mode="single"
                selected={parsedDate}
                disabled={(date) => date < todayStart}
                onSelect={(date) => {
                  onDateChange(date ? format(date, 'yyyy-MM-dd') : '');
                  setCalOpen(false);
                }}
                className="bg-[#0F172A] text-white rounded-xl"
              />
            </PopoverContent>
          </Popover>
        </div>

        <div className="flex flex-col gap-1 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3 text-[#14F5D5]" />
            {isArabic ? 'من الساعة' : 'From'}
          </span>
          <AdTimePicker
            value={timeFrom}
            onChange={onTimeFromChange}
            minTime={isTodayOrUnset ? currentHm : undefined}
            placeholder={isArabic ? 'اختر الوقت' : 'Pick time'}
            isArabic={isArabic}
          />
        </div>

        <div className="flex flex-col gap-1 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3 text-[#14F5D5]" />
            {isArabic ? 'إلى الساعة' : 'To'}
          </span>
          <AdTimePicker
            value={timeTo}
            onChange={onTimeToChange}
            minTime={timeFrom || (isTodayOrUnset ? currentHm : undefined)}
            placeholder={isArabic ? 'اختر الوقت' : 'Pick time'}
            isArabic={isArabic}
          />
        </div>
      </div>
    </div>
  );
}

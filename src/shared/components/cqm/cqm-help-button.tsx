'use client';

import { useCallback, useMemo, useState, type MouseEvent } from 'react';
import { HelpCircle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

interface CqmHelpItem {
  label: string;
  desc: string;
}

interface CqmHelpButtonProps {
  topic: string;
  className?: string;
  size?: 'xs' | 'sm';
}

export function CqmHelpButton({ topic, className, size = 'sm' }: CqmHelpButtonProps) {
  const [open, setOpen] = useState(false);
  const t = useTranslations('cqm');
  const locale = useLocale();
  const isArabic = locale !== 'en';
  const dir = isArabic ? 'rtl' : 'ltr';

  const title = t(`${topic}.title`);
  const summary = t(`${topic}.summary`);
  const items = useMemo(() => {
    const rawItems = t.raw(`${topic}.items`) as CqmHelpItem[] | undefined;
    return Array.isArray(rawItems) ? rawItems : [];
  }, [t, topic]);

  const handleOpen = useCallback((e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(true);
  }, []);

  const handleStopPropagation = useCallback((e: MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        aria-label={isArabic ? `مساعدة: ${title}` : `Help: ${title}`}
        title={isArabic ? 'شرح ومساعدة' : 'Contextual help'}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full border border-teal-500/35 bg-teal-500/10 text-[#14F5D5] transition hover:bg-teal-500/20 hover:border-teal-400/60 active:scale-95 cursor-pointer',
          size === 'xs' ? 'h-5 w-5' : 'h-6 w-6',
          className,
        )}
      >
        <HelpCircle className={size === 'xs' ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          dir={dir}
          onClick={handleStopPropagation}
          className="max-w-md w-[94vw] rounded-3xl border border-teal-500/30 bg-[#0B0F19] text-white p-5 sm:p-6 shadow-2xl max-h-[85vh] overflow-y-auto"
        >
          <DialogHeader className="text-start space-y-2 pe-6">
            <div className="inline-flex w-fit items-center gap-1.5 rounded-full border border-teal-400/35 bg-teal-500/10 px-2.5 py-0.5 text-[11px] font-black text-[#14F5D5]">
              <HelpCircle className="h-3.5 w-3.5" />
              <span>{isArabic ? 'دليل الاستخدام السريع' : 'Quick Guide'}</span>
            </div>
            <DialogTitle className="text-base sm:text-lg font-black text-white">
              {title}
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-sm leading-relaxed text-slate-300 text-start">
              {summary}
            </DialogDescription>
          </DialogHeader>

          {items.length > 0 && (
            <ul className="mt-3 space-y-2.5">
              {items.map((item, idx) => (
                <li
                  key={idx}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-start"
                >
                  <span className="block text-xs font-black text-[#14F5D5] mb-0.5">
                    {item.label}
                  </span>
                  <span className="block text-xs leading-relaxed text-slate-300">
                    {item.desc}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

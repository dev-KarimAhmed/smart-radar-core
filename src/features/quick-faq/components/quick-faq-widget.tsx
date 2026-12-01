'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { HelpCircle, MessageSquareText, Globe2, UserCheck, ChevronRight, ChevronLeft, X } from 'lucide-react';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { useAuth } from '@/hooks/use-auth';
import type { QuickFaqItem, QuickFaqScope } from '../types';
import { shouldShowForRiderRoute } from './quick-faq-trigger-button';

export function QuickFaqWidget() {
  const pathname = usePathname();
  const { isArabic } = useDashboardLanguage();
  const { user } = useAuth();

  const [isOpen, setIsOpen] = useState(false);
  const [scope, setScope] = useState<QuickFaqScope | null>(null);
  const [selectedItem, setSelectedItem] = useState<QuickFaqItem | null>(null);
  const [items, setItems] = useState<QuickFaqItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const visible = shouldShowForRiderRoute(pathname, user?.role);
  const path = pathname || '/';
  const showFloatingTrigger =
    path.startsWith('/login/rider') || path.startsWith('/register/rider') || path === '/register';

  useEffect(() => {
    const handleToggle = () => setIsOpen((prev) => !prev);
    window.addEventListener('toggle-quick-faq', handleToggle);
    return () => window.removeEventListener('toggle-quick-faq', handleToggle);
  }, []);

  useEffect(() => {
    if (!visible || !isOpen || items.length > 0) return;
    let active = true;
    setLoading(true);
    setLoadError(false);
    fetch('/api/quick-faq?role=rider')
      .then((res) => {
        if (!res.ok) throw new Error('Failed');
        return res.json();
      })
      .then((data) => {
        if (active && Array.isArray(data?.items)) {
          setItems(data.items);
        } else if (active) {
          setLoadError(true);
        }
      })
      .catch(() => {
        if (active) setLoadError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible, isOpen, items.length, reloadNonce]);

  const scopedItems = useMemo(
    () => (scope ? items.filter((item) => item.scope === scope) : []),
    [items, scope],
  );

  if (!visible) return null;

  const BackIcon = isArabic ? ChevronRight : ChevronLeft;

  return (
    <>
      {showFloatingTrigger && (
        <button
          type="button"
          dir={isArabic ? 'rtl' : 'ltr'}
          onClick={() => setIsOpen((prev) => !prev)}
          aria-label={isArabic ? 'المستشار الذكي' : 'Smart Advisor'}
          className="fixed bottom-4 left-4 z-[9990] inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#14B8A6]/45 bg-[#0B0F19]/95 p-0 text-xs font-black text-[#14F5D5] shadow-xl backdrop-blur-md transition hover:scale-105 cursor-pointer sm:h-auto sm:w-auto sm:gap-2 sm:px-3.5 sm:py-2.5"
        >
          <MessageSquareText className="h-4 w-4 shrink-0" />
          <span className="hidden sm:inline">{isArabic ? 'المستشار الذكي' : 'Smart Advisor'}</span>
        </button>
      )}

      {isOpen && (
        <div
          dir={isArabic ? 'rtl' : 'ltr'}
          className={`fixed z-[9995] flex max-h-[75vh] w-[92vw] max-w-sm flex-col overflow-hidden rounded-3xl border border-[#14B8A6]/35 bg-[#0B0F19] text-white shadow-2xl ${
            showFloatingTrigger ? 'bottom-16 left-4' : 'bottom-20 start-4'
          }`}
        >
          <div className="flex items-center justify-between border-b border-white/10 bg-[#111827] px-4 py-3">
            <div className="flex items-center gap-2">
              <HelpCircle className="h-4 w-4 text-[#14F5D5]" />
              <span className="text-xs sm:text-sm font-black">
                {isArabic ? 'المستشار الذكي' : 'Smart Advisor'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="rounded-full p-1 text-slate-300 hover:bg-white/10 cursor-pointer"
              aria-label={isArabic ? 'إغلاق' : 'Close'}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {!scope ? (
              <div className="space-y-3">
                <div className="rounded-2xl border border-[#14B8A6]/25 bg-[#14B8A6]/10 p-3 text-xs leading-relaxed text-slate-200">
                  {isArabic
                    ? 'مرحباً بك. اختر القسم الذي تود الاستفسار عنه لعرض الأسئلة المعتمدة وإجاباتها فوراً:'
                    : 'Welcome. Choose a category below to view approved questions and instant answers:'}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setScope('general');
                    setSelectedItem(null);
                  }}
                  className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-start transition hover:border-[#14B8A6]/50 cursor-pointer"
                >
                  <Globe2 className="h-5 w-5 shrink-0 text-[#14F5D5]" />
                  <div>
                    <p className="text-xs sm:text-sm font-black text-white">
                      {isArabic ? 'أسئلة عامة عن المنصة' : 'General Platform Questions'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {isArabic ? 'فكرة المشروع، الصفر عمولة، الخصوصية، وتثبيت التطبيق' : 'Platform concept, 0% commission, privacy & PWA install'}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setScope('role_specific');
                    setSelectedItem(null);
                  }}
                  className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-start transition hover:border-[#14B8A6]/50 cursor-pointer"
                >
                  <UserCheck className="h-5 w-5 shrink-0 text-[#14F5D5]" />
                  <div>
                    <p className="text-xs sm:text-sm font-black text-white">
                      {isArabic ? 'أسئلة تخص حسابك ورحلاتك' : 'Your Account & Trips'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {isArabic ? 'طلب الرحلة، العروض، الكباتن المفضلون، السجل والأمان' : 'Ride requests, offers, favorite captains, history & safety'}
                    </p>
                  </div>
                </button>
              </div>
            ) : selectedItem ? (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => setSelectedItem(null)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#14F5D5] hover:underline cursor-pointer"
                >
                  <BackIcon className="h-3.5 w-3.5" />
                  <span>{isArabic ? 'العودة إلى قائمة الأسئلة' : 'Back to questions'}</span>
                </button>

                <div className="rounded-2xl border border-[#14B8A6]/35 bg-[#14B8A6]/15 p-3.5 text-sm sm:text-base font-black leading-relaxed text-white text-start">
                  {isArabic ? selectedItem.questionAr : selectedItem.questionEn || selectedItem.questionAr}
                </div>

                <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-sm sm:text-[15px] leading-7 text-slate-100 whitespace-pre-line text-start">
                  {isArabic ? selectedItem.answerAr : selectedItem.answerEn || selectedItem.answerAr}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setScope(null)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#14F5D5] hover:underline cursor-pointer"
                >
                  <BackIcon className="h-3.5 w-3.5" />
                  <span>{isArabic ? 'تغيير القسم' : 'Change category'}</span>
                </button>

                {loading ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    {isArabic ? 'جاري تحميل الأسئلة...' : 'Loading questions...'}
                  </p>
                ) : loadError ? (
                  <div className="py-6 text-center space-y-2">
                    <p className="text-xs text-rose-300">
                      {isArabic ? 'تعذر تحميل الأسئلة حالياً.' : 'Failed to load questions.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setReloadNonce((n) => n + 1)}
                      className="rounded-lg border border-[#14B8A6]/40 px-3 py-1 text-xs font-bold text-[#14F5D5] hover:bg-[#14B8A6]/10 cursor-pointer"
                    >
                      {isArabic ? 'إعادة المحاولة' : 'Retry'}
                    </button>
                  </div>
                ) : scopedItems.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    {isArabic ? 'لا توجد أسئلة مضافة في هذا القسم حالياً.' : 'No questions added in this category yet.'}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {scopedItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedItem(item)}
                        className="w-full rounded-xl border border-white/10 bg-white/[0.04] p-3.5 text-start text-sm font-bold leading-relaxed text-slate-100 transition hover:border-[#14B8A6]/50 cursor-pointer"
                      >
                        {isArabic ? item.questionAr : item.questionEn || item.questionAr}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

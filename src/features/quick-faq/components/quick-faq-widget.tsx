'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { HelpCircle, MessageSquareText, ChevronRight, ChevronLeft, X } from 'lucide-react';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { useAuth } from '@/hooks/use-auth';
import { QUICK_FAQ_SCOPES_BY_ROLE, type QuickFaqItem, type QuickFaqRole, type QuickFaqScope } from '../types';
import { getQuickFaqRoleForRoute, getQuickFaqScopeIcon, shouldShowFloatingQuickFaqTrigger } from './quick-faq-trigger-button';
import { QuickFaqAiChat } from './quick-faq-ai-chat';
export function QuickFaqWidget() {
  const pathname = usePathname();
  const { isArabic } = useDashboardLanguage();
  const { user } = useAuth();

  const [isOpen, setIsOpen] = useState(false);
  const [tab, setTab] = useState<'faq' | 'ai'>('faq');
  const [scope, setScope] = useState<QuickFaqScope | null>(null);
  const [selectedItem, setSelectedItem] = useState<QuickFaqItem | null>(null);
  const [items, setItems] = useState<QuickFaqItem[]>([]);
  const [loadedRole, setLoadedRole] = useState<QuickFaqRole | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const activeRole = getQuickFaqRoleForRoute(pathname, user?.role);
  const showFloatingTrigger = shouldShowFloatingQuickFaqTrigger(pathname);
  const isRiderDashboard = Boolean(pathname?.startsWith('/rider'));

  useEffect(() => {
    const handleToggle = () => setIsOpen((prev) => !prev);
    window.addEventListener('toggle-quick-faq', handleToggle);
    return () => window.removeEventListener('toggle-quick-faq', handleToggle);
  }, []);

  useEffect(() => {
    if (activeRole && loadedRole && activeRole !== loadedRole) {
      setItems([]);
      setScope(null);
      setSelectedItem(null);
      setLoadedRole(null);
    }
  }, [activeRole, loadedRole]);

  useEffect(() => {
    if (!activeRole || !isOpen) return;
    if (loadedRole === activeRole && items.length > 0 && reloadNonce === 0) return;

    let active = true;
    setLoading(true);
    setLoadError(false);
    fetch(`/api/quick-faq?role=${activeRole}`)
      .then((res) => { if (!res.ok) throw new Error('Failed'); return res.json(); })
      .then((data) => {
        if (active && Array.isArray(data?.items)) { setItems(data.items); setLoadedRole(activeRole); }
        else if (active) setLoadError(true);
      })
      .catch(() => { if (active) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [activeRole, isOpen, loadedRole, items.length, reloadNonce]);

  const scopedItems = useMemo(
    () => (scope ? items.filter((item) => item.scope === scope) : []),
    [items, scope],
  );

  if (!activeRole) return null;

  const BackIcon = isArabic ? ChevronRight : ChevronLeft;
  const scopeOptions = QUICK_FAQ_SCOPES_BY_ROLE[activeRole];
  const horizontalPos = isArabic ? 'right-4' : 'left-4';
  const modalSmHorizontalPos = isArabic ? 'sm:right-4' : 'sm:left-4';

  return (
    <>
      {showFloatingTrigger && (
        <button
          type="button"
          dir={isArabic ? 'rtl' : 'ltr'}
          onClick={() => setIsOpen((prev) => !prev)}
          aria-label={isArabic ? 'المستشار الذكي' : 'Smart Advisor'}
          className={`fixed bottom-20 sm:bottom-4 ${horizontalPos} z-[9990] ${isRiderDashboard ? 'inline-flex md:hidden' : 'inline-flex'} h-11 items-center justify-center gap-1.5 rounded-full border border-[#14B8A6]/50 bg-[#0B0F19]/95 px-3.5 text-xs font-black text-[#14F5D5] shadow-[0_6px_22px_rgba(20,184,166,0.35)] backdrop-blur-md transition hover:scale-105 cursor-pointer sm:py-2.5`}
        >
          <MessageSquareText className="h-4 w-4 shrink-0" />
          <span>{isArabic ? 'المستشار الذكي' : 'Smart Advisor'}</span>
        </button>
      )}

      {isOpen && (
        <div
          dir={isArabic ? 'rtl' : 'ltr'}
          style={{ backgroundColor: '#0B0F19' }}
          className={`fixed z-[9995] flex flex-col overflow-hidden bg-[#0B0F19] text-white shadow-2xl inset-0 w-full max-w-none h-[100dvh] max-h-[100dvh] rounded-none border-0 sm:inset-auto sm:h-auto sm:max-h-[75vh] sm:w-[92vw] sm:max-w-sm sm:rounded-3xl sm:border sm:border-[#14B8A6]/35 ${
            showFloatingTrigger ? `sm:bottom-16 ${modalSmHorizontalPos}` : `sm:bottom-20 ${modalSmHorizontalPos}`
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

          <div className="flex items-center gap-2 border-b border-white/10 bg-[#0d1322] px-4 py-2">
            {(['faq', 'ai'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`flex-1 rounded-xl py-1.5 text-xs font-black transition cursor-pointer ${
                  tab === t ? 'bg-[#14B8A6] text-[#06111f]' : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                {t === 'faq'
                  ? isArabic ? 'أسئلة سريعة' : 'Quick FAQ'
                  : isArabic ? 'مساعدك الذكي' : 'Smart Assistant'}
              </button>
            ))}
          </div>

          <div style={{ backgroundColor: '#0B0F19' }} className="flex flex-1 flex-col min-h-0 overflow-y-auto bg-[#0B0F19] p-4 space-y-3">
            {tab === 'ai' ? (
              <QuickFaqAiChat isArabic={isArabic} activeRole={activeRole} />
            ) : !scope ? (
              <div className="space-y-3">
                <div className="rounded-2xl border border-[#14B8A6]/25 bg-[#14B8A6]/10 p-3 text-xs leading-relaxed text-slate-200 text-start">
                  {isArabic
                    ? 'مرحباً بك. اختر القسم الذي تود الاستفسار عنه لعرض الأسئلة المعتمدة وإجاباتها فوراً:'
                    : 'Welcome. Choose a category below to view approved questions and instant answers:'}
                </div>

                {scopeOptions.map((opt) => {
                  const Icon = getQuickFaqScopeIcon(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setScope(opt.value);
                        setSelectedItem(null);
                      }}
                      className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-start transition hover:border-[#14B8A6]/50 cursor-pointer"
                    >
                      <Icon className="h-5 w-5 shrink-0 text-[#14F5D5]" />
                      <div>
                        <p className="text-xs sm:text-sm font-black text-white">
                          {isArabic ? opt.labelAr : opt.labelEn}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {isArabic ? opt.descAr : opt.descEn}
                        </p>
                      </div>
                    </button>
                  );
                })}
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

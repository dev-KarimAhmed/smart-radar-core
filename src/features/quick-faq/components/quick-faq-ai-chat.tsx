'use client';

import React, { useState } from 'react';
import { Building2, UserCheck, Send, Loader2, ChevronRight, ChevronLeft } from 'lucide-react';
import { supabase } from '@/lib/supabase-client';

type ScopeChoice = 'business' | 'personal';

interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  followUpQuestions?: string[];
}

interface QuickFaqAiChatProps {
  isArabic: boolean;
  activeRole?: 'rider' | 'captain';
}

export function QuickFaqAiChat({ isArabic, activeRole }: QuickFaqAiChatProps) {
  const [scopeChoice, setScopeChoice] = useState<ScopeChoice | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const BackIcon = isArabic ? ChevronRight : ChevronLeft;

  const submitQuery = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query || !scopeChoice || sending) return;

    const userMsg: ChatMessage = { id: `${Date.now()}-u`, sender: 'user', text: query };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      const token = sessionData?.session?.access_token;

      const res = await fetch('/api/ai-assistant/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          query,
          scopeChoice,
          sessionId,
          roleHint: activeRole,
          language: isArabic ? 'ar' : 'en',
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setMessages((prev) => [
          ...prev,
          {
            id: `${Date.now()}-e`,
            sender: 'assistant',
            text:
              data?.error ||
              (isArabic
                ? 'تعذر الاتصال بالمساعد الذكي حالياً. تأكد من تشغيل خدمة RAG وإعداد المفاتيح.'
                : 'Could not reach the Smart Assistant right now.'),
          },
        ]);
        return;
      }

      if (data.sessionId) setSessionId(data.sessionId);
      const followUps = Array.isArray(data.followUpQuestions)
        ? data.followUpQuestions.filter((q: unknown): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, 4)
        : [];
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          sender: 'assistant',
          text: String(data.answer || ''),
          followUpQuestions: followUps,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-e`,
          sender: 'assistant',
          text: isArabic ? 'حدث خطأ في الاتصال بالخادم.' : 'Network error.',
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    void submitQuery(input);
  };

  if (!scopeChoice) {
    return (
      <div className="space-y-3">
        <div className="rounded-2xl border border-[#14B8A6]/25 bg-[#14B8A6]/10 p-3 text-xs leading-relaxed text-slate-200 text-start">
          {isArabic
            ? 'اختر نوع الاستفسار قبل كتابة سؤالك:'
            : 'Choose what you want to ask about before typing:'}
        </div>

        <button
          type="button"
          onClick={() => {
            setScopeChoice('business');
            setMessages([]);
          }}
          className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-start transition hover:border-[#14B8A6]/50 cursor-pointer"
        >
          <Building2 className="h-5 w-5 shrink-0 text-[#14F5D5]" />
          <div>
            <p className="text-xs sm:text-sm font-black text-white">
              {isArabic ? 'عن المنصة والبيزنس' : 'About the Business'}
            </p>
            <p className="text-[11px] text-slate-400">
              {isArabic
                ? 'أسئلة عن القواعد والسياسات وآلية عمل المنصة'
                : 'Questions about platform rules, policies, and how it works'}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setScopeChoice('personal');
            setMessages([]);
          }}
          className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-start transition hover:border-[#14B8A6]/50 cursor-pointer"
        >
          <UserCheck className="h-5 w-5 shrink-0 text-[#14F5D5]" />
          <div>
            <p className="text-xs sm:text-sm font-black text-white">
              {isArabic ? 'استفسار خاص بك' : 'Personal Inquiry'}
            </p>
            <p className="text-[11px] text-slate-400">
              {isArabic
                ? 'أسئلة مرتبطة ببيانات حسابك ورصيدك ورحلاتك'
                : 'Questions about your account, balance, and trips'}
            </p>
          </div>
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={() => setScopeChoice(null)}
          className="inline-flex items-center gap-1 text-xs font-bold text-[#14F5D5] hover:underline cursor-pointer"
        >
          <BackIcon className="h-3.5 w-3.5" />
          <span>{isArabic ? 'تغيير نوع الاستفسار' : 'Change topic'}</span>
        </button>
        <span className="rounded-full bg-[#14B8A6]/15 px-2.5 py-0.5 text-[10px] font-bold text-[#14F5D5]">
          {scopeChoice === 'business'
            ? isArabic ? 'عن المنصة' : 'Business'
            : isArabic ? 'حسابك الشخصي' : 'Personal'}
        </span>
      </div>

      <div className="flex-1 min-h-[160px] sm:max-h-64 space-y-2 overflow-y-auto rounded-2xl border border-white/10 bg-black/30 p-3">
        {messages.length === 0 && (
          <p className="py-8 text-center text-xs text-slate-400">
            {isArabic ? 'اكتب سؤالك بالأسفل وسيرد عليك مساعدك الذكي فوراً.' : 'Type your question below.'}
          </p>
        )}
        {messages.map((m, idx) => {
          const isLatestAssistant =
            m.sender === 'assistant' &&
            idx === messages.length - 1 &&
            !sending &&
            Array.isArray(m.followUpQuestions) &&
            m.followUpQuestions.length > 0;
          return (
            <div key={m.id} className="space-y-1.5">
              <div
                className={`rounded-xl px-3 py-2 text-xs sm:text-sm leading-relaxed whitespace-pre-line text-start ${
                  m.sender === 'user'
                    ? 'ms-6 bg-[#14B8A6]/20 text-white font-bold'
                    : 'me-4 bg-white/[0.06] text-slate-100'
                }`}
              >
                {m.text}
              </div>
              {isLatestAssistant && (
                <div className="me-4 flex flex-wrap gap-1.5 pt-0.5">
                  {m.followUpQuestions!.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void submitQuery(q)}
                      className="rounded-full border border-[#14B8A6]/35 bg-[#14B8A6]/10 px-2.5 py-1 text-[11px] font-bold text-[#14F5D5] transition hover:border-[#14F5D5] hover:bg-[#14B8A6]/20 cursor-pointer text-start"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {sending && (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#14F5D5]" />
            <span>{isArabic ? 'جاري البحث والتحليل...' : 'Thinking...'}</span>
          </div>
        )}
      </div>

      <form onSubmit={handleSend} className="mt-auto flex shrink-0 items-center gap-2 pt-1">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={500}
          placeholder={isArabic ? 'اكتب سؤالك هنا...' : 'Type your question...'}
          className="flex-1 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs sm:text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#14B8A6]"
        />
        <button
          type="submit"
          disabled={!input.trim() || sending}
          aria-label={isArabic ? 'إرسال' : 'Send'}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#14B8A6] text-[#06111f] transition hover:bg-[#2DD4BF] disabled:opacity-50 cursor-pointer"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}

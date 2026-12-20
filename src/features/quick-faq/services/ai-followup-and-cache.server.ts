type ScopeChoice = 'business' | 'personal';
type RoleSector = 'rider' | 'captain' | null;

interface CachedAiEntry {
  answer: string;
  sources: unknown[];
  followUpQuestions: string[];
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 500;
const BUSINESS_TTL_MS = 30 * 60 * 1000; // 30 minutes
const PERSONAL_TTL_MS = 5 * 60 * 1000; // 5 minutes

const aiResponseCache = new Map<string, CachedAiEntry>();

export function normalizeAiQuery(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[؟?!.,،؛:"'()\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildAiCacheKey(params: {
  query: string;
  scopeChoice: ScopeChoice;
  roleSector: RoleSector;
  userId?: string | null;
}): string {
  const owner = params.scopeChoice === 'personal' ? params.userId || 'anon' : 'public';
  const sector = params.roleSector || 'all';
  return `${params.scopeChoice}:${sector}:${owner}:${normalizeAiQuery(params.query)}`;
}

export function getCachedAiAnswer(key: string): CachedAiEntry | null {
  const entry = aiResponseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    aiResponseCache.delete(key);
    return null;
  }
  return entry;
}

export function setCachedAiAnswer(
  key: string,
  scopeChoice: ScopeChoice,
  data: { answer: string; sources: unknown[]; followUpQuestions: string[] },
): void {
  if (!data.answer?.trim()) return;
  if (aiResponseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = aiResponseCache.keys().next().value;
    if (oldestKey) aiResponseCache.delete(oldestKey);
  }
  const ttl = scopeChoice === 'personal' ? PERSONAL_TTL_MS : BUSINESS_TTL_MS;
  aiResponseCache.set(key, {
    answer: data.answer,
    sources: data.sources,
    followUpQuestions: data.followUpQuestions,
    expiresAt: Date.now() + ttl,
  });
}

export function clearAiResponseCache(): void {
  aiResponseCache.clear();
}

interface TopicBank {
  keywords: RegExp;
  ar: string[];
  en: string[];
}

const TOPIC_BANKS: TopicBank[] = [
  {
    keywords: /(رتب|الرتب|برونز|فضي|ذهبي|بلاتيني|ماسي|ترقي|rank|tier|silver|gold|bronze|platinum|diamond)/i,
    ar: [
      'ما هي رتبتي الحالية؟',
      'ما الرتب المتوفرة ومميزات كل رتبة؟',
      'كيف أرفع رتبتي في المنصة؟',
      'ما شروط الترقية للرتبة الأعلى؟',
      'هل تؤثر الرتبة على أولوية الظهور في الرادار؟',
    ],
    en: [
      'What is my current rank?',
      'What ranks exist and what are their benefits?',
      'How can I upgrade my rank faster?',
      'What are the requirements to reach a higher tier?',
      'Does my rank affect radar visibility priority?',
    ],
  },
  {
    keywords: /(رحل|مشوار|طلب|مكتمل|الرحلات|trip|ride|completed|order)/i,
    ar: [
      'كم عدد رحلاتي المكتملة؟',
      'كيف يتم احتساب تسعيرة الرحلة؟',
      'ما شروط قبول أو إلغاء الرحلة؟',
      'كيف أتابع حالة رحلاتي؟',
      'ما هي خطوات بدء وإنهاء الرحلة؟',
    ],
    en: [
      'How many completed trips do I have?',
      'How is the trip fare calculated?',
      'What are the rules for accepting or canceling a trip?',
      'How can I track my trips status?',
      'What are the steps to start and finish a trip?',
    ],
  },
  {
    keywords: /(ساع|رصيد|باقة|شحن|محفظ|دفع|cliq|زين|أورنج|balance|hours|wallet|package|credit)/i,
    ar: [
      'كم ساعة متبقية في رصيدي؟',
      'كيف أشحن الرصيد أو أفعّل باقة؟',
      'ما الباقات المتاحة للكباتن؟',
      'متى يتم احتساب ساعات التشغيل؟',
      'ما هي طرق الدفع المتاحة للشحن؟',
    ],
    en: [
      'How many radar hours do I have left?',
      'How can I top up my balance or package?',
      'What packages are available for captains?',
      'When are operating hours deducted?',
      'What payment methods are supported for top-up?',
    ],
  },
  {
    keywords: /(تقييم|نقاط|مناع|حظر|إلغاء|الغاء|rating|score|immunity|ban|cancel)/i,
    ar: [
      'ما هو تقييمي الحالي؟',
      'كيف أحافظ على جودة حسابي؟',
      'ما تأثير الإلغاء المتكرر على الحساب؟',
      'كيف أرفع تقييمي في المنصة؟',
      'ما الأسباب التي قد تؤدي إلى تقييد الحساب؟',
    ],
    en: [
      'What is my current rating?',
      'How do I keep my account in good standing?',
      'How do repeated cancellations affect my account?',
      'How can I improve my platform rating?',
      'What actions can lead to account restrictions?',
    ],
  },
  {
    keywords: /(إحال|احال|دعو|مندوب|عمول|كود|referral|invite|delegate|commission)/i,
    ar: [
      'كيف أستفيد من برنامج الدعوات؟',
      'ما شروط استحقاق مكافأة الدعوة؟',
      'أين أجد رمز أو رابط الدعوة الخاص بي؟',
      'كم عدد الدعوات المسجلة لدي؟',
      'متى تُضاف مكافآت الدعوات إلى الحساب؟',
    ],
    en: [
      'How does the referral program work?',
      'What are the conditions to earn referral rewards?',
      'Where can I find my referral code or link?',
      'How many referrals do I have?',
      'When are referral rewards credited to my account?',
    ],
  },
];

export function generateFollowUpQuestions(params: {
  query: string;
  answer: string;
  scopeChoice: ScopeChoice;
  isArabic: boolean;
}): string[] {
  const combined = `${params.query} ${params.answer}`;
  const normQuery = normalizeAiQuery(params.query);

  const matchedBank = TOPIC_BANKS.find((bank) => bank.keywords.test(combined));
  let candidates: string[];

  if (matchedBank) {
    candidates = params.isArabic ? matchedBank.ar : matchedBank.en;
  } else if (params.scopeChoice === 'personal') {
    candidates = params.isArabic
      ? ['ما هي رتبتي الحالية؟', 'كم عدد رحلاتي المكتملة؟', 'كم ساعة متبقية في رصيدي؟', 'ما هو تقييمي الحالي؟', 'كم عدد الدعوات المسجلة لدي؟']
      : ['What is my current rank?', 'How many completed trips do I have?', 'How many hours do I have left?', 'What is my current rating?', 'How many referrals do I have?'];
  } else {
    candidates = params.isArabic
      ? ['ما الرتب المتوفرة ومميزات كل رتبة؟', 'كيف يتم احتساب تسعيرة الرحلة؟', 'كيف أشحن الرصيد أو أفعّل باقة؟', 'كيف أستفيد من برنامج الدعوات؟', 'ما شروط قبول أو إلغاء الرحلة؟']
      : ['What ranks exist and what are their benefits?', 'How is the trip fare calculated?', 'How do I top up my balance?', 'How does the referral system work?', 'What are the rules for accepting or canceling a trip?'];
  }

  return candidates
    .filter((q) => {
      const normCandidate = normalizeAiQuery(q);
      return normCandidate !== normQuery && !normQuery.includes(normCandidate) && !normCandidate.includes(normQuery);
    })
    .slice(0, 4);
}

export type QuickFaqRole = 'rider' | 'captain';

export type QuickFaqScope =
  | 'general'
  | 'role_specific'
  | 'referral'
  | 'advertiser'
  | 'captain_user';

export interface QuickFaqScopeMeta {
  value: QuickFaqScope;
  labelAr: string;
  labelEn: string;
  descAr: string;
  descEn: string;
}

export const QUICK_FAQ_SCOPES_BY_ROLE: Record<QuickFaqRole, QuickFaqScopeMeta[]> = {
  rider: [
    {
      value: 'general',
      labelAr: 'أسئلة عامة عن المنصة',
      labelEn: 'General Platform Questions',
      descAr: 'فكرة المشروع، الصفر عمولة، الخصوصية، وتثبيت التطبيق',
      descEn: 'Platform concept, 0% commission, privacy & PWA install',
    },
    {
      value: 'role_specific',
      labelAr: 'أسئلة تخص حسابك ورحلاتك',
      labelEn: 'Your Account & Trips',
      descAr: 'طلب الرحلة، العروض، الكباتن المفضلون، السجل والأمان',
      descEn: 'Ride requests, offers, favorite captains, history & safety',
    },
  ],
  captain: [
    {
      value: 'general',
      labelAr: 'العام',
      labelEn: 'General Platform',
      descAr: 'فكرة المشروع، الصفر عمولة، الخصوصية، وتثبيت التطبيق',
      descEn: 'Platform concept, 0% commission, privacy & PWA install',
    },
    {
      value: 'referral',
      labelAr: 'الرابط',
      labelEn: 'Referral Link',
      descAr: 'رابط الكابتن المعلن، إحالة المستخدمين، والترشيح للمفضلة',
      descEn: 'Captain referral link, user referrals & favorite nominations',
    },
    {
      value: 'advertiser',
      labelAr: 'المعلن',
      labelEn: 'Advertiser & Ads',
      descAr: 'رفع الإعلانات، الرتب، المحفظة، النواة الإعلانية، والتسويق',
      descEn: 'Ad uploads, ranks, wallet, ad-core & commercial marketing',
    },
    {
      value: 'captain_user',
      labelAr: 'المستخدم',
      labelEn: 'Users & Operations',
      descAr: 'فرص الرادار، التعامل مع المستخدمين، غرفة التحكم، والعقد',
      descEn: 'Radar opportunities, user interactions, dashboard & contract',
    },
  ],
};

export function isValidQuickFaqScope(value: unknown): value is QuickFaqScope {
  return (
    value === 'general' ||
    value === 'role_specific' ||
    value === 'referral' ||
    value === 'advertiser' ||
    value === 'captain_user'
  );
}

export interface QuickFaqItem {
  id: string;
  role: QuickFaqRole;
  scope: QuickFaqScope;
  questionAr: string;
  answerAr: string;
  questionEn: string;
  answerEn: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateQuickFaqInput {
  role: QuickFaqRole;
  scope: QuickFaqScope;
  questionAr: string;
  answerAr: string;
  questionEn?: string;
  answerEn?: string;
  sortOrder?: number;
  isActive?: boolean;
}

export interface UpdateQuickFaqInput {
  role?: QuickFaqRole;
  scope?: QuickFaqScope;
  questionAr?: string;
  answerAr?: string;
  questionEn?: string;
  answerEn?: string;
  sortOrder?: number;
  isActive?: boolean;
}

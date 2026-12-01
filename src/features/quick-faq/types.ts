export type QuickFaqRole = 'rider' | 'captain';

export type QuickFaqScope = 'general' | 'role_specific';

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

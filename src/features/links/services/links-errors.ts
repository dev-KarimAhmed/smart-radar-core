// رسائل مفهومة لأكواد الرفض القادمة من دوال القطاع.
const MESSAGES: Record<string, [ar: string, en: string]> = {
  policy_not_configured: ['الإدارة لسه ما حددتش الأرقام لرتبتك.', 'The administration has not set the numbers for your rank yet.'],
  rank_not_eligible: ['رتبتك لا تسمح بالإجراء ده.', 'Your rank does not allow this.'],
  founder_not_eligible: ['رتبتك الحالية لا تسمح بقبول أعضاء.', 'Your current rank cannot approve members.'],
  publish_quota_exhausted: ['خلصت حصة النشر للفترة دي.', 'Publishing quota used up for this period.'],
  participation_quota_exhausted: ['خلصت حصة المشاركة للفترة دي.', 'Participation quota used up for this period.'],
  nucleus_full: ['النواة وصلت للحد الأقصى.', 'The nucleus is full.'],
  nucleus_frozen: ['النواة موقوفة من الإدارة.', 'The administration froze this nucleus.'],
  already_founded: ['عندك نواة بالفعل.', 'You already founded a nucleus.'],
  already_requested: ['طلبك موجود بالفعل.', 'You already asked to join.'],
  invalid_name: ['الاسم من 3 إلى 60 حرف.', 'The name must be 3 to 60 characters.'],
  invalid_campaign: ['راجع العنوان والرابط (https) والمدة.', 'Check the title, the https link and the duration.'],
  not_eligible: ['الإعلان ده غير متاح للمشاركة.', 'This ad is not open to you.'],
  sector_disabled: ['القطاع مقفول حالياً.', 'This feature is off right now.'],
};

export function linksErrorMessage(code: string | undefined, isArabic: boolean): string {
  const message = code ? MESSAGES[code] : undefined;
  if (message) return message[isArabic ? 0 : 1];
  return isArabic ? 'ما قدرناش ننفذ الطلب، حاول تاني.' : 'Could not complete the request, try again.';
}

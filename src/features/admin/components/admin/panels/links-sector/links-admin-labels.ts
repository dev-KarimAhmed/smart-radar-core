// أسماء عربية لأكواد الرفض وأحداث السجل في لوحة قطاع الروابط. الكود غير المعروف يظهر كما هو.
const ERRORS: Record<string, string> = {
  policy_not_configured: 'الأرقام المطلوبة لسه ما اتحددتش.',
  screening_not_configured: 'فحص الذكاء الاصطناعي مش متظبط على السيرفر.',
  screening_unavailable: 'خدمة الفحص ما ردتش. جرب تاني.',
  screening_unreadable: 'رد الفحص ما اتفهمش. راجع الإعلان بنفسك.',
  capacity_required: 'حدد عدد مرات الظهور قبل الموافقة.',
  campaign_not_found: 'الإعلان مش موجود.',
  shield_active: 'درع الأمان لسه شغال، ما ينفعش خفض الرتبة دلوقتي.',
  already_decided: 'التوصية دي اتقرر فيها قبل كده.',
  request_not_found: 'الطلب مش موجود.',
  unknown_tier: 'الرتبة غير معروفة.',
  invalid_decision: 'القرار غير صالح.',
  invalid_request: 'راجع القيم المدخلة.',
  rate_limit_exceeded: 'طلبات كتير. استنى دقيقة.',
  unauthorized: 'سجل الدخول من جديد.',
  general_admin_only: 'الإجراء ده للمشرف العام بس.',
  failed_to_load: 'حصل خطأ في القراءة.',
  action_failed: 'حصل خطأ في التنفيذ.',
  value_out_of_range: 'في رقم مش مقبول. راجع القيم (مثلًا صفر في خانة لازم تكون 1 أو أكتر، أو أقل أكبر من أقصى).',
};

// NUCLEUS_* and CAMPAIGN_SCOPE_DECIDED stay for events recorded before the groups replaced the nucleus.
const EVENTS: Record<string, string> = {
  CAMPAIGN_SUBMITTED: 'إعلان جديد للمراجعة',
  CAMPAIGN_REVIEWED: 'قرار على إعلان',
  CAMPAIGN_SCREENED: 'فحص ذكاء اصطناعي',
  CAMPAIGN_SCOPE_DECIDED: 'رد مؤسس النواة على نطاق إعلان',
  CAMPAIGN_PARTICIPATION: 'مشاركة كابتن في إعلان',
  PLATFORM_CONFIG_CHANGED: 'تعديل الإعدادات العامة',
  RANK_POLICY_CHANGED: 'تعديل أرقام رتبة',
  RANK_FORMULA_CHANGED: 'تعديل معادلة الرتب',
  RANK_THRESHOLDS_CHANGED: 'تعديل عتبات رتبة',
  RANK_EVALUATION: 'حساب توصيات الرتب',
  RANK_REVIEW_DECIDED: 'قرار على توصية رتبة',
  NUCLEUS_FOUNDED: 'تأسيس نواة',
  NUCLEUS_JOIN_REQUESTED: 'طلب انضمام لنواة',
  NUCLEUS_JOIN_APPROVED: 'قبول عضو في نواة',
  NUCLEUS_JOIN_REJECTED: 'رفض طلب انضمام',
  NUCLEUS_LEFT: 'مغادرة نواة',
  NUCLEUS_FROZEN: 'إيقاف نواة',
  NUCLEUS_UNFROZEN: 'إلغاء إيقاف نواة',
  INVITE_LINK_CREATED: 'رابط دعوة جديد',
  INVITE_LINK_REVOKED: 'إلغاء رابط دعوة',
  INVITATION_CLAIMED: 'دعوة اتقبلت',
  INVITATION_UNLINKED: 'أرشفة دعوة',
};

export const linksAdminError = (code: string): string => ERRORS[code] ?? code;
export const linksAdminEvent = (type: string): string => EVENTS[type] ?? type;

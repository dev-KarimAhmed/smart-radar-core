// رسائل مفهومة لأكواد الرفض القادمة من دوال القطاع.
const MESSAGES: Record<string, [ar: string, en: string]> = {
  policy_not_configured: ['الإدارة لسه ما حددتش الأرقام لرتبتك.', 'The administration has not set the numbers for your rank yet.'],
  publish_quota_exhausted: ['خلصت حصة النشر للفترة دي.', 'Publishing quota used up for this period.'],
  participation_quota_exhausted: ['خلصت حصة المشاركة للفترة دي.', 'Participation quota used up for this period.'],
  invalid_campaign: ['راجع العنوان والرابط (https) والمدة.', 'Check the title, the https link and the duration.'],
  not_eligible: ['الإعلان ده غير متاح للمشاركة.', 'This ad is not open to you.'],
  // مجموعات الكباتن
  account_restricted: ['حسابك موقوف حالياً.', 'Your account is restricted right now.'],
  captain_role_required: ['المجموعات للكباتن المعلنين بس.', 'Groups are for advertising captains only.'],
  home_district_required: ['حدد اللواء بتاعك في حسابك الأول.', 'Set your home district in your account first.'],
  home_district_mismatch: ['الإعلان ده من لواء تاني.', 'This ad belongs to another district.'],
  target_member_not_found: ['مفيش كابتن معلن بالرقم ده.', 'No advertising captain has this serial number.'],
  parent_captain_not_found: ['الكابتن المعلن اللي دعاك مش موجود دلوقتي.', 'The advertising captain who invited you is no longer available.'],
  target_member_not_in_active_group: ['الكابتن المعلن ده لسه ما بدأش مجموعة.', 'This advertising captain has not started a group yet.'],
  target_member_has_no_white_group: ['الكابتن المعلن ده مش داخل مجموعة حد. اختار «المجموعة بتاعته».', 'This advertising captain has not joined anyone’s group. Choose “Their own group”.'],
  target_member_restricted: ['حساب الكابتن المعلن ده موقوف حالياً.', 'This advertising captain’s account is restricted.'],
  captain_account_restricted: ['حساب الكابتن المعلن ده موقوف حالياً.', 'This advertising captain’s account is restricted.'],
  group_anchor_restricted: ['حساب صاحب المجموعة موقوف حالياً.', 'The group owner’s account is restricted.'],
  cannot_join_self: ['ده رقمك إنت.', 'That is your own serial number.'],
  already_member_of_group: ['إنت في المجموعة دي بالفعل.', 'You are already in this group.'],
  captain_group_cycle_blocked: ['ما ينفعش: الكابتن المعلن ده داخل تحت مجموعتك.', 'Not possible: this advertising captain is already under your group.'],
  user_block_active: ['في حظر بينك وبين الكابتن المعلن ده.', 'There is a block between you and this advertising captain.'],
  cannot_review_own_request: ['ما تقدرش توافق على طلبك بنفسك.', 'You cannot approve your own request.'],
  join_request_not_found: ['الطلب ده اتقفل أو انتهى.', 'This request was closed or has expired.'],
  not_active_group_member: ['لازم تكون عضو في المجموعة.', 'You must be a member of this group.'],
  no_active_group_membership: ['إنت مش في مجموعة دلوقتي.', 'You are not in a group right now.'],
  sender_group_consent_required: ['ابدأ مجموعتك أو ادخل مجموعة الأول.', 'Start or join a group first.'],
  not_your_ad: ['الإعلان ده مش بتاعك.', 'This ad is not yours.'],
  captain_ad_not_eligible_in_district: ['الإعلان ده مش شغال دلوقتي في اللواء بتاعك.', 'This ad is not running in your district right now.'],
  group_wallet_requires_two_same_district_members: ['محتاجين كابتنين معلنين على الأقل من نفس اللواء.', 'At least two advertising captains of the same district are needed.'],
  target_group_requires_two_same_district_members: ['المجموعة دي فيها أقل من كابتنين معلنين من لوائك.', 'That group has fewer than two advertising captains from your district.'],
  group_wallet_capacity_reached: ['أماكن الإعلانات في المجموعة خلصت.', 'All ad seats in the group are taken.'],
  daily_ad_invitation_cap_reached: ['وصلت لحد 20 دعوة إعلان في اليوم.', 'You reached 20 ad invitations for today.'],
  no_eligible_recipients_available: ['مفيش حد في المجموعة دي نقدر نبعتله الإعلان (شاركوه أو رفضوه قبل كده).', 'Nobody in that group can get this ad (they already carry it or declined it).'],
  invitation_expired: ['الدعوة دي انتهت.', 'This invitation has expired.'],
  invitation_already_processed: ['الدعوة دي اترد عليها قبل كده.', 'This invitation was already answered.'],
  invitation_not_found: ['الدعوة دي مش موجودة.', 'This invitation does not exist.'],
  invitation_not_found_or_not_recipient: ['الدعوة دي مش موجودة.', 'This invitation does not exist.'],
  sector_disabled: ['القطاع مقفول حالياً.', 'This feature is off right now.'],
};

export function linksErrorMessage(code: string | undefined, isArabic: boolean): string {
  const message = code ? MESSAGES[code] : undefined;
  if (message) return message[isArabic ? 0 : 1];
  return isArabic ? 'ما قدرناش ننفذ الطلب، حاول تاني.' : 'Could not complete the request, try again.';
}

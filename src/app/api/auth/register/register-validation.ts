import { isSaudiPhoneNumber, isSaudiCountryCode, SAUDI_RESTRICTION_MESSAGES } from '@/core/logic/saudi-restriction';
import { validatePasswordStrength } from '@/shared/utils/password-policy';

const PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PUBLIC_REGISTRATION_ROLES = new Set(['RIDER', 'CAPTAIN', 'DRIVER']);

export function normalizePhone(phone: string) {
  return phone.trim().replace(/[\s()-]/g, '');
}

export interface RegistrationInput {
  rawPhone: string;
  normalizedPhone: string;
  password: string;
  fullName: string;
  rawEmail: string;
  role: string;
  countryId: number;
  governorateId: number;
  districtId: number;
  captainProfile: any;
  /** Sanitized captain referral code, or null. Only letters, digits, '-' and '_' (serial_id or uuid). */
  referralRef: string | null;
  /** Links-sector invite token (64 hex chars), or null. Stored server-side, claimed on first session. */
  linksInviteToken: string | null;
}

export function validateRegistrationInput(body: any): { error?: string; input?: RegistrationInput } {
  const rawPhone = String(body.phone || '');
  const normalizedPhone = normalizePhone(rawPhone);
  const password = String(body.password || '');
  const fullName = String(body.fullName || body.name || '').trim();
  const rawEmail = String(body.email || '').trim().toLowerCase();
  const role = String(body.role || 'RIDER').toUpperCase();
  const countryId = Number(body.countryId || 1);
  const governorateId = Number(body.governorateId || 1);
  const districtId = Number(body.districtId || 1);
  const captainProfile = body.captainProfile || null;
  const rawRefCandidate =
    typeof body.referralRef === 'string' && body.referralRef.trim() ? body.referralRef : body.ref;
  const rawRef = typeof rawRefCandidate === 'string' ? rawRefCandidate.trim() : '';
  const referralRef = /^[A-Za-z0-9_-]{1,64}$/.test(rawRef) ? rawRef : null;
  const rawInvite = typeof body.invite === 'string' ? body.invite.trim() : '';
  const linksInviteToken = /^[a-f0-9]{64}$/.test(rawInvite) ? rawInvite : null;

  if (!PUBLIC_REGISTRATION_ROLES.has(role)) {
    return { error: 'نوع الحساب المطلوب غير صالح للتسجيل العام.' };
  }

  if (isSaudiPhoneNumber(normalizedPhone) || isSaudiPhoneNumber(rawPhone) || isSaudiCountryCode(body.countryCode || body.isoCode)) {
    return { error: SAUDI_RESTRICTION_MESSAGES.ar.phoneRejected };
  }

  if (!PHONE_REGEX.test(normalizedPhone)) {
    return { error: 'يرجى كتابة رقم الهاتف بصيغة دولية، مثل +962790000000 أو +201000000000.' };
  }

  const passwordCheck = validatePasswordStrength(password, { lang: 'ar' });
  if (!passwordCheck.ok) {
    return { error: passwordCheck.error || 'كلمة المرور ضعيفة.' };
  }

  if (!fullName) {
    return { error: 'يرجى كتابة الاسم الكامل.' };
  }

  if (role === 'CAPTAIN' || role === 'DRIVER') {
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts.length < 4 || !parts.every((p) => p.length >= 2 && /^[؀-ۿa-zA-Z]+$/.test(p))) {
      return { error: 'يرجى كتابة الاسم الرباعي كاملاً (الاسم، الأب، الجد، العائلة) بحروف صحيحة دون أرقام أو رموز.' };
    }
  }

  if (!rawEmail || !EMAIL_REGEX.test(rawEmail)) {
    return { error: 'البريد الإلكتروني مطلوب وصحيح لتأكيد وتفعيل الحساب.' };
  }

  return {
    input: {
      rawPhone,
      normalizedPhone,
      password,
      fullName,
      rawEmail,
      role,
      countryId,
      governorateId,
      districtId,
      captainProfile,
      referralRef,
      linksInviteToken,
    },
  };
}

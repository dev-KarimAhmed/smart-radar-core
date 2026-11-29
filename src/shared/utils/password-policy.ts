/**
 * Shared client/server password strength policy (F-009 / F-002).
 * Login continues to accept legacy >= 6 character passwords so existing accounts
 * are not locked out, while registration, resets, and password updates enforce this policy.
 */

export const USER_MIN_PASSWORD_LENGTH = 8;
export const ADMIN_MIN_PASSWORD_LENGTH = 16;
export const MAX_PASSWORD_LENGTH = 128;

const COMMON_WEAK_PASSWORDS = new Set([
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '0123456789',
  '987654321',
  '87654321',
  '00000000',
  '11111111',
  '22222222',
  '99999999',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'qwerty',
  'qwerty123',
  'qwertyuiop',
  'abc12345',
  'abcd1234',
  'admin',
  'admin123',
  'admin1234',
  'bynkcom',
  'bynkcom123',
  'letmein',
  'welcome1',
  'iloveyou',
]);

export interface PasswordValidationOptions {
  isAdmin?: boolean;
  lang?: 'ar' | 'en';
}

export interface PasswordValidationResult {
  ok: boolean;
  error?: string;
}

export function validatePasswordStrength(
  password: unknown,
  options: PasswordValidationOptions = {}
): PasswordValidationResult {
  const isAr = options.lang !== 'en';
  const minLength = options.isAdmin ? ADMIN_MIN_PASSWORD_LENGTH : USER_MIN_PASSWORD_LENGTH;

  if (typeof password !== 'string' || password.length === 0) {
    return {
      ok: false,
      error: isAr ? 'يرجى إدخال كلمة المرور.' : 'Password is required.',
    };
  }

  if (password.length < minLength) {
    return {
      ok: false,
      error: isAr
        ? `كلمة المرور ضعيفة. يجب ألا تقل عن ${minLength} أحرف.`
        : `Password must be at least ${minLength} characters.`,
    };
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: isAr
        ? `كلمة المرور طويلة جداً (الحد الأقصى ${MAX_PASSWORD_LENGTH} حرفاً).`
        : `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }

  const normalized = password.trim().toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(normalized)) {
    return {
      ok: false,
      error: isAr
        ? 'كلمة المرور شائعة وضعيفة جداً. اختر كلمة مرور أقوى.'
        : 'This password is too common. Please choose a stronger password.',
    };
  }

  if (/^(.)\1+$/.test(password)) {
    return {
      ok: false,
      error: isAr
        ? 'لا يمكن أن تتكون كلمة المرور من نفس الحرف أو الرقم مكرراً.'
        : 'Password cannot consist of a single repeated character.',
    };
  }

  const hasLetter = /[a-zA-Z\u0600-\u06FF]/.test(password);
  const hasDigitOrSymbol = /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password);

  if (options.isAdmin) {
    const hasDigit = /\d/.test(password);
    if (!hasLetter || !hasDigit) {
      return {
        ok: false,
        error: isAr
          ? `كلمة مرور المشرف يجب أن تحتوي على أحرف وأرقام معاً وبحد أدنى ${ADMIN_MIN_PASSWORD_LENGTH} حرفاً.`
          : `Admin password must be at least ${ADMIN_MIN_PASSWORD_LENGTH} characters and include both letters and numbers.`,
      };
    }
    return { ok: true };
  }

  // Allow strong passphrases (>= 12 chars) or >= 8 chars with both letters and numbers/symbols
  if (password.length < 12 && (!hasLetter || !hasDigitOrSymbol)) {
    return {
      ok: false,
      error: isAr
        ? 'يجب أن تحتوي كلمة المرور على أحرف وأرقام (أو رموز) معاً، مثل أحرف مع أرقام.'
        : 'Password must include both letters and numbers or symbols.',
    };
  }

  return { ok: true };
}

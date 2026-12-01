export {
  getServerSupabaseAdmin,
  createEphemeralSupabaseAnonClient,
  createUserScopedSupabaseClient,
} from './auth-guard/auth-guard-clients';

export {
  timingSafeCompare,
  consumeRateLimit,
  getPurposeHmacKey,
  hashOtpCode,
  verifyOtpHash,
  signTrackingToken,
  verifyTrackingToken,
} from './auth-guard/auth-guard-crypto';

export {
  extractBearerToken,
  isValidUuid,
  isMissingRpcError,
  getClientIp,
  getSafeAppOrigin,
  isValidStorageRelativePath,
} from './auth-guard/auth-guard-requests';

export {
  type VerifiedCallerUser,
  type VerifiedUserResult,
  getVerifiedUser,
  getVerifiedUserResult,
  isTransientAuthNetworkError,
} from './auth-guard/auth-guard-verifier';

export {
  extractJwtSessionId,
  isSessionSuperseded,
} from './auth-guard/auth-guard-session';

import crypto from 'crypto';
import type { Request } from 'express';
import { getSafeAppOrigin } from '../../../shared/server/api-auth-guard';
import { USER_MIN_PASSWORD_LENGTH } from '../../../shared/utils/password-policy';

export const TOKEN_TTL_MINUTES = 30;
export const MIN_PASSWORD_LENGTH = USER_MIN_PASSWORD_LENGTH;

export interface ServiceConfig {
  url: string;
  serviceKey: string;
}

export function serviceConfig(): ServiceConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) return null;
  return { url: url.replace(/\/$/, ''), serviceKey };
}

export function serviceHeaders(serviceKey: string): Record<string, string> {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

/** Stored hashed so a database dump does not hand over working reset links. */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Phone numbers are compared as digits only. A captain who registered as +201234567890 will
 * type 01234567890 when they are locked out, and a recovery flow that fails on formatting is
 * a recovery flow that does not work.
 */
export function phoneDigits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

export function clientIp(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0]!.trim();
  return req.socket.remoteAddress || null;
}

export async function auditReset(
  config: ServiceConfig,
  entry: Record<string, unknown>,
): Promise<void> {
  try {
    await fetch(`${config.url}/rest/v1/password_reset_audit`, {
      method: 'POST',
      headers: { ...serviceHeaders(config.serviceKey), Prefer: 'return=minimal' },
      body: JSON.stringify(entry),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    // Never fail the caller's request because the audit write failed, but do make the gap
    // loud: a recovery step that happened without a record is exactly what the audit exists
    // to prevent.
    console.error('[password-reset] AUDIT WRITE FAILED', entry.action, error);
  }
}

export function resolveAppOrigin(req: Request): string {
  return getSafeAppOrigin(req);
}

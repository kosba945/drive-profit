import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { sha256Hex } from './crypto.ts';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Prefer proxy-set headers (cf-connecting-ip, x-real-ip) over client-spoofable x-forwarded-for.
 */
export function getClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return 'unknown';
}

export async function enforceRateLimit(
  supabase: SupabaseClient,
  req: Request,
  action: 'activate' | 'verify',
  extraKey = '',
  options?: { maxAttempts?: number; windowSeconds?: number; blockSeconds?: number; useIp?: boolean }
): Promise<RateLimitResult> {
  const ipPart = options?.useIp === false ? 'any' : getClientIp(req);
  const salt = Deno.env.get('RATE_LIMIT_SALT') || 'drive-profit-rl-v1';
  const identifier = await sha256Hex(`${salt}:${action}:${ipPart}:${extraKey}`);

  const { data, error } = await supabase.rpc('check_license_rate_limit', {
    p_identifier: identifier,
    p_action: action,
    p_max_attempts: options?.maxAttempts ?? (action === 'activate' ? 5 : 30),
    p_window_seconds: options?.windowSeconds ?? 900,
    p_block_seconds: options?.blockSeconds ?? 1800,
  });

  if (error || !Array.isArray(data) || data.length === 0) {
    console.error('Rate limit check error:', error);
    // Fail closed on activation brute-force if DB rate-limit RPC fails
    if (action === 'activate') {
      return { allowed: false, remaining: 0, retryAfterSeconds: 60 };
    }
    return { allowed: true, remaining: 1, retryAfterSeconds: 0 };
  }

  const row = data[0] as {
    allowed: boolean;
    remaining: number;
    retry_after_seconds: number;
  };

  return {
    allowed: Boolean(row.allowed),
    remaining: Number(row.remaining) || 0,
    retryAfterSeconds: Number(row.retry_after_seconds) || 0,
  };
}

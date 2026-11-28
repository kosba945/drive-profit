import { getCorsHeaders, jsonResponse } from '../_shared/cors.ts';
import { verifyActivationReceipt } from '../_shared/crypto.ts';
import { enforceRateLimit } from '../_shared/rateLimit.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { valid: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  try {
    let body: {
      receipt?: string;
      deviceId?: string;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return jsonResponse(req, { valid: false, status: 'invalid' }, 400);
    }

    const receipt = typeof body.receipt === 'string' ? body.receipt.trim() : '';
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';

    if (!receipt || !deviceId || deviceId.length < 8 || deviceId.length > 128) {
      return jsonResponse(req, { valid: false, status: 'invalid' }, 400);
    }

    const supabase = createSupabaseAdminClient();

    const rateLimit = await enforceRateLimit(supabase, req, 'verify', deviceId, {
      maxAttempts: 30,
      windowSeconds: 900,
      blockSeconds: 900,
    });
    if (!rateLimit.allowed) {
      return jsonResponse(
        req,
        { valid: false, status: 'rate_limited', retryAfterSeconds: rateLimit.retryAfterSeconds },
        429
      );
    }

    const publicKeyPem = Deno.env.get('LICENSE_SIGNING_PUBLIC_KEY');
    if (!publicKeyPem) {
      console.error('Missing LICENSE_SIGNING_PUBLIC_KEY secret');
      return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
    }

    const payload = await verifyActivationReceipt(receipt, publicKeyPem);
    if (!payload || payload.deviceId !== deviceId) {
      return jsonResponse(req, { valid: false, status: 'invalid' }, 401);
    }

    const { data: license, error: licError } = await supabase
      .from('licenses')
      .select('id, status, plan, key_prefix')
      .eq('id', payload.licenseId)
      .maybeSingle();

    if (licError) {
      console.error('verify-license lookup error:', licError);
      return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
    }

    if (!license || license.key_prefix !== payload.keyPrefix) {
      return jsonResponse(req, { valid: false, status: 'invalid' }, 404);
    }

    if (license.status === 'revoked') {
      return jsonResponse(req, { valid: false, status: 'revoked' }, 200);
    }

    const { data: activation, error: actErr } = await supabase
      .from('license_activations')
      .select('id, device_id, is_active')
      .eq('license_id', license.id)
      .eq('device_id', deviceId)
      .eq('is_active', true)
      .maybeSingle();

    if (actErr) {
      console.error('verify-license activation lookup error:', actErr);
      return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
    }

    if (!activation) {
      return jsonResponse(req, { valid: false, status: 'device_reset' }, 200);
    }

    const nowIso = new Date().toISOString();
    await supabase
      .from('license_activations')
      .update({ last_verified_at: nowIso })
      .eq('id', activation.id);

    return jsonResponse(req, {
      valid: true,
      status: 'active',
      verifiedAt: nowIso,
      plan: license.plan,
      keyPrefix: license.key_prefix,
    });
  } catch (err) {
    console.error('verify-license unhandled error:', err);
    return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
  }
});

import { getCorsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  generateAttestationNonce,
  signServerTimeAttestation,
  verifyActivationReceipt,
} from '../_shared/crypto.ts';
import { enforceRateLimit } from '../_shared/rateLimit.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';

async function buildSignedTimeAttestation(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  deviceId: string,
  privateKeyPem: string | undefined
): Promise<{ serverTimeIso: string; serverTimeToken: string } | null> {
  if (!privateKeyPem) {
    return null;
  }

  const { data: metaRows, error: metaErr } = await supabase.rpc('next_time_attestation_meta');
  if (metaErr || !Array.isArray(metaRows) || metaRows.length === 0) {
    return null;
  }

  const row = metaRows[0] as { seq?: number | string; server_time?: string };
  if (!row.server_time || row.seq == null) {
    return null;
  }

  const serverTimeDate = new Date(row.server_time);
  const seq = Number(row.seq);
  if (Number.isNaN(serverTimeDate.getTime()) || !Number.isSafeInteger(seq) || seq < 1) {
    return null;
  }

  const serverTimeIso = serverTimeDate.toISOString();

  try {
    const serverTimeToken = await signServerTimeAttestation(
      {
        v: 1,
        type: 'time_sync',
        deviceId,
        serverTime: serverTimeIso,
        issuedAt: new Date().toISOString(),
        nonce: generateAttestationNonce(),
        seq,
      },
      privateKeyPem
    );
    return { serverTimeIso, serverTimeToken };
  } catch {
    return null;
  }
}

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
      .select('id, status, plan, key_prefix, expires_at, campaign_id')
      .eq('id', payload.licenseId)
      .maybeSingle();

    if (licError) {
      console.error('verify-license lookup error:', licError);
      return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
    }

    if (!license || license.key_prefix !== payload.keyPrefix || license.plan !== payload.plan) {
      return jsonResponse(req, { valid: false, status: 'invalid' }, 404);
    }

    // ── LIFETIME PATH (100% Backward Compatible — Never Expires) ──
    if (license.plan === 'lifetime') {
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
    }

    // ── PROMOTIONAL PATH (Server-Enforced Expiration + Signed Server-Time Attestation) ──
    if (
      payload.plan !== 'promotional' ||
      !license.expires_at ||
      !license.campaign_id ||
      payload.campaignId !== license.campaign_id ||
      Date.parse(payload.expiresAt) !== Date.parse(license.expires_at)
    ) {
      return jsonResponse(req, { valid: false, status: 'invalid' }, 401);
    }

    const privateKeyPem = Deno.env.get('LICENSE_SIGNING_PRIVATE_KEY');
    const attestation = await buildSignedTimeAttestation(supabase, deviceId, privateKeyPem);
    if (!attestation) {
      console.error('Failed to issue signed server-time attestation for promotional verification');
      return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
    }
    const { serverTimeIso, serverTimeToken } = attestation;

    if (license.status === 'revoked') {
      return jsonResponse(
        req,
        { valid: false, status: 'revoked', serverTime: serverTimeIso, serverTimeToken },
        200
      );
    }

    const expiresAtIso = new Date(license.expires_at).toISOString();
    // Hard server-enforced expiration boundary — zero post-expiration grace period
    if (Date.parse(serverTimeIso) > Date.parse(expiresAtIso)) {
      return jsonResponse(
        req,
        {
          valid: false,
          status: 'expired',
          expiresAt: expiresAtIso,
          serverTime: serverTimeIso,
          serverTimeToken,
        },
        200
      );
    }

    const { data: activation, error: actErr } = await supabase
      .from('license_activations')
      .select('id, device_id, is_active')
      .eq('license_id', license.id)
      .eq('device_id', deviceId)
      .eq('is_active', true)
      .maybeSingle();

    if (actErr) {
      console.error('verify-license promo activation lookup error:', actErr);
      return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
    }

    if (!activation) {
      return jsonResponse(
        req,
        { valid: false, status: 'device_reset', serverTime: serverTimeIso, serverTimeToken },
        200
      );
    }

    await supabase
      .from('license_activations')
      .update({ last_verified_at: serverTimeIso })
      .eq('id', activation.id);

    return jsonResponse(req, {
      valid: true,
      status: 'active',
      verifiedAt: serverTimeIso,
      serverTime: serverTimeIso,
      serverTimeToken,
      plan: 'promotional',
      keyPrefix: license.key_prefix,
      campaignId: license.campaign_id,
      expiresAt: expiresAtIso,
    });
  } catch (err) {
    console.error('verify-license unhandled error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse(req, { valid: false, status: 'server_error' }, 500);
  }
});

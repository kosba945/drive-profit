import { getCorsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  isValidKeyFormat,
  normalizeLicenseKey,
  sha256Hex,
  signActivationReceipt,
} from '../_shared/crypto.ts';
import { enforceRateLimit } from '../_shared/rateLimit.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  try {
    const supabase = createSupabaseAdminClient();

    // 1. Enforce IP rate limit BEFORE parsing or inspecting DB (5 attempts / 15 min, 30 min block)
    const ipLimit = await enforceRateLimit(supabase, req, 'activate', 'ip', {
      maxAttempts: 5,
      windowSeconds: 900,
      blockSeconds: 1800,
    });
    if (!ipLimit.allowed) {
      return jsonResponse(
        req,
        {
          ok: false,
          code: 'RATE_LIMITED',
          retryAfterSeconds: ipLimit.retryAfterSeconds,
          message: 'محاولات كثيرة جداً. يرجى الانتظار قبل المحاولة مرة أخرى.',
        },
        429
      );
    }

    let body: {
      licenseKey?: string;
      deviceId?: string;
      deviceLabel?: string;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return jsonResponse(
        req,
        { ok: false, code: 'INVALID_REQUEST', message: 'صيغة الطلب غير صالحة.' },
        400
      );
    }

    const rawKey = typeof body.licenseKey === 'string' ? body.licenseKey : '';
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const deviceLabel =
      typeof body.deviceLabel === 'string' ? body.deviceLabel.trim().slice(0, 120) : '';

    if (!deviceId || deviceId.length < 8 || deviceId.length > 128) {
      return jsonResponse(
        req,
        { ok: false, code: 'INVALID_REQUEST', message: 'معرّف الجهاز غير صالح.' },
        400
      );
    }

    // 2. Secondary per-device rate limit (guards against rotating IPs from the same device)
    const deviceLimit = await enforceRateLimit(supabase, req, 'activate', `dev:${deviceId}`, {
      maxAttempts: 8,
      windowSeconds: 900,
      blockSeconds: 1800,
      useIp: false,
    });
    if (!deviceLimit.allowed) {
      return jsonResponse(
        req,
        {
          ok: false,
          code: 'RATE_LIMITED',
          retryAfterSeconds: deviceLimit.retryAfterSeconds,
          message: 'محاولات كثيرة جداً. يرجى الانتظار قبل المحاولة مرة أخرى.',
        },
        429
      );
    }

    const normalizedKey = normalizeLicenseKey(rawKey);
    if (!isValidKeyFormat(normalizedKey)) {
      return jsonResponse(
        req,
        { ok: false, code: 'INVALID_KEY', message: 'صيغة مفتاح التفعيل غير صحيحة.' },
        400
      );
    }

    const keyHash = await sha256Hex(normalizedKey);
    const { data: license, error: licError } = await supabase
      .from('licenses')
      .select('id, key_prefix, plan, status, max_devices')
      .eq('key_hash', keyHash)
      .maybeSingle();

    if (licError) {
      console.error('License lookup error:', licError);
      return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    if (!license) {
      return jsonResponse(
        req,
        { ok: false, code: 'INVALID_KEY', message: 'مفتاح التفعيل غير صحيح.' },
        404
      );
    }

    if (license.status === 'revoked') {
      await supabase.from('license_audit_logs').insert({
        license_id: license.id,
        actor: 'device',
        event_type: 'activation_denied',
        metadata: { reason: 'revoked', deviceId },
      });
      return jsonResponse(
        req,
        { ok: false, code: 'LICENSE_REVOKED', message: 'تم إلغاء هذا الترخيص.' },
        403
      );
    }

    const privateKeyPem = Deno.env.get('LICENSE_SIGNING_PRIVATE_KEY');
    if (!privateKeyPem) {
      console.error('Missing LICENSE_SIGNING_PRIVATE_KEY secret');
      return jsonResponse(req, { ok: false, code: 'SERVER_MISCONFIGURED' }, 500);
    }

    // Check existing active activation for this license
    const { data: activeRow, error: actLookupErr } = await supabase
      .from('license_activations')
      .select('id, device_id, activated_at')
      .eq('license_id', license.id)
      .eq('is_active', true)
      .maybeSingle();

    if (actLookupErr) {
      console.error('Activation lookup error:', actLookupErr);
      return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    const nowIso = new Date().toISOString();

    if (activeRow) {
      if (activeRow.device_id !== deviceId) {
        await supabase.from('license_audit_logs').insert({
          license_id: license.id,
          actor: 'device',
          event_type: 'activation_denied',
          metadata: { reason: 'already_used_on_other_device', deviceId },
        });
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'ALREADY_USED_ON_OTHER_DEVICE',
            message: 'هذا المفتاح مُفعّل بالفعل على جهاز آخر.',
          },
          409
        );
      }

      // Idempotent re-activation on the same device
      await supabase
        .from('license_activations')
        .update({ last_verified_at: nowIso, device_label: deviceLabel || undefined })
        .eq('id', activeRow.id);
    } else {
      // Atomic insert protected by partial unique index (one active device per license)
      const { error: insertErr } = await supabase.from('license_activations').insert({
        license_id: license.id,
        device_id: deviceId,
        device_label: deviceLabel || null,
        activated_at: nowIso,
        last_verified_at: nowIso,
        is_active: true,
      });

      if (insertErr) {
        if (insertErr.code === '23505') {
          return jsonResponse(
            req,
            {
              ok: false,
              code: 'ALREADY_USED_ON_OTHER_DEVICE',
              message: 'هذا المفتاح مُفعّل بالفعل على جهاز آخر.',
            },
            409
          );
        }
        console.error('Activation insert error:', insertErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      await supabase.from('license_audit_logs').insert({
        license_id: license.id,
        actor: 'device',
        event_type: 'activated',
        metadata: { deviceId, deviceLabel },
      });
    }

    const receipt = await signActivationReceipt(
      {
        v: 1,
        licenseId: license.id,
        keyPrefix: license.key_prefix,
        deviceId,
        plan: 'lifetime',
        issuedAt: nowIso,
      },
      privateKeyPem
    );

    return jsonResponse(req, {
      ok: true,
      receipt,
      license: {
        licenseId: license.id,
        keyPrefix: license.key_prefix,
        plan: license.plan,
        activatedAt: activeRow?.activated_at ?? nowIso,
      },
    });
  } catch (err) {
    console.error('activate-license unhandled error:', err);
    return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
  }
});

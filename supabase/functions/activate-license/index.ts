import { getCorsHeaders, jsonResponse } from '../_shared/cors.ts';
import {
  generateAttestationNonce,
  isValidKeyFormat,
  isValidPromoCodeFormat,
  normalizeLicenseKey,
  normalizePromoCode,
  sha256Hex,
  signActivationReceipt,
  signServerTimeAttestation,
  validateSigningPrivateKey,
} from '../_shared/crypto.ts';
import { enforceRateLimit } from '../_shared/rateLimit.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';
import { normalizeCustomerName, normalizeEgyptianPhone } from '../_shared/phone.ts';

interface PromoClaimRow {
  outcome: string;
  license_id: string | null;
  key_prefix: string | null;
  campaign_id: string | null;
  campaign_slug: string | null;
  expires_at: string | null;
  activated_at: string | null;
  server_time: string | null;
  attestation_seq: number | string | null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  try {
    const supabase = createSupabaseAdminClient();

    // 1. Enforce existing IP rate limit BEFORE parsing or inspecting DB (5 attempts / 15 min, 30 min block)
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
      customerName?: string;
      customerPhone?: string;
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

    // 2. Existing secondary per-device rate limit (8 attempts / 15 min, 30 min block)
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

    const privateKeyPem = Deno.env.get('LICENSE_SIGNING_PRIVATE_KEY') || '';
    if (!(await validateSigningPrivateKey(privateKeyPem))) {
      console.error('Missing or invalid LICENSE_SIGNING_PRIVATE_KEY secret');
      return jsonResponse(req, { ok: false, code: 'SERVER_MISCONFIGURED' }, 500);
    }

    const normalizedKey = normalizeLicenseKey(rawKey);

    // ── ROUTE A: Existing Lifetime License Flow (DP-XXXX-XXXX-XXXX — 100% Untouched) ──
    if (isValidKeyFormat(normalizedKey)) {
      const keyHash = await sha256Hex(normalizedKey);
      const { data: license, error: licError } = await supabase
        .from('licenses')
        .select('id, key_prefix, plan, status, max_devices')
        .eq('key_hash', keyHash)
        .eq('plan', 'lifetime')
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

        await supabase
          .from('license_activations')
          .update({ last_verified_at: nowIso, device_label: deviceLabel || undefined })
          .eq('id', activeRow.id);
      } else {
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
    }

    // ── ROUTE B: Isolated Promotional Campaign Flow (e.g. shared code hashed via SHA-256) ──
    const normalizedPromo = normalizePromoCode(rawKey);
    if (!isValidPromoCodeFormat(normalizedPromo)) {
      return jsonResponse(
        req,
        { ok: false, code: 'INVALID_KEY', message: 'صيغة مفتاح التفعيل أو كود العرض غير صحيحة.' },
        400
      );
    }

    // Fail-closed server-side maintenance guard for promotional activations
    // (runs before client version/input checks; never touches Lifetime, verification, or existing claims)
    const { data: maintState, error: maintErr } = await supabase
      .from('promo_maintenance_state')
      .select('is_enabled')
      .eq('key', 'promo_activation')
      .maybeSingle();

    if (maintErr || !maintState || maintState.is_enabled !== false) {
      if (maintErr) {
        console.error('Promo maintenance lookup error (failing closed):', maintErr.code || 'unknown');
      }
      return jsonResponse(
        req,
        {
          ok: false,
          code: 'PROMO_MAINTENANCE',
          message:
            'خدمة تفعيل العروض الترويجية في صيانة مؤقتة لتحديث النظام. يرجى المحاولة بعد دقائق قليلة.',
        },
        503
      );
    }

    // Legacy open tabs that submit promotional codes without any customer fields must update/refresh cleanly
    if (body.customerName === undefined && body.customerPhone === undefined) {
      return jsonResponse(
        req,
        {
          ok: false,
          code: 'CLIENT_UPDATE_REQUIRED',
          updateRequired: true,
          message: 'يتوفر تحديث مطلوب للتطبيق. يرجى تحديث الصفحة قبل تفعيل العرض الترويجي.',
        },
        426
      );
    }

    const normalizedCustomerName = normalizeCustomerName(body.customerName);
    if (!normalizedCustomerName) {
      return jsonResponse(
        req,
        {
          ok: false,
          code: 'INVALID_NAME',
          message: 'يرجى إدخال الاسم بالكامل بشكل صحيح (حرفان على الأقل).',
        },
        400
      );
    }

    const normalizedCustomerPhone = normalizeEgyptianPhone(body.customerPhone);
    if (!normalizedCustomerPhone) {
      return jsonResponse(
        req,
        {
          ok: false,
          code: 'INVALID_PHONE',
          message: 'يرجى إدخال رقم موبايل مصري صحيح (مثال: 010XXXXXXXX) للاستمرار.',
        },
        400
      );
    }

    const promoCodeHash = await sha256Hex(normalizedPromo);
    const { data: claimRows, error: claimErr } = await supabase.rpc('claim_promotional_license', {
      p_code_hash: promoCodeHash,
      p_device_id: deviceId,
      p_device_label: deviceLabel || null,
      p_customer_phone: normalizedCustomerPhone,
      p_customer_name: normalizedCustomerName,
    });

    if (claimErr || !Array.isArray(claimRows) || claimRows.length === 0) {
      console.error('Promotional claim RPC error:', claimErr?.code || 'empty_result');
      return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    const claim = claimRows[0] as PromoClaimRow;

    switch (claim.outcome) {
      case 'PROMO_MAINTENANCE':
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'PROMO_MAINTENANCE',
            message:
              'خدمة تفعيل العروض الترويجية في صيانة مؤقتة لتحديث النظام. يرجى المحاولة بعد دقائق قليلة.',
          },
          503
        );
      case 'INVALID_NAME':
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'INVALID_NAME',
            message: 'يرجى إدخال الاسم بالكامل بشكل صحيح (حرفان على الأقل).',
          },
          400
        );
      case 'INVALID_PHONE':
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'INVALID_PHONE',
            message: 'يرجى إدخال رقم موبايل مصري صحيح (مثال: 010XXXXXXXX) للاستمرار.',
          },
          400
        );
      case 'INVALID_CODE':
      case 'INVALID_REQUEST':
        return jsonResponse(
          req,
          { ok: false, code: 'INVALID_KEY', message: 'مفتاح التفعيل أو كود العرض غير صحيح.' },
          404
        );
      case 'CAMPAIGN_DISABLED':
        return jsonResponse(
          req,
          { ok: false, code: 'CAMPAIGN_DISABLED', message: 'هذه الحملة الترويجية متوقفة حالياً.' },
          403
        );
      case 'CAMPAIGN_EXPIRED':
        return jsonResponse(
          req,
          { ok: false, code: 'CAMPAIGN_EXPIRED', message: 'انتهت صلاحية هذه الحملة الترويجية.' },
          410
        );
      case 'CAMPAIGN_LIMIT_REACHED':
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'CAMPAIGN_LIMIT_REACHED',
            message: 'اكتمل الحد الأقصى لمستخدمي هذه الحملة الترويجية.',
          },
          409
        );
      case 'LICENSE_REVOKED':
        return jsonResponse(
          req,
          { ok: false, code: 'LICENSE_REVOKED', message: 'تم إلغاء هذا الترخيص.' },
          403
        );
      case 'ALREADY_CLAIMED_CONFLICT':
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'ALREADY_USED_ON_OTHER_DEVICE',
            message: 'هذا الترخيص مُفعّل بالفعل على جهاز آخر.',
          },
          409
        );
      case 'ACTIVATED':
      case 'ALREADY_CLAIMED_SAME_DEVICE':
        break;
      default:
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    if (
      !claim.license_id ||
      !claim.campaign_id ||
      !claim.expires_at ||
      !claim.server_time ||
      claim.attestation_seq == null
    ) {
      console.error('Incomplete promotional claim response');
      return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    const serverTimeIso = new Date(claim.server_time).toISOString();
    const expiresAtIso = new Date(claim.expires_at).toISOString();
    const activatedAtIso = claim.activated_at
      ? new Date(claim.activated_at).toISOString()
      : serverTimeIso;
    const keyPrefix = claim.key_prefix || 'PROMO';
    const seqNum = Number(claim.attestation_seq);
    if (!Number.isSafeInteger(seqNum) || seqNum < 1) {
      console.error('Invalid attestation_seq returned from promotional claim RPC');
      return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    const receipt = await signActivationReceipt(
      {
        v: 1,
        licenseId: claim.license_id,
        keyPrefix,
        deviceId,
        plan: 'promotional',
        campaignId: claim.campaign_id,
        expiresAt: expiresAtIso,
        issuedAt: serverTimeIso,
      },
      privateKeyPem
    );

    const serverTimeToken = await signServerTimeAttestation(
      {
        v: 1,
        type: 'time_sync',
        deviceId,
        serverTime: serverTimeIso,
        issuedAt: new Date().toISOString(),
        nonce: generateAttestationNonce(),
        seq: seqNum,
      },
      privateKeyPem
    );

    return jsonResponse(req, {
      ok: true,
      receipt,
      serverTime: serverTimeIso,
      serverTimeToken,
      license: {
        licenseId: claim.license_id,
        keyPrefix,
        plan: 'promotional',
        campaignId: claim.campaign_id,
        expiresAt: expiresAtIso,
        activatedAt: activatedAtIso,
      },
    });
  } catch (err) {
    console.error('activate-license unhandled error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
  }
});

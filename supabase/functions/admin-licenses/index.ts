
import { getCorsHeaders, jsonResponse } from '../_shared/cors.ts';
import { generateLicenseKey, sha256Hex } from '../_shared/crypto.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';

type AdminAction = 'list' | 'generate' | 'update' | 'revoke' | 'restore' | 'reset_device';

interface AdminRequestBody {
  action?: AdminAction;
  licenseId?: string;
  customerName?: string;
  customerContact?: string;
  notes?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  try {
    // 1. Require valid Supabase Auth Bearer JWT
    const authHeader = req.headers.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return jsonResponse(req, { ok: false, code: 'UNAUTHORIZED' }, 401);
    }
    const jwt = match[1].trim();

    const supabase = createSupabaseAdminClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(jwt);

    if (userError || !user) {
      return jsonResponse(req, { ok: false, code: 'UNAUTHORIZED' }, 401);
    }

    // 2. Enforce server-side owner authorization via public.admin_users
    const { data: adminRow, error: adminErr } = await supabase
      .from('admin_users')
      .select('user_id, role')
      .eq('user_id', user.id)
      .eq('role', 'owner')
      .maybeSingle();

    if (adminErr) {
      return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    if (!adminRow) {
      return jsonResponse(req, { ok: false, code: 'FORBIDDEN' }, 403);
    }

    const actor = user.email || user.id;
    let body: AdminRequestBody;
    try {
      body = (await req.json()) as AdminRequestBody;
    } catch {
      return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
    }
    const action = body.action;

    if (action === 'list') {
      const { data: licenses, error: listErr } = await supabase
        .from('licenses')
        .select(
          `
          id,
          key_prefix,
          plan,
          status,
          max_devices,
          customer_name,
          customer_contact,
          notes,
          created_at,
          revoked_at,
          updated_at,
          license_activations (
            id,
            device_id,
            device_label,
            activated_at,
            last_verified_at,
            is_active,
            reset_at
          )
        `
        )
        .order('created_at', { ascending: false });

      if (listErr) {
        console.error('admin list error:', listErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      return jsonResponse(req, { ok: true, licenses: licenses ?? [] });
    }

    if (action === 'generate') {
      const customerName =
        typeof body.customerName === 'string' ? body.customerName.trim().slice(0, 120) : null;
      const customerContact =
        typeof body.customerContact === 'string' ? body.customerContact.trim().slice(0, 120) : null;
      const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : null;

      const plaintextKey = generateLicenseKey();
      const keyHash = await sha256Hex(plaintextKey);
      const keyPrefix = plaintextKey.slice(0, 7); // e.g. "DP-A1B2"

      const { data: created, error: createErr } = await supabase
        .from('licenses')
        .insert({
          key_hash: keyHash,
          key_prefix: keyPrefix,
          plan: 'lifetime',
          status: 'active',
          max_devices: 1,
          customer_name: customerName || null,
          customer_contact: customerContact || null,
          notes: notes || null,
        })
        .select('id, key_prefix, plan, status, customer_name, customer_contact, notes, created_at')
        .single();

      if (createErr || !created) {
        console.error('admin generate error:', createErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      await supabase.from('license_audit_logs').insert({
        license_id: created.id,
        actor,
        event_type: 'generated',
        metadata: { keyPrefix, customerName, customerContact },
      });

      // Plaintext key is returned ONCE upon generation and never stored in DB
      return jsonResponse(req, {
        ok: true,
        licenseKey: plaintextKey,
        license: created,
      });
    }

    if (action === 'update') {
      if (!isUuid(body.licenseId)) {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }
      const customerName =
        typeof body.customerName === 'string' ? body.customerName.trim().slice(0, 120) : null;
      const customerContact =
        typeof body.customerContact === 'string' ? body.customerContact.trim().slice(0, 120) : null;
      const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : null;

      const { data: updated, error: updErr } = await supabase
        .from('licenses')
        .update({ customer_name: customerName, customer_contact: customerContact, notes })
        .eq('id', body.licenseId)
        .select('id, key_prefix, status, customer_name, customer_contact, notes, updated_at')
        .maybeSingle();

      if (updErr || !updated) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      await supabase.from('license_audit_logs').insert({
        license_id: updated.id,
        actor,
        event_type: 'updated',
        metadata: { customerName, customerContact, notes },
      });

      return jsonResponse(req, { ok: true, license: updated });
    }

    if (action === 'revoke') {
      if (!isUuid(body.licenseId)) {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }
      const nowIso = new Date().toISOString();

      const { data: revokedRow, error: revErr } = await supabase
        .from('licenses')
        .update({ status: 'revoked', revoked_at: nowIso })
        .eq('id', body.licenseId)
        .select('id')
        .maybeSingle();

      if (revErr) {
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }
      if (!revokedRow) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      await supabase
        .from('license_activations')
        .update({ is_active: false, reset_at: nowIso })
        .eq('license_id', body.licenseId)
        .eq('is_active', true);

      await supabase.from('license_audit_logs').insert({
        license_id: body.licenseId,
        actor,
        event_type: 'revoked',
        metadata: {},
      });

      return jsonResponse(req, { ok: true });
    }

    if (action === 'restore') {
      if (!isUuid(body.licenseId)) {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }

      const { data: restoredRow, error: resErr } = await supabase
        .from('licenses')
        .update({ status: 'active', revoked_at: null })
        .eq('id', body.licenseId)
        .select('id')
        .maybeSingle();

      if (resErr) {
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }
      if (!restoredRow) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      await supabase.from('license_audit_logs').insert({
        license_id: body.licenseId,
        actor,
        event_type: 'restored',
        metadata: {},
      });

      return jsonResponse(req, { ok: true });
    }

    if (action === 'reset_device') {
      if (!isUuid(body.licenseId)) {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }
      const nowIso = new Date().toISOString();

      const { data: existingLic, error: licCheckErr } = await supabase
        .from('licenses')
        .select('id')
        .eq('id', body.licenseId)
        .maybeSingle();

      if (licCheckErr) {
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }
      if (!existingLic) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      const { error: resetErr } = await supabase
        .from('license_activations')
        .update({ is_active: false, reset_at: nowIso })
        .eq('license_id', body.licenseId)
        .eq('is_active', true);

      if (resetErr) {
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      await supabase.from('license_audit_logs').insert({
        license_id: body.licenseId,
        actor,
        event_type: 'device_reset',
        metadata: {},
      });

      return jsonResponse(req, { ok: true });
    }

    return jsonResponse(req, { ok: false, code: 'UNKNOWN_ACTION' }, 400);
  } catch (err) {
    console.error('admin-licenses unhandled error:', err);
    return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
  }
});

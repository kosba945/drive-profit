import { getCorsHeaders, jsonResponse } from '../_shared/cors.ts';
import { generateLicenseKey, sha256Hex } from '../_shared/crypto.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';

type AdminAction =
  | 'list'
  | 'generate'
  | 'update'
  | 'revoke'
  | 'restore'
  | 'reset_device'
  | 'list_campaigns'
  | 'toggle_campaign'
  | 'list_campaign_activations'
  | 'get_promo_maintenance'
  | 'set_promo_maintenance';

interface AdminRequestBody {
  action?: AdminAction;
  licenseId?: string;
  campaignId?: string;
  isEnabled?: boolean;
  reason?: string;
  planFilter?: 'lifetime' | 'promotional' | 'all';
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
      const planFilter = body.planFilter ?? 'lifetime';
      let query = supabase
        .from('licenses')
        .select(
          `
          id,
          key_prefix,
          plan,
          status,
          max_devices,
          campaign_id,
          expires_at,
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

      if (planFilter === 'lifetime' || planFilter === 'promotional') {
        query = query.eq('plan', planFilter);
      }

      const { data: licenses, error: listErr } = await query;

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

      // NOTE: Revoking a promotional license intentionally does NOT decrement
      // promotional_campaigns.activations_count and does NOT delete promotional_campaign_claims.
      const { data: revokedRow, error: revErr } = await supabase
        .from('licenses')
        .update({ status: 'revoked', revoked_at: nowIso })
        .eq('id', body.licenseId)
        .select('id, plan, campaign_id')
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
        metadata: { plan: revokedRow.plan, campaignId: revokedRow.campaign_id ?? undefined },
      });

      return jsonResponse(req, { ok: true });
    }

    if (action === 'restore') {
      if (!isUuid(body.licenseId)) {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }

      const { data: existingLic, error: checkErr } = await supabase
        .from('licenses')
        .select('id, plan')
        .eq('id', body.licenseId)
        .maybeSingle();

      if (checkErr) {
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }
      if (!existingLic) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      // Revoked promotional licenses cannot be restored and never release or reclaim campaign slots
      if (existingLic.plan === 'promotional') {
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'PROMO_RESTORE_NOT_SUPPORTED',
            message: 'لا يمكن استعادة التراخيص الترويجية الملغاة.',
          },
          400
        );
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
        .select('id, plan')
        .eq('id', body.licenseId)
        .maybeSingle();

      if (licCheckErr) {
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }
      if (!existingLic) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      // Prevent recycling promotional slots onto other devices
      if (existingLic.plan === 'promotional') {
        return jsonResponse(
          req,
          {
            ok: false,
            code: 'PROMO_RESET_NOT_SUPPORTED',
            message: 'لا يمكن إعادة ضبط الجهاز لتراخيص الحملات الترويجية.',
          },
          400
        );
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

    // ── Campaign Management Actions (Owner-Only, Server-Authorized) ──
    if (action === 'list_campaigns') {
      // Explicitly project safe fields ONLY — never return code_hash
      const { data: campaigns, error: campErr } = await supabase
        .from('promotional_campaigns')
        .select(
          'id, slug, name, max_activations, activations_count, expires_at, is_enabled, created_at, updated_at'
        )
        .order('created_at', { ascending: false });

      if (campErr) {
        console.error('admin list_campaigns error:', campErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      const nowMs = Date.now();
      const enriched = (campaigns ?? []).map((c) => ({
        ...c,
        remaining_slots: Math.max(0, Number(c.max_activations) - Number(c.activations_count)),
        is_expired: nowMs > Date.parse(c.expires_at),
      }));

      return jsonResponse(req, { ok: true, campaigns: enriched });
    }

    if (action === 'toggle_campaign') {
      if (!isUuid(body.campaignId) || typeof body.isEnabled !== 'boolean') {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }

      const { data: updatedCamp, error: updErr } = await supabase
        .from('promotional_campaigns')
        .update({ is_enabled: body.isEnabled })
        .eq('id', body.campaignId)
        .select(
          'id, slug, name, max_activations, activations_count, expires_at, is_enabled, created_at, updated_at'
        )
        .maybeSingle();

      if (updErr) {
        console.error('admin toggle_campaign error:', updErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }
      if (!updatedCamp) {
        return jsonResponse(req, { ok: false, code: 'NOT_FOUND' }, 404);
      }

      await supabase.from('promotional_campaign_audit_logs').insert({
        campaign_id: updatedCamp.id,
        actor,
        event_type: body.isEnabled ? 'campaign_enabled' : 'campaign_disabled',
        metadata: { slug: updatedCamp.slug, isEnabled: body.isEnabled },
      });

      return jsonResponse(req, {
        ok: true,
        campaign: {
          ...updatedCamp,
          remaining_slots: Math.max(
            0,
            Number(updatedCamp.max_activations) - Number(updatedCamp.activations_count)
          ),
          is_expired: Date.now() > Date.parse(updatedCamp.expires_at),
        },
      });
    }

    if (action === 'get_promo_maintenance') {
      const { data: state, error: stateErr } = await supabase
        .from('promo_maintenance_state')
        .select('key, is_enabled, reason, updated_by, updated_at')
        .eq('key', 'promo_activation')
        .maybeSingle();

      if (stateErr) {
        console.error('admin get_promo_maintenance error:', stateErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      return jsonResponse(req, {
        ok: true,
        maintenance: state ?? {
          key: 'promo_activation',
          is_enabled: true, // Fail-closed indicator if missing
          reason: null,
          updated_by: null,
          updated_at: null,
        },
      });
    }

    if (action === 'set_promo_maintenance') {
      if (typeof body.isEnabled !== 'boolean') {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }

      const reason =
        typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 200)
          : null;
      const nowIso = new Date().toISOString();

      const { data: updated, error: updErr } = await supabase
        .from('promo_maintenance_state')
        .upsert(
          {
            key: 'promo_activation',
            is_enabled: body.isEnabled,
            reason,
            updated_by: actor,
            updated_at: nowIso,
          },
          { onConflict: 'key' }
        )
        .select('key, is_enabled, reason, updated_by, updated_at')
        .single();

      if (updErr || !updated) {
        console.error('admin set_promo_maintenance error:', updErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      return jsonResponse(req, { ok: true, maintenance: updated });
    }

    if (action === 'list_campaign_activations') {
      if (!isUuid(body.campaignId)) {
        return jsonResponse(req, { ok: false, code: 'INVALID_REQUEST' }, 400);
      }

      const { data: activations, error: actErr } = await supabase
        .from('licenses')
        .select(
          `
          id,
          key_prefix,
          plan,
          status,
          campaign_id,
          customer_id,
          expires_at,
          customer_name,
          customer_contact,
          created_at,
          revoked_at,
          updated_at,
          customers (
            id,
            full_name,
            phone,
            created_at
          ),
          license_activations (
            id,
            device_id,
            device_label,
            activated_at,
            last_verified_at,
            is_active,
            reset_at
          ),
          promotional_campaign_claims (
            customer_id,
            customer_phone,
            claimed_at
          ),
          promotional_campaigns (
            slug,
            name
          )
        `
        )
        .eq('plan', 'promotional')
        .eq('campaign_id', body.campaignId)
        .order('created_at', { ascending: false });

      if (actErr) {
        console.error('admin list_campaign_activations error:', actErr);
        return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
      }

      const normalizedActivations = (activations ?? []).map((row) => {
        const record = row as Record<string, unknown>;
        const rawCustomer = record.customers;
        const customerObj = (Array.isArray(rawCustomer) ? rawCustomer[0] : rawCustomer) as
          | { id?: string; full_name?: string; phone?: string; created_at?: string }
          | null
          | undefined;
        const rawClaim = record.promotional_campaign_claims;
        const claimObj = (Array.isArray(rawClaim) ? rawClaim[0] : rawClaim) as
          | { customer_phone?: string | null }
          | null
          | undefined;
        const rawCamp = record.promotional_campaigns;
        const campObj = (Array.isArray(rawCamp) ? rawCamp[0] : rawCamp) as
          | { slug?: string; name?: string }
          | null
          | undefined;

        const customerPhone =
          customerObj?.phone ??
          claimObj?.customer_phone ??
          (typeof record.customer_contact === 'string' ? record.customer_contact : null);
        const customerName =
          customerObj?.full_name ??
          (typeof record.customer_name === 'string' ? record.customer_name : null);

        const {
          customers: _cust,
          promotional_campaign_claims: _claims,
          promotional_campaigns: _camp,
          ...rest
        } = record;

        return {
          ...rest,
          customer:
            customerObj && customerObj.id && customerObj.full_name && customerObj.phone
              ? {
                  id: customerObj.id,
                  full_name: customerObj.full_name,
                  phone: customerObj.phone,
                  created_at: customerObj.created_at ?? '',
                }
              : null,
          customer_name: customerName,
          customer_phone: customerPhone,
          campaign_name: campObj?.name ?? null,
        };
      });

      return jsonResponse(req, { ok: true, activations: normalizedActivations });
    }

    return jsonResponse(req, { ok: false, code: 'UNKNOWN_ACTION' }, 400);
  } catch (err) {
    console.error('admin-licenses unhandled error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse(req, { ok: false, code: 'SERVER_ERROR' }, 500);
  }
});

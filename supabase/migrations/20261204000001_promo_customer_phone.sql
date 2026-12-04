-- Drive Profit — Promotional Customer Phone Storage & Privacy Hardening
-- Additive migration:
--   - Associates validated Egyptian E.164 mobile numbers (+201[0125]XXXXXXXX) with promotional claims and licenses.
--   - Keeps customer_phone nullable so existing promotional licenses without phones keep working untouched.
--   - Never exposes phone numbers in audit logs or public views; service_role-only RLS remains intact.

alter table public.promotional_campaign_claims
  add column if not exists customer_phone text;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.promotional_campaign_claims'::regclass
       and conname = 'chk_promo_claims_customer_phone_e164'
  ) then
    alter table public.promotional_campaign_claims
      add constraint chk_promo_claims_customer_phone_e164
      check (customer_phone is null or customer_phone ~ '^\+201[0125][0-9]{8}$');
  end if;
end $$;

create index if not exists idx_promo_claims_campaign_phone
  on public.promotional_campaign_claims (campaign_id, customer_phone)
  where customer_phone is not null;

-- Replace 3-arg RPC cleanly with 4-arg RPC (default null maintains backwards SQL compatibility)
drop function if exists public.claim_promotional_license(text, text, text);

create or replace function public.claim_promotional_license(
  p_code_hash text,
  p_device_id text,
  p_device_label text default null,
  p_customer_phone text default null
)
returns table (
  outcome text,
  license_id uuid,
  key_prefix text,
  campaign_id uuid,
  campaign_slug text,
  expires_at timestamptz,
  activated_at timestamptz,
  server_time timestamptz,
  attestation_seq bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz;
  v_issue_now timestamptz;
  v_seq bigint;
  v_campaign public.promotional_campaigns%rowtype;
  v_claim public.promotional_campaign_claims%rowtype;
  v_lic public.licenses%rowtype;
  v_act public.license_activations%rowtype;
  v_new_license_id uuid;
  v_synthetic_hash text;
  v_new_slot integer;
begin
  -- Validate inputs before taking any row lock
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_device_id is null or char_length(p_device_id) not between 8 and 128 then
    return query
      select 'INVALID_REQUEST'::text, null::uuid, null::text, null::uuid, null::text,
             null::timestamptz, null::timestamptz, clock_timestamp(), null::bigint;
    return;
  end if;

  if p_customer_phone is not null and p_customer_phone !~ '^\+201[0125][0-9]{8}$' then
    return query
      select 'INVALID_PHONE'::text, null::uuid, null::text, null::uuid, null::text,
             null::timestamptz, null::timestamptz, clock_timestamp(), null::bigint;
    return;
  end if;

  -- Step 1: Acquire exclusive lock on campaign row BEFORE reading wall-clock time
  select pc.*
    into v_campaign
    from public.promotional_campaigns pc
   where pc.code_hash = p_code_hash
   for update;

  -- Step 2: Capture authoritative post-lock wall-clock time
  v_now := clock_timestamp();

  if not found then
    return query
      select 'INVALID_CODE'::text, null::uuid, null::text, null::uuid, null::text,
             null::timestamptz, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  -- Step 3: Check existing claim for (campaign_id, device_id)
  select *
    into v_claim
    from public.promotional_campaign_claims c
   where c.campaign_id = v_campaign.id
     and c.device_id = p_device_id;

  if found then
    select * into v_lic from public.licenses l where l.id = v_claim.license_id;

    if not found or v_lic.status = 'revoked' then
      insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
      values (v_campaign.id, v_claim.license_id, 'device', 'claim_denied', jsonb_build_object('reason', 'revoked'));
      return query
        select 'LICENSE_REVOKED'::text, v_claim.license_id, coalesce(v_lic.key_prefix, 'PROMO'),
               v_campaign.id, v_campaign.slug, coalesce(v_lic.expires_at, v_campaign.expires_at),
               null::timestamptz, v_now, null::bigint;
      return;
    end if;

    if v_now > least(v_campaign.expires_at, v_lic.expires_at) then
      insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
      values (v_campaign.id, v_lic.id, 'device', 'claim_denied', jsonb_build_object('reason', 'expired'));
      return query
        select 'CAMPAIGN_EXPIRED'::text, v_lic.id, v_lic.key_prefix, v_campaign.id, v_campaign.slug,
               v_lic.expires_at, null::timestamptz, v_now, null::bigint;
      return;
    end if;

    select *
      into v_act
      from public.license_activations a
     where a.license_id = v_lic.id
       and a.is_active = true;

    if found and v_act.device_id = p_device_id then
      v_issue_now := clock_timestamp();
      if v_issue_now > least(v_campaign.expires_at, v_lic.expires_at) then
        insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
        values (v_campaign.id, v_lic.id, 'device', 'claim_denied', jsonb_build_object('reason', 'expired'));
        return query
          select 'CAMPAIGN_EXPIRED'::text, v_lic.id, v_lic.key_prefix, v_campaign.id, v_campaign.slug,
                 v_lic.expires_at, null::timestamptz, v_issue_now, null::bigint;
        return;
      end if;

      -- Safely backfill customer_phone on idempotent re-activation only if previously unset
      if v_claim.customer_phone is null and p_customer_phone is not null then
        update public.promotional_campaign_claims c
           set customer_phone = p_customer_phone
         where c.id = v_claim.id;

        update public.licenses l
           set customer_contact = coalesce(l.customer_contact, p_customer_phone)
         where l.id = v_lic.id;
      end if;

      update public.license_activations a
         set last_verified_at = v_issue_now
       where a.id = v_act.id;

      v_seq := nextval('public.license_time_attestation_seq');

      insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
      values (v_campaign.id, v_lic.id, 'device', 'claim_idempotent', jsonb_build_object('campaignSlug', v_campaign.slug));

      return query
        select 'ALREADY_CLAIMED_SAME_DEVICE'::text, v_lic.id, v_lic.key_prefix, v_campaign.id, v_campaign.slug,
               v_lic.expires_at, v_act.activated_at, v_issue_now, v_seq;
      return;
    end if;

    insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
    values (v_campaign.id, v_lic.id, 'device', 'claim_denied', jsonb_build_object('reason', 'device_conflict'));
    return query
      select 'ALREADY_CLAIMED_CONFLICT'::text, v_lic.id, v_lic.key_prefix, v_campaign.id, v_campaign.slug,
             v_lic.expires_at, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  -- Step 4: Validate new claim under exclusive row lock (zero slot consumed on any rejection)
  if p_customer_phone is null or p_customer_phone !~ '^\+201[0125][0-9]{8}$' then
    return query
      select 'INVALID_PHONE'::text, null::uuid, null::text, null::uuid, null::text,
             null::timestamptz, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  if not v_campaign.is_enabled then
    insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
    values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'disabled'));
    return query
      select 'CAMPAIGN_DISABLED'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
             v_campaign.expires_at, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  if v_now > v_campaign.expires_at then
    insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
    values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'expired'));
    return query
      select 'CAMPAIGN_EXPIRED'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
             v_campaign.expires_at, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  if v_campaign.activations_count >= v_campaign.max_activations then
    insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
    values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'limit_reached'));
    return query
      select 'CAMPAIGN_LIMIT_REACHED'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
             v_campaign.expires_at, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  -- Step 5: Atomic issuance inside subtransaction (rolls back slot increment on boundary breach)
  begin
    update public.promotional_campaigns pc
       set activations_count = pc.activations_count + 1
     where pc.id = v_campaign.id
       and pc.is_enabled = true
       and pc.activations_count < pc.max_activations
       and clock_timestamp() <= pc.expires_at
    returning pc.activations_count, clock_timestamp()
         into v_new_slot, v_issue_now;

    if v_new_slot is null then
      v_issue_now := clock_timestamp();
      if v_issue_now > v_campaign.expires_at then
        insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
        values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'expired_at_issue'));
        return query
          select 'CAMPAIGN_EXPIRED'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
                 v_campaign.expires_at, null::timestamptz, v_issue_now, null::bigint;
      else
        insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
        values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'limit_reached'));
        return query
          select 'CAMPAIGN_LIMIT_REACHED'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
                 v_campaign.expires_at, null::timestamptz, v_issue_now, null::bigint;
      end if;
      return;
    end if;

    v_new_license_id := gen_random_uuid();
    v_synthetic_hash := encode(
      pg_catalog.sha256(convert_to('promo:' || v_campaign.id::text || ':' || v_new_license_id::text, 'UTF8')),
      'hex'
    );

    insert into public.licenses (
      id, key_hash, key_prefix, plan, status, max_devices, campaign_id, expires_at, customer_contact, notes
    )
    values (
      v_new_license_id,
      v_synthetic_hash,
      'PROMO',
      'promotional',
      'active',
      1,
      v_campaign.id,
      v_campaign.expires_at,
      p_customer_phone,
      'Campaign: ' || v_campaign.slug
    );

    insert into public.license_activations (
      license_id, device_id, device_label, activated_at, last_verified_at, is_active
    )
    values (
      v_new_license_id,
      p_device_id,
      nullif(left(trim(coalesce(p_device_label, '')), 120), ''),
      v_issue_now,
      v_issue_now,
      true
    );

    insert into public.promotional_campaign_claims (campaign_id, license_id, device_id, customer_phone, claimed_at)
    values (v_campaign.id, v_new_license_id, p_device_id, p_customer_phone, v_issue_now);

    -- Audit logs intentionally omit customer_phone / PII
    insert into public.license_audit_logs (license_id, actor, event_type, metadata)
    values (
      v_new_license_id,
      'device',
      'activated',
      jsonb_build_object('plan', 'promotional', 'campaignId', v_campaign.id, 'campaignSlug', v_campaign.slug, 'slot', v_new_slot)
    );

    insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
    values (
      v_campaign.id,
      v_new_license_id,
      'device',
      'claim_succeeded',
      jsonb_build_object('campaignSlug', v_campaign.slug, 'slot', v_new_slot)
    );

    if clock_timestamp() > v_campaign.expires_at then
      raise exception 'PROMO_EXPIRED_BEFORE_RETURN' using errcode = 'P9001';
    end if;

    v_seq := nextval('public.license_time_attestation_seq');
  exception
    when sqlstate 'P9001' then
      v_issue_now := clock_timestamp();
      insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
      values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'expired_pre_return'));
      return query
        select 'CAMPAIGN_EXPIRED'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
               v_campaign.expires_at, null::timestamptz, v_issue_now, null::bigint;
      return;
  end;

  return query
    select 'ACTIVATED'::text, v_new_license_id, 'PROMO'::text, v_campaign.id, v_campaign.slug,
           v_campaign.expires_at, v_issue_now, v_issue_now, v_seq;
end;
$$;

revoke all on function public.claim_promotional_license(text, text, text, text) from anon, authenticated, public;
grant execute on function public.claim_promotional_license(text, text, text, text) to service_role;

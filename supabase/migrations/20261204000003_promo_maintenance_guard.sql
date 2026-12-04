-- Drive Profit — Temporary Promo Activation Maintenance Guard
-- Additive migration:
--   - Adds singleton `public.promo_maintenance_state` (`key = 'promo_activation'`, default `false`)
--     with strict RLS (service_role only; zero access for anon/authenticated/public).
--   - Enforces fail-closed `PROMO_MAINTENANCE` check inside `_claim_promotional_license_core`
--     for all NEW promotional claims (before slot consumption, customers, licenses, or claims),
--     while preserving Lifetime activations, existing verification/offline receipts, legacy
--     same-device idempotency, and BOTH 4-arg and 5-arg RPC signatures intact.

create table if not exists public.promo_maintenance_state (
  key text primary key check (key = 'promo_activation'),
  is_enabled boolean not null default false,
  reason text check (reason is null or char_length(reason) <= 200),
  updated_by text,
  updated_at timestamptz not null default now()
);

insert into public.promo_maintenance_state (key, is_enabled, reason)
values ('promo_activation', false, null)
on conflict (key) do nothing;

alter table public.promo_maintenance_state enable row level security;
revoke all on table public.promo_maintenance_state from anon, authenticated, public;
grant select, insert, update on table public.promo_maintenance_state to service_role;

create or replace function public._claim_promotional_license_core(
  p_code_hash text,
  p_device_id text,
  p_device_label text,
  p_customer_phone text,
  p_customer_name text,
  p_legacy_four_arg boolean default false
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
  v_clean_name text;
  v_maintenance_enabled boolean;
  v_campaign public.promotional_campaigns%rowtype;
  v_claim public.promotional_campaign_claims%rowtype;
  v_lic public.licenses%rowtype;
  v_act public.license_activations%rowtype;
  v_customer_id uuid;
  v_new_license_id uuid;
  v_synthetic_hash text;
  v_new_slot integer;
begin
  -- Pre-lock request shape validation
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

  if p_legacy_four_arg then
    v_clean_name := coalesce(public.normalize_customer_name(p_customer_name), 'عميل ترويجي');
  else
    v_clean_name := public.normalize_customer_name(p_customer_name);
    if p_customer_name is not null and v_clean_name is null then
      return query
        select 'INVALID_NAME'::text, null::uuid, null::text, null::uuid, null::text,
               null::timestamptz, null::timestamptz, clock_timestamp(), null::bigint;
      return;
    end if;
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

  -- Step 3: Existing claim check (preserves legacy NULL-phone/NULL-customer idempotency)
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

  -- Step 4: Fail-closed promo maintenance guard for all NEW promotional claims
  select m.is_enabled
    into v_maintenance_enabled
    from public.promo_maintenance_state m
   where m.key = 'promo_activation';

  if v_maintenance_enabled is distinct from false then
    insert into public.promotional_campaign_audit_logs (campaign_id, actor, event_type, metadata)
    values (v_campaign.id, 'device', 'claim_denied', jsonb_build_object('reason', 'maintenance'));
    return query
      select 'PROMO_MAINTENANCE'::text, null::uuid, null::text, v_campaign.id, v_campaign.slug,
             v_campaign.expires_at, null::timestamptz, v_now, null::bigint;
    return;
  end if;

  if not p_legacy_four_arg and v_clean_name is null then
    return query
      select 'INVALID_NAME'::text, null::uuid, null::text, null::uuid, null::text,
             null::timestamptz, null::timestamptz, v_now, null::bigint;
    return;
  end if;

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

  -- Step 5: Atomic issuance inside subtransaction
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

    insert into public.customers (full_name, phone)
    values (v_clean_name, p_customer_phone)
    on conflict (phone) do update
      set full_name = case
            when public.customers.full_name = 'عميل ترويجي'
                 and excluded.full_name <> 'عميل ترويجي'
            then excluded.full_name
            else public.customers.full_name
          end
    returning id into v_customer_id;

    v_new_license_id := gen_random_uuid();
    v_synthetic_hash := encode(
      pg_catalog.sha256(convert_to('promo:' || v_campaign.id::text || ':' || v_new_license_id::text, 'UTF8')),
      'hex'
    );

    insert into public.licenses (
      id, key_hash, key_prefix, plan, status, max_devices, campaign_id, customer_id, expires_at, notes
    )
    values (
      v_new_license_id,
      v_synthetic_hash,
      'PROMO',
      'promotional',
      'active',
      1,
      v_campaign.id,
      v_customer_id,
      v_campaign.expires_at,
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

    insert into public.promotional_campaign_claims (campaign_id, license_id, device_id, customer_id, claimed_at)
    values (v_campaign.id, v_new_license_id, p_device_id, v_customer_id, v_issue_now);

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

revoke all on function public._claim_promotional_license_core(text, text, text, text, text, boolean)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

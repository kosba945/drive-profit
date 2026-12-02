-- Drive Profit — Promotional Campaign Schema, Atomic Slot RPC, Time Attestation Sequence & RLS
-- Additive migration: leaves all existing Lifetime licenses, bindings, and license_audit_logs untouched.

-- 1. Promotional campaigns configuration table (stores SHA-256 hash of code only, never plaintext)
create table if not exists public.promotional_campaigns (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  max_activations integer not null check (max_activations > 0),
  activations_count integer not null default 0
    check (activations_count >= 0 and activations_count <= max_activations),
  expires_at timestamptz not null,
  is_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.set_promotional_campaigns_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = clock_timestamp();
  return new;
end;
$$;

drop trigger if exists trg_promotional_campaigns_updated_at on public.promotional_campaigns;
create trigger trg_promotional_campaigns_updated_at
  before update on public.promotional_campaigns
  for each row execute function public.set_promotional_campaigns_updated_at();

-- 2. Monotonic sequence & RPC for signed server-time attestations across Edge Function isolates
create sequence if not exists public.license_time_attestation_seq
  as bigint
  start with 1
  increment by 1
  no cycle;

create or replace function public.next_time_attestation_meta()
returns table (
  seq bigint,
  server_time timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
    select nextval('public.license_time_attestation_seq')::bigint,
           clock_timestamp();
end;
$$;

-- 3. Additive, backward-compatible columns and constraints on public.licenses
alter table public.licenses
  add column if not exists campaign_id uuid references public.promotional_campaigns(id) on delete restrict,
  add column if not exists expires_at timestamptz;

do $$
declare
  v_conname text;
begin
  -- Surgically replace ONLY the legacy single-column 'lifetime'-only CHECK constraint
  -- defined on public.licenses(plan) in 20261128000001_lifetime_licenses.sql.
  -- Preserves every unrelated single-column and multi-column CHECK constraint.
  select c.conname
    into v_conname
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = c.conkey[1]
   where c.conrelid = 'public.licenses'::regclass
     and c.contype = 'c'
     and array_length(c.conkey, 1) = 1
     and a.attname = 'plan'
     and c.conname <> 'chk_licenses_plan'
     and pg_get_constraintdef(c.oid) in (
       'CHECK ((plan = ''lifetime''::text))',
       'CHECK ((plan = ANY (ARRAY[''lifetime''::text])))'
     )
   limit 1;

  if v_conname is not null then
    execute format('alter table public.licenses drop constraint %I', v_conname);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.licenses'::regclass
       and conname = 'chk_licenses_plan'
  ) then
    alter table public.licenses
      add constraint chk_licenses_plan
      check (plan in ('lifetime', 'promotional'));
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.licenses'::regclass
       and conname = 'chk_licenses_plan_isolation'
  ) then
    -- Existing lifetime rows (plan = 'lifetime', campaign_id IS NULL, expires_at IS NULL) satisfy this immediately.
    alter table public.licenses
      add constraint chk_licenses_plan_isolation
      check (
        (plan = 'lifetime' and expires_at is null and campaign_id is null)
        or
        (plan = 'promotional' and expires_at is not null and campaign_id is not null)
      );
  end if;
end $$;

create index if not exists idx_licenses_campaign_id
  on public.licenses (campaign_id)
  where campaign_id is not null;

-- 4. Per-campaign per-device claim guard (prevents duplicate slot usage and revoked-device reclaims)
create table if not exists public.promotional_campaign_claims (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.promotional_campaigns(id) on delete restrict,
  license_id uuid not null unique references public.licenses(id) on delete cascade,
  device_id text not null check (char_length(device_id) between 8 and 128),
  claimed_at timestamptz not null default now(),
  constraint uq_promo_claims_campaign_device unique (campaign_id, device_id)
);

create index if not exists idx_promo_claims_campaign_claimed
  on public.promotional_campaign_claims (campaign_id, claimed_at desc);

-- 5. Dedicated campaign-level audit trail (leaves existing public.license_audit_logs schema untouched)
create table if not exists public.promotional_campaign_audit_logs (
  id bigserial primary key,
  campaign_id uuid not null references public.promotional_campaigns(id) on delete restrict,
  license_id uuid references public.licenses(id) on delete set null,
  actor text not null,
  event_type text not null check (
    event_type in (
      'campaign_created',
      'campaign_enabled',
      'campaign_disabled',
      'claim_succeeded',
      'claim_denied',
      'claim_idempotent'
    )
  ),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_promo_campaign_audit_campaign_created
  on public.promotional_campaign_audit_logs (campaign_id, created_at desc);

-- 6. Atomic, transaction-safe promotional claim RPC (service_role only)
--
-- Authoritative Issuance Decision Timestamp & Exact Boundary Guarantee:
--   1) Exclusive row lock (`SELECT ... FOR UPDATE`) is acquired FIRST on `public.promotional_campaigns`.
--   2) `v_now := clock_timestamp()` is evaluated ONLY AFTER the lock is held (never pre-lock `now()`).
--   3) Inside an inner subtransaction block, the authoritative issuance decision occurs at the atomic
--      `UPDATE public.promotional_campaigns SET activations_count = activations_count + 1` statement
--      with predicate `is_enabled = true AND activations_count < max_activations AND clock_timestamp() <= expires_at`,
--      capturing `v_issue_now := clock_timestamp()` at the exact slot-reservation instant.
--   4) Immediately before `claim_promotional_license()` returns (pre-return recheck), it verifies
--      `clock_timestamp() <= v_campaign.expires_at`. If exceeded before return, raising custom SQLSTATE `P9001`
--      rolls back the inner subtransaction (`activations_count` + all inserts) cleanly so `0` slots are consumed,
--      while allowing any unrelated runtime error (including generic `P0001`) to abort the whole transaction.
--   5) Exact Guarantee: No activation whose post-lock issuance decision timestamp (`v_issue_now`) or
--      pre-return check timestamp exceeds `expires_at` (`2027-03-02T21:59:59.000Z`) can be issued or
--      returned as `ACTIVATED`. Note that physical WAL `COMMIT` occurs immediately after the function
--      returns to the caller and is outside PL/pgSQL control.
create or replace function public.claim_promotional_license(
  p_code_hash text,
  p_device_id text,
  p_device_label text default null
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
    -- Uses PostgreSQL core pg_catalog.sha256 (immune to extensions vs public schema search_path)
    v_synthetic_hash := encode(
      pg_catalog.sha256(convert_to('promo:' || v_campaign.id::text || ':' || v_new_license_id::text, 'UTF8')),
      'hex'
    );

    insert into public.licenses (
      id, key_hash, key_prefix, plan, status, max_devices, campaign_id, expires_at, notes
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

    insert into public.promotional_campaign_claims (campaign_id, license_id, device_id, claimed_at)
    values (v_campaign.id, v_new_license_id, p_device_id, v_issue_now);

    -- Per-license audit using existing untouched public.license_audit_logs schema
    insert into public.license_audit_logs (license_id, actor, event_type, metadata)
    values (
      v_new_license_id,
      'device',
      'activated',
      jsonb_build_object('plan', 'promotional', 'campaignId', v_campaign.id, 'campaignSlug', v_campaign.slug, 'slot', v_new_slot)
    );

    -- Campaign-level audit (strictly zero activation codes, keys, or customer PII)
    insert into public.promotional_campaign_audit_logs (campaign_id, license_id, actor, event_type, metadata)
    values (
      v_campaign.id,
      v_new_license_id,
      'device',
      'claim_succeeded',
      jsonb_build_object('campaignSlug', v_campaign.slug, 'slot', v_new_slot)
    );

    -- Pre-return expiration boundary recheck: roll back inner subtransaction if wall clock crossed expires_at before return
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

-- 7. Strict RLS and least-privilege grants across all new tables, sequences, and functions
alter table public.promotional_campaigns enable row level security;
alter table public.promotional_campaign_claims enable row level security;
alter table public.promotional_campaign_audit_logs enable row level security;

revoke all on table public.promotional_campaigns from anon, authenticated, public;
revoke all on table public.promotional_campaign_claims from anon, authenticated, public;
revoke all on table public.promotional_campaign_audit_logs from anon, authenticated, public;

revoke all on sequence public.promotional_campaign_audit_logs_id_seq from anon, authenticated, public;
revoke all on sequence public.license_time_attestation_seq from anon, authenticated, public;

revoke all on function public.set_promotional_campaigns_updated_at() from anon, authenticated, public;
revoke all on function public.next_time_attestation_meta() from anon, authenticated, public;
revoke all on function public.claim_promotional_license(text, text, text) from anon, authenticated, public;

grant execute on function public.next_time_attestation_meta() to service_role;
grant execute on function public.claim_promotional_license(text, text, text) to service_role;

-- 8. Seed initial promotional campaign (code stored as precomputed SHA-256 hex digest only; starts disabled for safe dark launch)
-- Fixed expiration: 2027-03-02 23:59:59 Africa/Cairo (UTC+2 EET) = 2027-03-02T21:59:59.000Z
insert into public.promotional_campaigns (
  slug, name, code_hash, max_activations, expires_at, is_enabled
)
values (
  'promo-2027-q1',
  'الحملة الترويجية (400 مستخدم — حتى 2 مارس 2027)',
  'b8aec95166496d56d9392a15b217efadb2e24588b05d2fa114b30faf8bf6891f',
  400,
  '2027-03-02T21:59:59.000Z'::timestamptz,
  false
)
on conflict (slug) do nothing;

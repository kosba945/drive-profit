-- Drive Profit — Customer Management v1 Schema, Safe Backfill & Zero-Downtime Dual RPC
-- Additive, zero-downtime migration:
--   1) Adds normalized `public.customers` table keyed by unique E.164 Egyptian mobile (`phone`)
--      with Unicode/Arabic-consistent name validation enforced at both table & RPC layers.
--   2) Links `public.licenses(customer_id)` and `public.promotional_campaign_claims(customer_id)`
--      without duplicating customer details onto new promotional license records.
--   3) Safely & deterministically backfills any existing `customer_phone` claims with validation
--      fallback to `'عميل ترويجي'`.
--   4) Keeps existing 4-argument `claim_promotional_license` operational alongside the new
--      5-argument signature so old Edge Function v3 and new Edge Function v4 work concurrently
--      with zero downtime and no need to pause live campaigns.
--   5) Never silently overwrites an existing real `full_name` (only upgrades placeholder `'عميل ترويجي'`).

-- 1. Unicode-aware, PostgreSQL C-locale-safe customer name normalization & validation
create or replace function public.is_unicode_letter_codepoint(p_cp integer)
returns boolean
language sql
immutable
as $$
  select
    -- ASCII Latin A-Z, a-z
    (p_cp between 65 and 90)
    or (p_cp between 97 and 122)
    -- Latin-1 Supplement & Extended Latin letters
    or (p_cp between 192 and 214)
    or (p_cp between 216 and 246)
    or (p_cp between 248 and 687)
    -- Greek, Cyrillic, Armenian
    or (p_cp between 880 and 1366)
    or (p_cp between 1377 and 1415)
    -- Hebrew letters
    or (p_cp between 1488 and 1514)
    -- Arabic letters (excluding Arabic digits, harakat diacritics, and punctuation)
    or (p_cp between 1568 and 1610)
    or (p_cp between 1646 and 1647)
    or (p_cp between 1649 and 1747)
    or (p_cp = 1749)
    or (p_cp between 1765 and 1766)
    or (p_cp between 1774 and 1775)
    or (p_cp between 1786 and 1788)
    or (p_cp = 1791)
    -- Arabic Supplement & Extended Arabic
    or (p_cp between 1872 and 1919)
    or (p_cp between 2208 and 2303)
    -- Arabic Presentation Forms-A/B (excluding ornate parens & BOM)
    or (p_cp between 64336 and 64829)
    or (p_cp between 64848 and 64975)
    or (p_cp between 65136 and 65278)
    -- Additional global Unicode letter blocks (CJK, Hangul, Kana, Indic base letters)
    or (p_cp between 12353 and 12543)
    or (p_cp between 13312 and 19903)
    or (p_cp between 19968 and 40959)
    or (p_cp between 44032 and 55203);
$$;

create or replace function public.normalize_customer_name(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_cleaned text;
  v_ch text;
  v_letter_count integer := 0;
begin
  if p_raw is null then
    return null;
  end if;

  -- Reject ASCII control chars (U+0000–U+001F, U+007F) and Unicode line/paragraph separators (U+2028, U+2029) BEFORE normalization
  if p_raw ~ '[\x00-\x1f\x7f\u2028\u2029]' then
    return null;
  end if;

  -- Collapse exact horizontal whitespace set to single ASCII space, then trim ASCII spaces explicitly
  v_cleaned := btrim(
    regexp_replace(
      p_raw,
      '[ \u00A0\u1680\u2000-\u200B\u202F\u205F\u3000\uFEFF]+',
      ' ',
      'g'
    ),
    ' '
  );

  if v_cleaned is null or char_length(v_cleaned) < 2 or char_length(v_cleaned) > 120 then
    return null;
  end if;

  for v_ch in select unnest(regexp_split_to_array(v_cleaned, ''))
  loop
    if public.is_unicode_letter_codepoint(ascii(v_ch)) then
      v_letter_count := v_letter_count + 1;
      if v_letter_count >= 2 then
        return v_cleaned;
      end if;
    end if;
  end loop;

  return null;
end;
$$;

-- 2. Dedicated customers table (enforces exact normalized validation at DB constraint layer)
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (
    public.normalize_customer_name(full_name) is not null
    and full_name = public.normalize_customer_name(full_name)
  ),
  phone text not null unique check (phone ~ '^\+201[0125][0-9]{8}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_customers_created_at
  on public.customers (created_at desc);

create or replace function public.set_customers_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.full_name is distinct from old.full_name
     or new.phone is distinct from old.phone then
    new.updated_at = clock_timestamp();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_customers_updated_at on public.customers;
create trigger trg_customers_updated_at
  before update on public.customers
  for each row execute function public.set_customers_updated_at();

-- 3. Nullable foreign keys linking licenses & promotional claims to customers
alter table public.licenses
  add column if not exists customer_id uuid references public.customers(id) on delete restrict;

create index if not exists idx_licenses_customer_id
  on public.licenses (customer_id)
  where customer_id is not null;

alter table public.promotional_campaign_claims
  add column if not exists customer_id uuid references public.customers(id) on delete restrict;

create index if not exists idx_promo_claims_customer_id
  on public.promotional_campaign_claims (customer_id)
  where customer_id is not null;

-- 4. Safe, deterministic, idempotent backfill for pre-existing claims with customer_phone
do $$
declare
  v_has_phone_col boolean;
  v_rec record;
  v_cust_id uuid;
  v_safe_name text;
begin
  select exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'promotional_campaign_claims'
       and column_name = 'customer_phone'
  ) into v_has_phone_col;

  if not v_has_phone_col then
    return;
  end if;

  for v_rec in
    select c.id as claim_id,
           c.license_id,
           c.customer_phone,
           c.customer_id as claim_customer_id,
           l.customer_name,
           l.customer_id as license_customer_id
      from public.promotional_campaign_claims c
      join public.licenses l on l.id = c.license_id
     where c.customer_phone is not null
       and c.customer_phone ~ '^\+201[0125][0-9]{8}$'
       and (c.customer_id is null or l.customer_id is null)
     order by c.claimed_at asc, c.id asc
  loop
    v_safe_name := coalesce(public.normalize_customer_name(v_rec.customer_name), 'عميل ترويجي');

    insert into public.customers (full_name, phone)
    values (v_safe_name, v_rec.customer_phone)
    on conflict (phone) do update
      set full_name = case
            when public.customers.full_name = 'عميل ترويجي'
                 and excluded.full_name <> 'عميل ترويجي'
            then excluded.full_name
            else public.customers.full_name
          end
    returning id into v_cust_id;

    if v_rec.claim_customer_id is null then
      update public.promotional_campaign_claims
         set customer_id = v_cust_id
       where id = v_rec.claim_id
         and customer_id is null;
    end if;

    if v_rec.license_customer_id is null then
      update public.licenses
         set customer_id = v_cust_id
       where id = v_rec.license_id
         and customer_id is null;
    end if;
  end loop;
end $$;

-- 5. Strict RLS & least-privilege grants on `public.customers` and helper functions
alter table public.customers enable row level security;
revoke all on table public.customers from anon, authenticated, public;
grant select, insert, update, delete on table public.customers to service_role;

revoke all on function public.set_customers_updated_at() from anon, authenticated, public;
revoke all on function public.is_unicode_letter_codepoint(integer) from anon, authenticated, public;
revoke all on function public.normalize_customer_name(text) from anon, authenticated, public;
grant execute on function public.is_unicode_letter_codepoint(integer) to service_role;
grant execute on function public.normalize_customer_name(text) to service_role;

-- 6. Shared internal promotional claim engine (never directly exposed via API/RPC roles)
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
    -- Transitional 4-arg caller (Edge Function v3 before v4 cutover) uses placeholder unless real name exists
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

      -- Legacy NULL-phone/NULL-customer claims remain idempotent without consuming a slot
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

  -- Step 4: Every genuinely NEW claim requires valid Egyptian E.164 phone and (in 5-arg v4) valid customer name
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

  -- Step 5: Atomic issuance inside subtransaction (rolls back customer link, slot & inserts on boundary breach)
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

    -- Safe customer deduplication & name preservation policy:
    --   - New phone -> inserts customer row.
    --   - Existing phone with placeholder 'عميل ترويجي' -> upgrades to real name when provided.
    --   - Existing phone with real name -> NEVER silently overwrites full_name; preserves updated_at via trigger.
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

    -- Audit logs strictly omit customer name and phone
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

-- Drop obsolete 3-arg RPC if somehow still present, while keeping 4-arg RPC intact during cutover
drop function if exists public.claim_promotional_license(text, text, text);

-- 7. Transitional 4-arg RPC (keeps Edge Function v3 working seamlessly during zero-downtime deploy)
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
language sql
security definer
set search_path = public
as $$
  select *
    from public._claim_promotional_license_core(
      p_code_hash,
      p_device_id,
      p_device_label,
      p_customer_phone,
      null::text,
      true
    );
$$;

revoke all on function public.claim_promotional_license(text, text, text, text) from anon, authenticated, public;
grant execute on function public.claim_promotional_license(text, text, text, text) to service_role;

-- 8. New 5-arg CRM RPC (no defaults on p_customer_name / signature so PostgREST resolves 4-arg vs 5-arg unambiguously)
create or replace function public.claim_promotional_license(
  p_code_hash text,
  p_device_id text,
  p_device_label text,
  p_customer_phone text,
  p_customer_name text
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
language sql
security definer
set search_path = public
as $$
  select *
    from public._claim_promotional_license_core(
      p_code_hash,
      p_device_id,
      p_device_label,
      p_customer_phone,
      p_customer_name,
      false
    );
$$;

revoke all on function public.claim_promotional_license(text, text, text, text, text) from anon, authenticated, public;
grant execute on function public.claim_promotional_license(text, text, text, text, text) to service_role;

-- Refresh PostgREST schema cache immediately so new customers relation & 5-arg RPC are discoverable
notify pgrst, 'reload schema';

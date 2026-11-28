-- Drive Profit — Lifetime License Activation Schema & RLS
-- Phase 1 Migration: licenses, license_activations, license_rate_limits, license_audit_logs, admin_users

create extension if not exists pgcrypto;

-- 1. Licenses table (stores SHA-256 hash only, never plaintext keys)
create table if not exists public.licenses (
  id uuid primary key default gen_random_uuid(),
  key_hash text not null unique,
  key_prefix text not null,
  plan text not null default 'lifetime' check (plan in ('lifetime')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  max_devices integer not null default 1 check (max_devices = 1),
  customer_name text,
  notes text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists idx_licenses_status on public.licenses (status);
create index if not exists idx_licenses_created_at on public.licenses (created_at desc);

-- 2. Device activations table (enforces strictly 1 active device per license at DB level)
create table if not exists public.license_activations (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.licenses(id) on delete cascade,
  device_id text not null,
  device_label text,
  activated_at timestamptz not null default now(),
  last_verified_at timestamptz not null default now(),
  is_active boolean not null default true,
  reset_at timestamptz
);

create unique index if not exists idx_license_activations_one_active_per_license
  on public.license_activations (license_id)
  where is_active = true;

create index if not exists idx_license_activations_license_device
  on public.license_activations (license_id, device_id);

-- 3. Rate limiting table (protects against brute-force license key guessing)
create table if not exists public.license_rate_limits (
  id bigserial primary key,
  identifier text not null,
  action text not null check (action in ('activate', 'verify')),
  attempt_count integer not null default 1,
  window_start timestamptz not null default now(),
  blocked_until timestamptz,
  constraint uq_license_rate_limits_identifier_action unique (identifier, action)
);

-- 4. Audit log table
create table if not exists public.license_audit_logs (
  id bigserial primary key,
  license_id uuid references public.licenses(id) on delete set null,
  actor text not null,
  event_type text not null check (
    event_type in (
      'generated',
      'activated',
      'verified',
      'activation_denied',
      'revoked',
      'restored',
      'device_reset',
      'updated'
    )
  ),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_license_audit_logs_license_id
  on public.license_audit_logs (license_id, created_at desc);

-- 5. Server-side owner/admin authorization table (linked to Supabase Auth users)
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner')),
  created_at timestamptz not null default now()
);

-- Updated_at trigger for licenses
create or replace function public.set_licenses_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_licenses_updated_at on public.licenses;
create trigger trg_licenses_updated_at
  before update on public.licenses
  for each row execute function public.set_licenses_updated_at();

-- Atomic rate-limit helper (callable only by service_role)
create or replace function public.check_license_rate_limit(
  p_identifier text,
  p_action text,
  p_max_attempts integer default 5,
  p_window_seconds integer default 900,
  p_block_seconds integer default 1800
)
returns table (
  allowed boolean,
  remaining integer,
  retry_after_seconds integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_row public.license_rate_limits%rowtype;
begin
  select *
    into v_row
    from public.license_rate_limits
   where identifier = p_identifier
     and action = p_action
   for update;

  if not found then
    insert into public.license_rate_limits (identifier, action, attempt_count, window_start, blocked_until)
    values (p_identifier, p_action, 1, v_now, null);

    return query select true, greatest(p_max_attempts - 1, 0), 0;
    return;
  end if;

  -- Currently blocked
  if v_row.blocked_until is not null and v_row.blocked_until > v_now then
    return query select false, 0, ceil(extract(epoch from (v_row.blocked_until - v_now)))::integer;
    return;
  end if;

  -- Window expired -> reset counter
  if v_row.window_start + make_interval(secs => p_window_seconds) <= v_now then
    update public.license_rate_limits
       set attempt_count = 1,
           window_start = v_now,
           blocked_until = null
     where id = v_row.id;

    return query select true, greatest(p_max_attempts - 1, 0), 0;
    return;
  end if;

  -- Within window -> increment
  if v_row.attempt_count >= p_max_attempts then
    update public.license_rate_limits
       set attempt_count = v_row.attempt_count + 1,
           blocked_until = v_now + make_interval(secs => p_block_seconds)
     where id = v_row.id;

    return query select false, 0, p_block_seconds;
    return;
  end if;

  update public.license_rate_limits
     set attempt_count = v_row.attempt_count + 1
   where id = v_row.id;

  return query select true, greatest(p_max_attempts - (v_row.attempt_count + 1), 0), 0;
end;
$$;

-- Enable Row Level Security on ALL license tables
alter table public.licenses enable row level security;
alter table public.license_activations enable row level security;
alter table public.license_rate_limits enable row level security;
alter table public.license_audit_logs enable row level security;
alter table public.admin_users enable row level security;

-- Strictly deny direct client (anon / authenticated) access to all license tables and rate-limit RPC.
-- All operations MUST flow through authenticated / rate-limited Edge Functions using service_role.
revoke all on table public.licenses from anon, authenticated, public;
revoke all on table public.license_activations from anon, authenticated, public;
revoke all on table public.license_rate_limits from anon, authenticated, public;
revoke all on table public.license_audit_logs from anon, authenticated, public;
revoke all on table public.admin_users from anon, authenticated, public;

revoke all on function public.check_license_rate_limit(text, text, integer, integer, integer) from anon, authenticated, public;
grant execute on function public.check_license_rate_limit(text, text, integer, integer, integer) to service_role;

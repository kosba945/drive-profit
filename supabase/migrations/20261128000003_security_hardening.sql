-- Phase 4 Security Hardening Migration
-- 1. Lock down search_path on trigger function
create or replace function public.set_licenses_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 2. Enforce device_id length constraints at the database layer
do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'chk_license_activations_device_id_length'
  ) then
    alter table public.license_activations
      add constraint chk_license_activations_device_id_length
      check (char_length(device_id) between 8 and 128);
  end if;
end $$;

-- 3. Make check_license_rate_limit resilient against concurrent first-insert race conditions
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
  -- Ensure row exists without throwing unique violation under concurrent first requests
  insert into public.license_rate_limits (identifier, action, attempt_count, window_start, blocked_until)
  values (p_identifier, p_action, 0, v_now, null)
  on conflict (identifier, action) do nothing;

  select *
    into v_row
    from public.license_rate_limits
   where identifier = p_identifier
     and action = p_action
   for update;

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

  -- Within window -> check limit before allowing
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

-- 4. Explicitly revoke sequence privileges from anon, authenticated, and public
revoke all on sequence public.license_rate_limits_id_seq from anon, authenticated, public;
revoke all on sequence public.license_audit_logs_id_seq from anon, authenticated, public;

-- Re-verify function execution privileges
revoke all on function public.set_licenses_updated_at() from anon, authenticated, public;
revoke all on function public.check_license_rate_limit(text, text, integer, integer, integer) from anon, authenticated, public;
grant execute on function public.check_license_rate_limit(text, text, integer, integer, integer) to service_role;

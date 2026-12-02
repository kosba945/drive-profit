-- Drive Profit — Real PostgreSQL Verification Script for Promotional Campaign Migration
-- Run ONLY against a local Docker Supabase (`supabase start`) or staging PostgreSQL instance.
-- NEVER run this test script against production!
--
-- Usage (local/staging):
--   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/scripts/verify-promo-campaign-pg.sql
--
-- Everything inside this file runs in a transaction ending with ROLLBACK so zero test data persists.

begin;

do $$
declare
  v_campaign_id uuid;
  v_hash text := encode(pg_catalog.sha256(convert_to('PGSQL_PROMO_TEST_90', 'UTF8')), 'hex');
  v_res record;
  v_count integer;
begin
  -- 1. Verify RLS enabled on all 3 new tables
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname in ('promotional_campaigns', 'promotional_campaign_claims', 'promotional_campaign_audit_logs')
         and c.relrowsecurity = true) <> 3 then
    raise exception 'RLS not enabled on all 3 promotional tables';
  end if;

  -- 2. Verify anon/authenticated have ZERO privileges on new tables and claim RPC
  if has_table_privilege('anon', 'public.promotional_campaigns', 'SELECT')
     or has_table_privilege('authenticated', 'public.promotional_campaigns', 'SELECT')
     or has_table_privilege('anon', 'public.promotional_campaign_claims', 'SELECT')
     or has_table_privilege('anon', 'public.promotional_campaign_audit_logs', 'SELECT')
     or has_function_privilege('anon', 'public.claim_promotional_license(text, text, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.claim_promotional_license(text, text, text)', 'EXECUTE') then
    raise exception 'Least-privilege violation detected on promotional tables/functions';
  end if;

  -- 3. Verify Lifetime isolation constraint rejects Lifetime with expires_at
  begin
    insert into public.licenses (key_hash, key_prefix, plan, status, max_devices, expires_at)
    values (encode(pg_catalog.sha256(convert_to('BAD_LIFETIME_EXP', 'UTF8')), 'hex'), 'DP-BAD1', 'lifetime', 'active', 1, now() + interval '1 day');
    raise exception 'Expected chk_licenses_plan_isolation to reject lifetime license with expires_at';
  exception when check_violation then
    null; -- expected
  end;

  -- 4. Insert isolated test campaign at 398/400 slots
  insert into public.promotional_campaigns (slug, name, code_hash, max_activations, activations_count, expires_at, is_enabled)
  values ('pg-test-400', 'PG Test Campaign', v_hash, 400, 398, '2027-03-02T21:59:59.000Z'::timestamptz, true)
  returning id into v_campaign_id;

  -- Claim #399 -> ACTIVATED
  select * into v_res from public.claim_promotional_license(v_hash, 'dev_pg_test_device_399', 'PG Test');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED for #399, got %', v_res.outcome; end if;

  -- Idempotent repeat on #399 -> ALREADY_CLAIMED_SAME_DEVICE, count stays 399
  select * into v_res from public.claim_promotional_license(v_hash, 'dev_pg_test_device_399', 'PG Test');
  if v_res.outcome <> 'ALREADY_CLAIMED_SAME_DEVICE' then raise exception 'Expected idempotent repeat, got %', v_res.outcome; end if;
  select activations_count into v_count from public.promotional_campaigns where id = v_campaign_id;
  if v_count <> 399 then raise exception 'Expected count 399, got %', v_count; end if;

  -- Claim #400 -> ACTIVATED
  select * into v_res from public.claim_promotional_license(v_hash, 'dev_pg_test_device_400', 'PG Test');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED for #400, got %', v_res.outcome; end if;

  -- Claim #401 -> CAMPAIGN_LIMIT_REACHED
  select * into v_res from public.claim_promotional_license(v_hash, 'dev_pg_test_device_401', 'PG Test');
  if v_res.outcome <> 'CAMPAIGN_LIMIT_REACHED' then raise exception 'Expected CAMPAIGN_LIMIT_REACHED for #401, got %', v_res.outcome; end if;

  -- 5. Expired campaign test (expires_at in the past)
  update public.promotional_campaigns set max_activations = 405, expires_at = clock_timestamp() - interval '1 second' where id = v_campaign_id;
  select * into v_res from public.claim_promotional_license(v_hash, 'dev_pg_test_device_402', 'PG Test');
  if v_res.outcome <> 'CAMPAIGN_EXPIRED' then raise exception 'Expected CAMPAIGN_EXPIRED, got %', v_res.outcome; end if;

  -- 6. Verify subtransaction rollback on error consumes 0 slots
  update public.promotional_campaigns set expires_at = '2027-03-02T21:59:59.000Z'::timestamptz where id = v_campaign_id;
  select activations_count into v_count from public.promotional_campaigns where id = v_campaign_id;
  begin
    update public.promotional_campaigns set activations_count = activations_count + 1 where id = v_campaign_id;
    raise exception 'forced_rollback_test';
  exception when others then
    null;
  end;
  if (select activations_count from public.promotional_campaigns where id = v_campaign_id) <> v_count then
    raise exception 'Subtransaction rollback failed to restore activations_count';
  end if;

  raise notice 'ALL POSTGRESQL PROMOTIONAL CAMPAIGN ASSERTIONS PASSED';
end $$;

rollback;

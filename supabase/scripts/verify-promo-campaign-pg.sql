-- Drive Profit — Real PostgreSQL Verification Script for Customer Management v1 & Promo Migration
-- Run ONLY against a local PostgreSQL / Docker Supabase (`supabase start`) or isolated Staging PostgreSQL instance.
-- NEVER run this test script against production!
--
-- Usage:
--   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/scripts/verify-promo-campaign-pg.sql
--
-- Everything inside this file runs inside a transaction ending with ROLLBACK so zero test data persists.

begin;

do $$
declare
  v_campaign_a uuid;
  v_campaign_b uuid;
  v_hash_a text := encode(pg_catalog.sha256(convert_to('PGSQL_PROMO_TEST_90', 'UTF8')), 'hex');
  v_hash_b text := encode(pg_catalog.sha256(convert_to('PGSQL_PROMO_TEST_B', 'UTF8')), 'hex');
  v_res record;
  v_count integer;
  v_cust_row public.customers%rowtype;
  v_updated_before timestamptz;
  v_updated_after timestamptz;
  v_lic_cust uuid;
  v_claim_cust uuid;
  v_bad_names text[] := array[
    '',
    '   ',
    'أ',
    'A',
    'أ1',
    '123456',
    '٠١٢٣٤٥',
    '---...',
    '😀👍',
    'أ😀',
    E'أحمد\nعلي',
    E'أحمد\tعلي',
    'أحمد' || chr(8232) || 'علي',
    chr(8232) || 'أحمد علي',
    'أحمد علي' || chr(8232),
    'أحمد' || chr(8233) || 'علي',
    chr(8233) || 'أحمد علي',
    'أحمد علي' || chr(8233),
    'أحمد' || chr(127) || 'علي',
    chr(12288) || chr(12288),
    chr(65279) || chr(65279),
    repeat('أ', 121)
  ];
  v_bad text;
  v_ws_cps integer[] := array[
    32, 160, 5760,
    8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8203,
    8239, 8287, 12288, 65279
  ];
  v_cp integer;
  v_ws text;
  v_norm text;
begin
  -- 1. Verify RLS enabled on promotional + customers + maintenance tables
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname in ('promotional_campaigns', 'promotional_campaign_claims', 'promotional_campaign_audit_logs', 'customers', 'promo_maintenance_state')
         and c.relrowsecurity = true) <> 5 then
    raise exception 'RLS not enabled on all promotional/customers/maintenance tables';
  end if;

  -- 2. Verify obsolete 3-arg RPC is gone, while transitional 4-arg and new 5-arg both exist
  if to_regprocedure('public.claim_promotional_license(text, text, text)') is not null then
    raise exception 'Obsolete 3-arg claim_promotional_license signature still exists';
  end if;
  if to_regprocedure('public.claim_promotional_license(text, text, text, text)') is null
     or to_regprocedure('public.claim_promotional_license(text, text, text, text, text)') is null then
    raise exception 'Expected both 4-arg (transitional) and 5-arg claim_promotional_license RPCs to exist';
  end if;

  -- 3. Verify least-privilege grants across anon, authenticated, PUBLIC, and service_role
  if has_table_privilege('anon', 'public.promotional_campaigns', 'SELECT')
     or has_table_privilege('authenticated', 'public.promotional_campaigns', 'SELECT')
     or has_table_privilege('anon', 'public.promotional_campaign_claims', 'SELECT')
     or has_table_privilege('anon', 'public.promotional_campaign_audit_logs', 'SELECT')
     or has_table_privilege('anon', 'public.customers', 'SELECT')
     or has_table_privilege('authenticated', 'public.customers', 'SELECT')
     or has_table_privilege('anon', 'public.promo_maintenance_state', 'SELECT')
     or has_table_privilege('authenticated', 'public.promo_maintenance_state', 'SELECT')
     or has_table_privilege('public', 'public.promo_maintenance_state', 'SELECT')
     or has_function_privilege('anon', 'public.claim_promotional_license(text, text, text, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.claim_promotional_license(text, text, text, text)', 'EXECUTE')
     or has_function_privilege('public', 'public.claim_promotional_license(text, text, text, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.claim_promotional_license(text, text, text, text, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.claim_promotional_license(text, text, text, text, text)', 'EXECUTE')
     or has_function_privilege('public', 'public.claim_promotional_license(text, text, text, text, text)', 'EXECUTE')
     or has_function_privilege('public', 'public._claim_promotional_license_core(text, text, text, text, text, boolean)', 'EXECUTE')
     or has_function_privilege('service_role', 'public._claim_promotional_license_core(text, text, text, text, text, boolean)', 'EXECUTE') then
    raise exception 'Least-privilege violation detected on promotional/customers tables or functions';
  end if;

  if not has_table_privilege('service_role', 'public.customers', 'SELECT, INSERT, UPDATE, DELETE')
     or not has_function_privilege('service_role', 'public.claim_promotional_license(text, text, text, text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.claim_promotional_license(text, text, text, text, text)', 'EXECUTE') then
    raise exception 'Missing expected service_role privileges on customers or RPC functions';
  end if;

  -- 4. Verify Lifetime isolation & compatibility (allows Lifetime without customer_id/expires_at; rejects expires_at on lifetime)
  insert into public.licenses (key_hash, key_prefix, plan, status, max_devices)
  values (encode(pg_catalog.sha256(convert_to('GOOD_LIFETIME_PG', 'UTF8')), 'hex'), 'DP-GOOD', 'lifetime', 'active', 1);

  begin
    insert into public.licenses (key_hash, key_prefix, plan, status, max_devices, expires_at)
    values (encode(pg_catalog.sha256(convert_to('BAD_LIFETIME_EXP', 'UTF8')), 'hex'), 'DP-BAD1', 'lifetime', 'active', 1, now() + interval '1 day');
    raise exception 'Expected chk_licenses_plan_isolation to reject lifetime license with expires_at';
  exception when check_violation then
    null; -- expected
  end;

  -- 5. Verify direct table CHECK constraints & Unicode whitespace/control normalization
  foreach v_bad in array v_bad_names loop
    begin
      insert into public.customers (full_name, phone) values (v_bad, '+201099990001');
      raise exception 'Expected public.customers CHECK constraint to reject invalid full_name: %', quote_nullable(v_bad);
    exception when check_violation then
      null; -- expected
    end;
  end loop;

  foreach v_cp in array v_ws_cps loop
    v_ws := chr(v_cp);
    v_norm := public.normalize_customer_name(v_ws || 'أحمد' || v_ws || v_ws || 'علي' || v_ws);
    if v_norm is distinct from 'أحمد علي' then
      raise exception 'Expected exact normalized output "أحمد علي" for ws U+%s, got %', to_hex(v_cp), quote_nullable(v_norm);
    end if;
    if public.normalize_customer_name(v_ws || v_ws) is not null then
      raise exception 'Expected NULL for whitespace-only input U+%', to_hex(v_cp);
    end if;
  end loop;

  for v_cp in 1..31 loop
    v_ws := chr(v_cp);
    if public.normalize_customer_name(v_ws || 'أحمد علي') is not null
       or public.normalize_customer_name('أحمد' || v_ws || 'علي') is not null
       or public.normalize_customer_name('أحمد علي' || v_ws) is not null then
      raise exception 'Control char U+% was not rejected by normalize_customer_name', to_hex(v_cp);
    end if;
  end loop;

  -- 6. Seed two isolated test campaigns (A at 396/400 slots, B at 0/50 slots)
  insert into public.promotional_campaigns (slug, name, code_hash, max_activations, activations_count, expires_at, is_enabled)
  values ('pg-test-a-400', 'PG Test Campaign A', v_hash_a, 400, 396, '2027-03-02T21:59:59.000Z'::timestamptz, true)
  returning id into v_campaign_a;

  insert into public.promotional_campaigns (slug, name, code_hash, max_activations, activations_count, expires_at, is_enabled)
  values ('pg-test-b-50', 'PG Test Campaign B', v_hash_b, 50, 0, '2027-03-02T21:59:59.000Z'::timestamptz, true)
  returning id into v_campaign_b;

  -- 6a. Seed legacy NULL-phone claim (#397) + pre-migration invalid-name phone claim for backfill simulation
  declare
    v_legacy_lic_id uuid := gen_random_uuid();
    v_backfill_bad_lic_id uuid := gen_random_uuid();
    v_backfill_good_lic_id uuid := gen_random_uuid();
    v_bf_rec record;
    v_bf_cust uuid;
    v_bf_name text;
  begin
    -- Legacy NULL-phone/NULL-customer claim
    insert into public.licenses (id, key_hash, key_prefix, plan, status, max_devices, campaign_id, expires_at, notes)
    values (
      v_legacy_lic_id,
      encode(pg_catalog.sha256(convert_to('pg-legacy:' || v_legacy_lic_id::text, 'UTF8')), 'hex'),
      'PROMO', 'promotional', 'active', 1, v_campaign_a, '2027-03-02T21:59:59.000Z'::timestamptz, 'PG Legacy Null Phone'
    );
    insert into public.license_activations (license_id, device_id, device_label, is_active)
    values (v_legacy_lic_id, 'dev_pg_legacy_null_phone', 'PG Legacy', true);
    insert into public.promotional_campaign_claims (campaign_id, license_id, device_id, customer_phone)
    values (v_campaign_a, v_legacy_lic_id, 'dev_pg_legacy_null_phone', null);

    -- Simulated pre-migration rows for backfill testing (same phone: first has bad name '1234', second has valid 'ياسر محمود')
    insert into public.licenses (id, key_hash, key_prefix, plan, status, max_devices, campaign_id, customer_name, expires_at)
    values
      (v_backfill_bad_lic_id, encode(pg_catalog.sha256(convert_to('pg-bf1:' || v_backfill_bad_lic_id::text, 'UTF8')), 'hex'),
       'PROMO', 'promotional', 'active', 1, v_campaign_a, '1234', '2027-03-02T21:59:59.000Z'::timestamptz),
      (v_backfill_good_lic_id, encode(pg_catalog.sha256(convert_to('pg-bf2:' || v_backfill_good_lic_id::text, 'UTF8')), 'hex'),
       'PROMO', 'promotional', 'active', 1, v_campaign_b, '  ياسر   محمود  ', '2027-03-02T21:59:59.000Z'::timestamptz);
    insert into public.promotional_campaign_claims (campaign_id, license_id, device_id, customer_phone, claimed_at)
    values
      (v_campaign_a, v_backfill_bad_lic_id, 'dev_pg_backfill_01', '+201055551111', '2026-12-03T10:00:00Z'),
      (v_campaign_b, v_backfill_good_lic_id, 'dev_pg_backfill_02', '+201055551111', '2026-12-03T11:00:00Z');

    -- Execute exact backfill logic
    for v_bf_rec in
      select c.id as claim_id, c.license_id, c.customer_phone, c.customer_id as claim_customer_id,
             l.customer_name, l.customer_id as license_customer_id
        from public.promotional_campaign_claims c
        join public.licenses l on l.id = c.license_id
       where c.customer_phone is not null
         and c.customer_phone ~ '^\+201[0125][0-9]{8}$'
         and (c.customer_id is null or l.customer_id is null)
       order by c.claimed_at asc, c.id asc
    loop
      v_bf_name := coalesce(public.normalize_customer_name(v_bf_rec.customer_name), 'عميل ترويجي');
      insert into public.customers (full_name, phone)
      values (v_bf_name, v_bf_rec.customer_phone)
      on conflict (phone) do update
        set full_name = case
              when public.customers.full_name = 'عميل ترويجي'
                   and excluded.full_name <> 'عميل ترويجي'
              then excluded.full_name
              else public.customers.full_name
            end
      returning id into v_bf_cust;
      update public.promotional_campaign_claims set customer_id = v_bf_cust where id = v_bf_rec.claim_id and customer_id is null;
      update public.licenses set customer_id = v_bf_cust where id = v_bf_rec.license_id and customer_id is null;
    end loop;

    select * into v_cust_row from public.customers where phone = '+201055551111';
    if v_cust_row.full_name <> 'ياسر محمود' then
      raise exception 'Expected backfill to sanitize invalid name to placeholder then upgrade to real name, got %', v_cust_row.full_name;
    end if;
    if (select customer_id from public.licenses where id = v_backfill_bad_lic_id) <> v_cust_row.id
       or (select customer_id from public.promotional_campaign_claims where license_id = v_backfill_bad_lic_id) <> v_cust_row.id then
      raise exception 'Backfill failed to link customer_id to licenses and claims';
    end if;
  end;

  -- Legacy NULL-phone/NULL-customer device repeating same-device claim works on both 4-arg and 5-arg RPCs without slot change
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_legacy_null_phone', 'PG Legacy', null);
  if v_res.outcome <> 'ALREADY_CLAIMED_SAME_DEVICE' then
    raise exception 'Expected ALREADY_CLAIMED_SAME_DEVICE on 4-arg legacy repeat, got %', v_res.outcome;
  end if;
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_legacy_null_phone', 'PG Legacy', null, null);
  if v_res.outcome <> 'ALREADY_CLAIMED_SAME_DEVICE' then
    raise exception 'Expected ALREADY_CLAIMED_SAME_DEVICE on 5-arg legacy repeat, got %', v_res.outcome;
  end if;
  select activations_count into v_count from public.promotional_campaigns where id = v_campaign_a;
  if v_count <> 396 then raise exception 'Expected count 396 after legacy repeats, got %', v_count; end if;

  -- 7. Validate all invalid customer names are rejected via 5-arg RPC BEFORE consuming slots
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_new_null_name', 'PG Test', '+201012345678', null);
  if v_res.outcome <> 'INVALID_NAME' then raise exception 'Expected INVALID_NAME for NULL name, got %', v_res.outcome; end if;

  foreach v_bad in array v_bad_names loop
    select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_bad_name_probe', 'PG Test', '+201012345678', v_bad);
    if v_res.outcome <> 'INVALID_NAME' then
      raise exception 'Expected INVALID_NAME from 5-arg RPC for %, got %', quote_nullable(v_bad), v_res.outcome;
    end if;
  end loop;

  -- 8. Validate NULL/invalid phones rejected before consuming slots
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_new_null_phone', 'PG Test', null, 'أحمد علي');
  if v_res.outcome <> 'INVALID_PHONE' then raise exception 'Expected INVALID_PHONE for new NULL phone, got %', v_res.outcome; end if;
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_new_bad_phone', 'PG Test', '+201312345678', 'أحمد علي');
  if v_res.outcome <> 'INVALID_PHONE' then raise exception 'Expected INVALID_PHONE for bad phone, got %', v_res.outcome; end if;
  select activations_count into v_count from public.promotional_campaigns where id = v_campaign_a;
  if v_count <> 396 then raise exception 'Expected count 396 after rejected calls, got %', v_count; end if;

  -- 9. Transitional 4-arg RPC works seamlessly for Edge Function v3 callers (creates customer with placeholder 'عميل ترويجي')
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_397', 'Edge v3', '+201012345678');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED via 4-arg transitional RPC (#397), got %', v_res.outcome; end if;
  select * into v_cust_row from public.customers where phone = '+201012345678';
  if v_cust_row.full_name <> 'عميل ترويجي' then
    raise exception 'Expected transitional 4-arg RPC to store placeholder name, got %', v_cust_row.full_name;
  end if;
  v_updated_before := v_cust_row.updated_at;

  -- 10. Placeholder 'عميل ترويجي' IS upgraded when 5-arg RPC supplies real name + updated_at advances
  perform pg_sleep(0.01);
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_398', 'Edge v4', '+201012345678', '  خالد   إبراهيم  ');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED for #398, got %', v_res.outcome; end if;
  select * into v_cust_row from public.customers where phone = '+201012345678';
  if v_cust_row.full_name <> 'خالد إبراهيم' then
    raise exception 'Expected placeholder upgrade to Khaled Ibrahim, got %', v_cust_row.full_name;
  end if;
  if v_cust_row.updated_at <= v_updated_before then
    raise exception 'Expected trg_customers_updated_at to advance updated_at when placeholder upgraded to real name';
  end if;
  v_updated_after := v_cust_row.updated_at;

  -- 11. Existing real name is NEVER overwritten when another activation supplies a different name + updated_at preserved
  perform pg_sleep(0.01);
  select * into v_res from public.claim_promotional_license(v_hash_b, 'dev_pg_cross_campaign_01', 'PG Campaign B', '+201012345678', 'اسم مختلف تماما');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED on Campaign B, got %', v_res.outcome; end if;
  if (select count(*) from public.customers where phone = '+201012345678') <> 1 then
    raise exception 'Duplicate customer record created for +201012345678 across campaigns';
  end if;
  select * into v_cust_row from public.customers where phone = '+201012345678';
  if v_cust_row.full_name <> 'خالد إبراهيم' then
    raise exception 'Real customer full_name was silently overwritten with %', v_cust_row.full_name;
  end if;
  if v_cust_row.updated_at <> v_updated_after then
    raise exception 'Expected updated_at to remain unchanged when customer row had no change';
  end if;

  -- Verify FK consistency on licenses & claims
  select customer_id into v_lic_cust from public.licenses where id = v_res.license_id;
  select customer_id into v_claim_cust from public.promotional_campaign_claims where license_id = v_res.license_id;
  if v_lic_cust <> v_cust_row.id or v_claim_cust <> v_cust_row.id then
    raise exception 'FK mismatch between licenses/claims and customers';
  end if;

  -- Verify ON DELETE RESTRICT prevents deleting linked customer
  begin
    delete from public.customers where id = v_cust_row.id;
    raise exception 'Expected ON DELETE RESTRICT to prevent deleting referenced customer';
  exception when foreign_key_violation then
    null; -- expected
  end;

  -- 12. Remaining slots #399, #400 succeed, #401 hits CAMPAIGN_LIMIT_REACHED
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_399', 'PG Test', '+201112345678', 'Khaled Hassan');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED for #399, got %', v_res.outcome; end if;

  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_400', 'PG Test', '+201112345678', 'Khaled Hassan');
  if v_res.outcome <> 'ACTIVATED' then raise exception 'Expected ACTIVATED for #400, got %', v_res.outcome; end if;

  -- Idempotent repeat on #400
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_400', 'PG Test', '+201112345678', 'Khaled Hassan');
  if v_res.outcome <> 'ALREADY_CLAIMED_SAME_DEVICE' then raise exception 'Expected idempotent repeat on #400, got %', v_res.outcome; end if;

  -- #401 limit reached
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_401', 'PG Test', '+201212345678', 'محمد سعيد');
  if v_res.outcome <> 'CAMPAIGN_LIMIT_REACHED' then raise exception 'Expected CAMPAIGN_LIMIT_REACHED for #401, got %', v_res.outcome; end if;

  -- 13. Expiration boundary & subtransaction rollback check
  update public.promotional_campaigns set max_activations = 405, expires_at = clock_timestamp() - interval '1 second' where id = v_campaign_a;
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_test_device_402', 'PG Test', '+201512345678', 'سامي حسن');
  if v_res.outcome <> 'CAMPAIGN_EXPIRED' then raise exception 'Expected CAMPAIGN_EXPIRED, got %', v_res.outcome; end if;

  -- 14. Promo maintenance guard: enabled blocks NEW claims, preserves same-device retry, fails closed when row missing
  update public.promotional_campaigns set expires_at = '2027-03-02T21:59:59.000Z'::timestamptz where id = v_campaign_a;
  update public.promo_maintenance_state set is_enabled = true where key = 'promo_activation';

  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_maint_new_01', 'PG Maint', '+201599990001', 'عادل سمير');
  if v_res.outcome <> 'PROMO_MAINTENANCE' then
    raise exception 'Expected PROMO_MAINTENANCE when enabled, got %', v_res.outcome;
  end if;
  if exists (select 1 from public.customers where phone = '+201599990001') then
    raise exception 'Maintenance mode must not create customer records';
  end if;

  -- Same-device legacy idempotency continues working even during maintenance
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_legacy_null_phone', 'PG Legacy', null, null);
  if v_res.outcome <> 'ALREADY_CLAIMED_SAME_DEVICE' then
    raise exception 'Expected ALREADY_CLAIMED_SAME_DEVICE for legacy device during maintenance, got %', v_res.outcome;
  end if;

  -- Missing maintenance row must fail CLOSED
  delete from public.promo_maintenance_state where key = 'promo_activation';
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_maint_missing_row', 'PG Maint', '+201599990002', 'عادل سمير');
  if v_res.outcome <> 'PROMO_MAINTENANCE' then
    raise exception 'Expected fail-closed PROMO_MAINTENANCE when state row missing, got %', v_res.outcome;
  end if;

  -- Re-opening maintenance allows new promotional claim cleanly
  insert into public.promo_maintenance_state (key, is_enabled) values ('promo_activation', false);
  select * into v_res from public.claim_promotional_license(v_hash_a, 'dev_pg_maint_reopened_01', 'PG Maint', '+201599990003', 'عادل سمير');
  if v_res.outcome <> 'ACTIVATED' then
    raise exception 'Expected ACTIVATED after maintenance disabled, got %', v_res.outcome;
  end if;

  raise notice 'ALL POSTGRESQL CUSTOMER MANAGEMENT V1 ASSERTIONS PASSED';
end $$;

rollback;

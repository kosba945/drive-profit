-- Drive Profit — Explicit Least-Privilege service_role Table & Sequence Grants
-- Additive, idempotent migration for Hosted Supabase PostgreSQL 17+, where default ACLs
-- for tables/sequences owned by `postgres` do not automatically grant DML/sequence rights to `service_role`.
--
-- Scope:
--   - Grants SELECT, INSERT, UPDATE, DELETE to `service_role` ONLY on the 8 license/campaign tables.
--   - Grants USAGE, SELECT, UPDATE to `service_role` ONLY on the 4 license/campaign sequences.
--   - Leaves RLS enabled on all 8 tables and leaves `anon`, `authenticated`, and `public` strictly revoked.
--   - Does NOT touch any unrelated tables, sequences, functions, or existing migrations.

-- 1. Explicit DML privileges for service_role on the 8 license & promotional campaign tables
grant select, insert, update, delete on table public.licenses to service_role;
grant select, insert, update, delete on table public.license_activations to service_role;
grant select, insert, update, delete on table public.license_rate_limits to service_role;
grant select, insert, update, delete on table public.license_audit_logs to service_role;
grant select, insert, update, delete on table public.admin_users to service_role;
grant select, insert, update, delete on table public.promotional_campaigns to service_role;
grant select, insert, update, delete on table public.promotional_campaign_claims to service_role;
grant select, insert, update, delete on table public.promotional_campaign_audit_logs to service_role;

-- 2. Explicit sequence privileges for service_role on the 4 license & promotional campaign sequences
grant usage, select, update on sequence public.license_time_attestation_seq to service_role;
grant usage, select, update on sequence public.promotional_campaign_audit_logs_id_seq to service_role;
grant usage, select, update on sequence public.license_rate_limits_id_seq to service_role;
grant usage, select, update on sequence public.license_audit_logs_id_seq to service_role;

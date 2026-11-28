# Drive Profit — Supabase Lifetime License Backend Setup & Security Guide

This directory contains the PostgreSQL migrations, Row Level Security (RLS) policies, local key generation script, and Supabase Edge Functions for Drive Profit's one-time lifetime license activation system.

---

## 1. Architecture & Security Model

- **One-Time Lifetime License (1 Active Device per Key)**:
  - Each customer receives one lifetime key (`DP-XXXX-XXXX-XXXX`).
  - Database-level partial unique index (`idx_license_activations_one_active_per_license`) guarantees atomically that a license can never have more than one active device at a time.
- **SHA-256 Key Hashing Only**:
  - Plaintext license keys are **never** stored in PostgreSQL. Only `key_hash` (SHA-256 hex) and `key_prefix` (e.g., `DP-A1B2` for admin display) are saved.
  - Plaintext keys are displayed **once** to the owner immediately upon generation.
- **Strict Row Level Security (RLS)**:
  - RLS is enabled on all 5 tables (`licenses`, `license_activations`, `license_rate_limits`, `license_audit_logs`, `admin_users`).
  - Direct `anon`, `authenticated`, and `public` access to all tables, sequences, and helper functions is revoked. All reads and writes flow through Edge Functions using `SUPABASE_SERVICE_ROLE_KEY`.
- **Signed Offline Activation Receipts (ECDSA P-256 / SHA-256)**:
  - On successful online activation, `activate-license` signs a compact receipt (`base64url(payload).base64url(signature)`) containing `{ v, licenseId, keyPrefix, deviceId, plan, issuedAt }` using `LICENSE_SIGNING_PRIVATE_KEY` (stored exclusively in Supabase Edge Function Secrets).
  - The frontend verifies the signature and `deviceId` binding offline using Web Crypto API and only the public key (`VITE_LICENSE_PUBLIC_KEY`).
- **Owner-Only Admin Authorization**:
  - `admin-licenses` requires a valid Supabase Auth Bearer JWT AND a matching row in `public.admin_users` with `role = 'owner'`.
  - No hardcoded admin credentials exist anywhere in the codebase.
- **Abuse & Rate-Limit Protection**:
  - `activate-license` enforces both per-IP (5 attempts / 15 min, 30-min block) and per-device (8 attempts / 15 min) rate limiting via the atomic `check_license_rate_limit` PostgreSQL RPC, prioritizing proxy-set headers (`cf-connecting-ip`, `x-real-ip`) before `x-forwarded-for`.

---

## 2. Step-by-Step Supabase Setup

### Step 1 — Create a Supabase Project
1. Create a new project in [Supabase](https://supabase.com/dashboard).
2. Note your **Project URL** (`https://<project-ref>.supabase.co`) and **Publishable / Anon Key** (Settings → API).
   - **Never** copy `service_role` or secret keys into `.env.local` or Vercel frontend variables.

### Step 2 — Apply All Database Migrations (in Order)
Run the 3 migration files in `supabase/migrations/` in chronological order:
1. `supabase/migrations/20261128000001_lifetime_licenses.sql`
2. `supabase/migrations/20261128000002_add_customer_contact.sql`
3. `supabase/migrations/20261128000003_security_hardening.sql`

Using Supabase CLI:
```bash
supabase link --project-ref <YOUR_PROJECT_REF>
supabase db push
```
Or run each SQL file in order inside **Supabase Dashboard → SQL Editor**.

### Step 3 — Generate ECDSA P-256 Signing Keys Locally
Run locally on your machine (do **not** commit or share the private key):
```bash
node supabase/scripts/generate-signing-keys.mjs
```
This outputs:
- `LICENSE_SIGNING_PRIVATE_KEY` → Supabase Edge Function Secret **ONLY**
- `LICENSE_SIGNING_PUBLIC_KEY` → Supabase Edge Function Secret
- `VITE_LICENSE_PUBLIC_KEY` → Frontend `.env.local` and Vercel env var (public key, safe for clients)

### Step 4 — Set Supabase Edge Function Secrets
Configure these secrets via CLI (or **Dashboard → Edge Functions → Secrets**):
```bash
supabase secrets set LICENSE_SIGNING_PRIVATE_KEY="<YOUR_GENERATED_PKCS8_PRIVATE_KEY>"
supabase secrets set LICENSE_SIGNING_PUBLIC_KEY="<YOUR_GENERATED_SPKI_PUBLIC_KEY>"
supabase secrets set RATE_LIMIT_SALT="<RANDOM_32_PLUS_CHAR_SECRET>"
supabase secrets set ALLOWED_ORIGIN="https://your-domain.vercel.app,http://localhost:5173"
```
*(Note: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase into Edge Functions.)*

### Step 5 — Deploy Edge Functions
```bash
supabase functions deploy activate-license
supabase functions deploy verify-license
supabase functions deploy admin-licenses
```
*(All 3 functions are configured in `supabase/config.toml`; `admin-licenses` verifies the owner's Supabase Auth JWT and `admin_users` record directly in server code.)*

### Step 6 — Create the Owner Admin Account
1. Go to **Supabase Dashboard → Authentication → Users → Add User** and create your owner account with a strong email & password (disable public signups in **Authentication → Providers → Email** if you don't want non-owner users registering accounts).
2. Copy the created user's `UUID` and run in **SQL Editor**:
```sql
insert into public.admin_users (user_id, role)
values ('<OWNER-AUTH-USER-UUID>', 'owner');
```

---

## 3. Owner Operations (Generate, Reset Device, Revoke)

1. Open `https://your-domain.vercel.app/admin` and sign in with your Supabase Auth owner email & password.
2. **Generate License Key**: Click **توليد ترخيص جديد**, enter customer name, phone/email, and notes. Copy the displayed `DP-XXXX-XXXX-XXXX` key immediately (it is shown only once).
3. **Reset Device Activation** (when a customer buys a new phone or clears Safari/Chrome data): Locate the customer's license → click **إعادة ضبط الجهاز** → confirm. The customer can immediately reactivate using their original key on the new device.
4. **Revoke / Restore**: Click **إلغاء الترخيص** (or **استعادة**) and confirm.

---

## 4. Offline Verification & Known Limitations

- **Offline Usage**: After first-time online activation, the signed ECDSA P-256 receipt is verified locally via Web Crypto API on every startup. Drivers can use Drive Profit offline indefinitely.
- **Revocation & Device-Reset Propagation Delay**: Because the app works offline, revoking a license or resetting a device takes effect on the customer's old device **the next time that device connects to the internet** (automatically checked on reconnect and every 24 hours online, or immediately via Settings → **تحقق من الترخيص الآن**). A device kept permanently offline will retain offline access until it reconnects.
- **Clearing Browser Storage (iOS Safari / Android Chrome)**: Clearing website data removes the local `localStorage` receipt and `deviceId`. The driver's key remains bound to the old `deviceId` until the owner clicks **إعادة ضبط الجهاز** in `/admin`.

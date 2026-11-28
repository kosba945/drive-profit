# Drive Profit — Security Architecture & Threat Model

This document describes the security controls actually implemented in **Drive Profit**, the boundaries of its offline-first threat model, and clearly separates **implemented controls** from **future security proposals**.

---

## 1. Threat Model Overview

Drive Profit protects two distinct domains:
1. **Driver Financial Data (Local):** Trip history, earnings, fuel, and maintenance records belong solely to the driver and are stored locally in IndexedDB with zero telemetry or cloud upload.
2. **Commercial Lifetime Licensing & Admin Operations (Server-Enforced):** Protects against key sharing across devices, offline receipt forgery, brute-force license guessing, unauthorized direct database access, and unauthorized access to owner administration.

| Threat | Implemented Mitigation |
| --- | --- |
| **Database leak exposes unused license keys** | Plaintext license keys are never stored. PostgreSQL stores only `SHA-256(normalizedKey)` (`key_hash`) and a non-sensitive 7-character `key_prefix` (`DP-XXXX`). |
| **Sharing one license key across multiple phones** | `public.license_activations` enforces a PostgreSQL partial unique index (`where is_active = true`) limiting each license to strictly **1 active device**, resistant to concurrent race conditions (`23505 → HTTP 409`). |
| **Forging offline receipts without a valid key** | Receipts are asymmetrically signed with **ECDSA P-256 (`SHA-256`)**. The private key exists solely in Supabase Edge Function Secrets; the frontend holds only the SPKI public key. |
| **Copying a valid receipt to another device** | The signed receipt payload embeds `deviceId` (a browser-generated local identifier stored in `localStorage`, not a hardware-backed identity). On startup, `verifyOfflineReceipt()` checks both the cryptographic signature and `payload.deviceId === localDeviceId`. License state is excluded from JSON backups so user data exports cannot clone licenses. |
| **Brute-force guessing of license keys** | Keys have 60 bits of cryptographic randomness (`crypto.getRandomValues` across a 32-char unambiguous alphabet, 12 chars). `activate-license` enforces atomic dual IP (5 attempts / 15 min, 30-min block) and per-device (8 attempts / 15 min) rate limiting via `check_license_rate_limit()`. |
| **Direct Supabase REST scraping / tampering** | Row Level Security (RLS) is enabled on all 5 tables (`licenses`, `license_activations`, `license_rate_limits`, `license_audit_logs`, `admin_users`) and all privileges are revoked from `anon`, `authenticated`, and `public` (tables, sequences, and RPCs). Verified live: `HTTP 401` (`42501`). |
| **Unauthorized access to `/admin`** | Frontend route hiding is **not** relied upon. `admin-licenses` validates the caller's Supabase Auth Bearer JWT via `supabase.auth.getUser(jwt)` and verifies a matching `role = 'owner'` row in `public.admin_users` server-side. No hardcoded admin credentials exist. |
| **Cross-origin abuse & stale cached auth** | Edge Functions enforce an `ALLOWED_ORIGIN` allowlist (omitting `Access-Control-Allow-Origin` for unlisted browser origins with `Vary: Origin`) and `Cache-Control: no-store`. Workbox enforces `NetworkOnly` for `https://*.supabase.co/*`. |

---

## 2. Cryptographic Implementation

### License Key Generation & Hashing
- **Generation (`supabase/functions/_shared/crypto.ts`):** Uses `crypto.getRandomValues(new Uint8Array(12))` mapped over 32 unambiguous characters (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, excluding `0/O/1/I`) formatted as `DP-XXXX-XXXX-XXXX`.
- **Storage:** Normalized keys are hashed with `SHA-256` (`crypto.subtle.digest`) and stored in `public.licenses.key_hash` (`UNIQUE`). The plaintext key is returned **once** to the authenticated owner in the `admin-licenses` response and never persisted.

### ECDSA P-256 Offline Activation Receipts
- **Algorithm:** ECDSA over NIST P-256 (`prime256v1`) with `SHA-256`, chosen over Ed25519 for native Web Crypto API (`crypto.subtle`) support across both older iOS Safari and modern Android/desktop browsers.
- **Token Structure:** `base64url(jsonPayload).base64url(ieeeP1363Signature)`
- **Signed Payload (`v: 1`):**
  ```json
  {
    "v": 1,
    "licenseId": "uuid",
    "keyPrefix": "DP-XXXX",
    "deviceId": "dev_...",
    "plan": "lifetime",
    "issuedAt": "ISO-8601 timestamp"
  }
  ```
- **Verification (`src/license/receiptCrypto.ts` & `verify-license/index.ts`):**
  - Imports the SPKI public key via `crypto.subtle.importKey` (hardened to strip outer env quotes and normalize escaped `\r\n`/`\n` newlines).
  - Verifies the ECDSA signature over the base64url payload bytes.
  - Validates schema fields and enforces `parsed.deviceId === expectedDeviceId`.
  - Corrupted, tampered, or device-mismatched receipts are immediately cleared from `localStorage`, returning the user safely to the Activation Screen without affecting IndexedDB trip records.

---

## 3. Database RLS, Edge Function Authorization & Rate Limiting

### Row Level Security & Least Privilege
Defined in `supabase/migrations/20261128000001_lifetime_licenses.sql` and hardened in `20261128000003_security_hardening.sql`:
- `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` on all 5 license/admin tables.
- `REVOKE ALL` from `anon`, `authenticated`, and `public` on all 5 tables, their `bigserial` sequences, `set_licenses_updated_at()`, and `check_license_rate_limit(...)`.
- `GRANT EXECUTE ON FUNCTION public.check_license_rate_limit(...) TO service_role` only.
- Fixed `set search_path = public` on both PL/pgSQL functions (`set_licenses_updated_at` and `check_license_rate_limit`).

### Edge Function Execution & Authorization
- All 3 Edge Functions deploy with `verify_jwt = false` in `supabase/config.toml` because:
  - `activate-license` and `verify-license` serve unauthenticated drivers (no Supabase user accounts required).
  - `admin-licenses` explicitly extracts and verifies the owner's Supabase Auth Bearer JWT via `supabaseAdmin.auth.getUser(jwt)` and queries `public.admin_users` (`user_id = user.id AND role = 'owner'`). Missing/invalid tokens return `401 UNAUTHORIZED`; valid non-owner tokens return `403 FORBIDDEN`.
- `admin-licenses` validates UUID syntax on `licenseId` before querying PostgreSQL and writes audit records to `public.license_audit_logs`.

### Rate Limiting
- `supabase/functions/_shared/rateLimit.ts` extracts client IP prioritizing proxy-controlled headers (`cf-connecting-ip` → `x-real-ip` → trailing `x-forwarded-for`) to reduce client IP-header spoofing, hashes the identifier with `RATE_LIMIT_SALT`, and calls `check_license_rate_limit` (`INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` row locking).
- `activate-license` fails closed if the rate-limit RPC errors; `verify-license` allows up to **30 checks per 15 minutes per IP + device pair**, with a **15-minute block** when exceeded.

---

## 4. Secret Management Boundaries

| Variable / Secret | Classification | Where Stored | Never Stored In |
| --- | :---: | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret** | Supabase Edge Function runtime (auto-injected) | Frontend `VITE_*`, `dist/`, Git |
| `LICENSE_SIGNING_PRIVATE_KEY` | **Secret** | Supabase Edge Function Secrets only | Frontend `VITE_*`, `dist/`, Git, clipboard files |
| `RATE_LIMIT_SALT` | **Secret** | Supabase Edge Function Secrets only | Frontend `VITE_*`, Git |
| `LICENSE_SIGNING_PUBLIC_KEY` | Public | Supabase Edge Function Secrets | — |
| `ALLOWED_ORIGIN` | Config | Supabase Edge Function Secrets | — |
| `VITE_SUPABASE_URL` | Public | `.env.local` & Vercel Production Env | — |
| `VITE_SUPABASE_ANON_KEY` | Public (`sb_publishable_*`) | `.env.local` & Vercel Production Env | — |
| `VITE_LICENSE_PUBLIC_KEY` | Public (SPKI PEM) | `.env.local` & Vercel Production Env | — |

- Production Vite builds disable source maps (`dist/assets/*.map` absent; Vercel returns `HTTP 403`).
- `.gitignore` excludes `.env`, `.env.local`, `.env.*` (except placeholder `.env.example`), `*.pem`, `*.key`, `*.textClipping`, and `supabase/.temp/`.

---

## 5. Offline Limitations & Client-Side Trust Boundaries

Users and reviewers should understand three inherent architectural trade-offs of an offline-first PWA:

1. **Offline Revocation & Device-Reset Delay:**
   - Once activated, the app verifies the signed receipt locally offline on startup.
   - If the owner revokes a license or resets a device while the previously bound phone is offline, that phone retains offline access until it next connects to the internet (checked automatically on browser `online` events, every 24 hours when online, or manually via Settings → **تحقق من الترخيص الآن**).
   - Transient network or `5xx` errors during background verification intentionally do **not** lock out an activated driver.
2. **Browser-Generated `deviceId` & `localStorage` Cloning Boundaries:**
   - Because standard web browsers do not expose hardware serials or hardware-backed attestation to PWAs, `deviceId` (`dev_<uuid>`) is a **browser-generated local identifier** persisted in `localStorage`, not a hardware-backed identity.
   - JSON user backups intentionally exclude `localStorage` license keys so exporting/importing financial data cannot clone a license. However, a user with direct browser storage access who manually extracts and clones both `drive-profit-device-id-v1` and `drive-profit-license-receipt-v1` into another browser profile would present the same `deviceId` and signed receipt; clearing website data conversely removes both values and requires an owner device reset in `/admin`.
3. **Client-Side JavaScript Modification:**
   - As with any client-side web application, a technical user with browser DevTools could patch JavaScript locally in their own browser. Cryptographic ECDSA receipts prevent casual key sharing, receipt forgery, and cross-device copying, while server-side enforcement protects single-device activation, key generation, and `/admin` integrity.

---

## 6. Implemented Controls vs. Future Proposals

### Currently Implemented & Verified
- SHA-256 key hashing, ECDSA P-256 receipt signing/verification (`k2` active in production), atomic 1-device partial unique index, strict RLS + `REVOKE ALL`, dual IP/device rate limiting, server-side `admin_users` owner auth, CORS origin allowlisting, Workbox `NetworkOnly` for Supabase, and HTTP headers in [vercel.json](vercel.json): `HSTS` (Vercel), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and narrowed `Content-Security-Policy-Report-Only`.

### Planned / Future Design Proposals *(Not Yet Implemented)*
1. **Enforcing `Content-Security-Policy`:** Currently deployed as `Content-Security-Policy-Report-Only` with `connect-src` narrowed to the exact project origin (`0` violations observed in isolated E2E and live smoke testing). Promotion to enforcing `Content-Security-Policy` is planned after manual mobile Safari/Chrome & `/admin` observation.
2. **Zero-Downtime Multi-Key Rotation (`kid` + Legacy Verifier + Silent Re-Issuance):** Currently only a single active public key is configured (`v: 1` receipts carry no `kid`). For future post-launch rotations after paying customers are active, [QA_REPORT.md](QA_REPORT.md) documents a staged multi-key verification and silent receipt-upgrade design.

---

## 7. Reporting a Security Issue

If you discover a security vulnerability in Drive Profit, please **do not** open a public GitHub issue containing exploit details or keys. Contact the repository owner directly via GitHub private security advisory or email with reproduction steps and impact details.

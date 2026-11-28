# Drive Profit — Comprehensive QA & Security Audit Report

**Audit Date:** 2026-11-28  
**Production URL Audited (Read-Only):** `https://drive-profit-eight.vercel.app`  
**Local Commit Baseline:** `74590c1` (`main`) + Phase 4 local security fixes & isolated E2E test suite (uncommitted)  
**Scope:** End-to-end security review, isolated automated testing (Vitest + Playwright Chromium), and strictly read-only live production verification.

---

## 1. Executive Summary & Readiness Score

### Readiness Score: **8.0 / 10**

| Dimension | Score | Evidence |
| --- | --- | --- |
| Security Posture (RLS, CORS, Auth, Secrets) | 9.0 / 10 | Live RLS `401` across all 5 tables; live CORS blocks untrusted origins; live `/admin` API rejects unauthenticated/anon tokens (`401`); zero secrets in `src/`, live bundle, or Git history; Critical untracked `.textClipping` private-key file deleted locally. |
| Isolated Functional & E2E Reliability | 9.5 / 10 | **26 / 26** automated tests passed (**18/18** Vitest + **8/8** Playwright Chromium E2E) covering licensing, offline verification, admin lifecycle, financial math, backup isolation, and mobile RTL. |
| PWA & Production Infrastructure | 8.5 / 10 | HTTPS + HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, valid Arabic RTL manifest, live Service Worker registered with `NetworkOnly` Supabase rule, 0 console/page errors, 0 horizontal overflow on `390×844`. Missing `Content-Security-Policy` header. |
| Live Write-Path Verification & Feature Parity | 5.0 / 10 | Live activation, duplicate-device `409`, admin login/reset/revoke were intentionally **not executed** against production per audit rules; Phase 4 local fixes are not yet deployed; **Guest Mode** is not implemented. |

> **Important:** Because live write-path activation/admin lifecycle tests have not yet been executed against production and Phase 4 fixes are uncommitted/undeployed, the deployment is **not yet signed off for full commercial launch** until those remaining steps are completed.

---

## 2. Clear Separation of Results: Isolated vs. Live Production

### A. Isolated Local / Mock Environment Results (Executed)

All license activation, duplicate-device, reset, revocation, restoration, and rate-limit tests ran exclusively in an isolated local environment (`https://qa-isolated.supabase.test` with ephemeral per-run ECDSA P-256 keys). Zero requests were sent to real Supabase during these suites.

| Suite | Runner | Passed | Failed | Skipped | Duration |
| --- | --- | :---: | :---: | :---: | :---: |
| `src/__tests__/calculations.test.ts` | Vitest | 6 | 0 | 0 | 2ms |
| `src/__tests__/persistence.test.ts` | Vitest | 3 | 0 | 0 | 22ms |
| `src/__tests__/license.test.ts` | Vitest | 7 | 0 | 0 | 23ms |
| `src/__tests__/admin.test.ts` | Vitest | 2 | 0 | 0 | 12ms |
| `e2e/admin-flow.spec.ts` | Playwright (Chromium) | 2 | 0 | 0 | 18.3s |
| `e2e/license-flow.spec.ts` | Playwright (Chromium) | 4 | 0 | 0 | 3.7s |
| `e2e/core-pwa.spec.ts` | Playwright (Chromium) | 2 | 0 | 0 | 5.6s |
| **Total Automated (Isolated)** | **Vitest + Playwright** | **26** | **0** | **0** | — |

- **TypeScript + Vite Production Build (`npm run build`)**: **Passed** (`0` TS errors; generated `dist/sw.js` and `dist/manifest.webmanifest`; 15 precached entries, 973.35 KiB).
- **Post-Fix Secret Scan (Workspace, `dist/`, Git History)**: **Passed** (`WORKSPACE_SECRET_HITS: NONE`, `GIT_HISTORY_SECRET_HITS: NONE`).

---

### B. Live Production Read-Only Checks (`https://drive-profit-eight.vercel.app`)

Strictly read-only probes executed with zero mutations, zero admin sign-in attempts, and zero QA license activations:

| Check | Status | Actual Live Production Result |
| --- | :---: | --- |
| Vercel SPA Routes (`/`, `/admin`) | **Passed** | Both return `HTTP 200` (`text/html; charset=utf-8`), no 404 on direct route load. |
| HTTP Security Headers | **Passed** *(note CSP)* | `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`. No `Content-Security-Policy` header yet. |
| Production JS Bundle Secret Scan (`/assets/index-CJC4B8rB.js`, 914 KB) | **Passed** | `sb_secret_`: `false`; `PRIVATE KEY`: `false`; `service_role`: `false`; `LICENSE_SIGNING_PRIVATE_KEY`: `false`; non-placeholder `DP-` keys: `0`; source map `.map`: `HTTP 403`. |
| Direct Unauthenticated Supabase REST Access (RLS) | **Passed** | All 5 tables (`licenses`, `license_activations`, `admin_users`, `license_rate_limits`, `license_audit_logs`) returned `HTTP 401` (`42501 permission denied`). |
| Edge Function CORS Preflight (`OPTIONS`) — Trusted Origin | **Passed** | `activate-license`, `verify-license`, `admin-licenses` all returned `HTTP 200`, `Access-Control-Allow-Origin: https://drive-profit-eight.vercel.app`, `Vary: Accept-Encoding, Origin`. |
| Edge Function CORS Preflight (`OPTIONS`) — Untrusted Origin (`https://evil-untrusted.example`) | **Passed** | All 3 Edge Functions omitted `Access-Control-Allow-Origin` (`null`) with `Vary: Accept-Encoding, Origin`, confirming `ALLOWED_ORIGIN` is properly restricted (not wildcard `*`). |
| Unauthenticated `POST /functions/v1/admin-licenses` | **Passed** | No auth header → `HTTP 401 UNAUTHORIZED`; bogus Bearer JWT → `HTTP 401 UNAUTHORIZED`; public anon key as Bearer → `HTTP 401 UNAUTHORIZED`. |
| PWA Manifest (`/manifest.webmanifest`) & Icons | **Passed** | `HTTP 200` (`application/manifest+json`), `lang: "ar"`, `dir: "rtl"`, `display: "standalone"`, 3 icons (`192`, `512`, `maskable`), icon PNGs return `HTTP 200`. |
| Service Worker (`/sw.js`) & Live Registration | **Passed** | `HTTP 200` (`Cache-Control: public, max-age=0, must-revalidate`), includes `NetworkOnly` rule for Supabase APIs; passive Chromium load confirmed `swRegistered: true`. |
| Live Browser Passive Render (Desktop & Mobile `390×844`) | **Passed** | Arabic `lang="ar" dir="rtl"`, activation gate renders cleanly on `/` with `hasUnconfiguredWarning: false`, `/admin` shows owner login without leaking dashboard controls, `0` console/page errors, `0` horizontal overflow on `390×844` (`scrollWidth: 390`). |
| Live Production Guest Mode Presence Check | **Blocked (Not Implemented)** | Confirmed absent from both production JS bundle and live UI (`hasGuestButton: false`). |

---

### C. Failed, Blocked & Not-Executed Summary

- **Failed Tests:** `0`
- **Blocked Tests:**
  - **Guest Mode** (all test cases): Feature is not implemented in the codebase (`main`, `74590c1`) or in the live production deployment.
- **Not Executed (By Explicit Audit Rule — Require Separate Approval):**
  - Live production activation using the dedicated QA license.
  - Live production duplicate-device `409` check using the dedicated QA license.
  - Live production owner sign-in, license generation, edit, device reset, revocation, and restoration at `https://drive-profit-eight.vercel.app/admin`.
  - Live production rate-limit `429` exhaustion test (would temporarily block the tester IP for 30 minutes).

---

## 3. Security Issues & Bug Classification

### Critical
1. **[FIXED LOCALLY] Untracked Private Signing Key File in Repository Root**
   - **Finding:** `Pasted 2026-11-28 at 12.44.23 PM.textClipping` was present in the project root containing `LICENSE_SIGNING_PRIVATE_KEY` and a PEM private key block. It was not committed to Git, but `*.textClipping` was not ignored in `.gitignore`.
   - **Resolution Applied (Phase 4):** Permanently deleted the file and added `*.textClipping` to `.gitignore`.
   - **Remaining Action:** Assess whether the file was synced to iCloud Drive or Time Machine; if exposure is possible, plan zero-downtime key rotation (see Section 4).

### High
2. **[FIXED LOCALLY — PENDING DEPLOY] Frontend PEM Parser Did Not Strip Outer Quotes / Escaped CRLF**
   - **Finding:** `src/license/receiptCrypto.ts` lacked quote stripping (`^["']|["']$`) and `\\r\\n` normalization, unlike the backend `crypto.ts`. Quoted `VITE_LICENSE_PUBLIC_KEY` env values could break offline signature verification.
   - **Resolution Applied (Phase 4):** Hardened `src/license/receiptCrypto.ts` and verified via both Vitest unit tests and Playwright E2E (passing a quoted+escaped public key to Vite). Needs deployment to Vercel.
3. **[BLOCKED / FEATURE GAP] Guest Mode Missing**
   - **Finding:** Listed in QA requirements, but not implemented in source or live production.
   - **Recommendation:** Decide whether Guest Mode is required for v1 launch; if so, design its isolation boundary so Guest Mode cannot bypass license enforcement for full features.

### Medium
4. **[FIXED LOCALLY — PENDING DEPLOY] Diagnostic Logging & Error Code Drift in Edge Functions**
   - **Finding:** Uncommitted local changes in `supabase/functions/_shared/crypto.ts` logged `PEM diagnostic` via `console.error` on every sign/verify call, and `admin-licenses/index.ts` logged `user.id` / raw DB errors and returned internal codes (`AUTH_QUERY_FAILED`, `OWNER_NOT_FOUND`).
   - **Resolution Applied (Phase 4):** Removed diagnostic `console.error` calls and restored standard `SERVER_ERROR` (`500`) and `FORBIDDEN` (`403`) codes. Needs Edge Function re-deployment if those uncommitted changes were previously deployed.
5. **[OPEN] Missing `Content-Security-Policy` (CSP) Header in `vercel.json`**
   - **Finding:** Live deployment sets `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy`, but has no `Content-Security-Policy` header to mitigate XSS risks against `localStorage` receipts.
   - **Recommendation:** Add a strict CSP header in `vercel.json` restricting `default-src 'self'`, `connect-src 'self' https://<project-ref>.supabase.co`, `font-src 'self' https://fonts.gstatic.com`, `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`.
6. **[OPEN — INHERENT TO OFFLINE-FIRST DESIGN] Offline Revocation Propagation Window**
   - **Finding:** An activated device kept permanently offline continues passing local ECDSA verification until it reconnects online (checked on `online` event, every 24h, or manually in Settings).
   - **Recommendation:** Document clearly in customer terms; optionally add a configurable max-offline grace window (e.g., 30 days) only if business requirements outweigh indefinite offline usability.
7. **[OPEN] Single Public Key Coupling (No Key Rotation Mechanism Yet)**
   - **Finding:** Receipts carry no `kid` field and both frontend and `verify-license` verify against a single public key. Rotating keys directly would invalidate existing customer receipts offline. See Section 4 for the safe migration proposal.

### Low
8. **[FIXED LOCALLY] `.env.example` & `supabase/.temp/` Hygiene**
   - **Resolution Applied (Phase 4):** Restored `.env.example` to placeholders only and added `supabase/.temp/` to `.gitignore`.
9. **[OPEN] Main JS Bundle Size (~927 KB minified / 257 KB gzipped)**
   - **Recommendation:** Route-level `React.lazy()` code splitting (especially for Recharts charts and `/admin`) will improve first-load performance on mobile cellular networks.

---

## 4. Technical Proposal: Safe Zero-Downtime Signing Key Rotation (Not Implemented Yet)

### Why Naive Key Rotation Is Dangerous
Currently, offline activation receipts have format:
```json
{ "v": 1, "licenseId": "...", "keyPrefix": "DP-XXXX", "deviceId": "dev_...", "plan": "lifetime", "issuedAt": "..." }
```
- There is **no `kid` (Key ID)** in the payload.
- Both `src/license/receiptCrypto.ts` (`VITE_LICENSE_PUBLIC_KEY`) and `supabase/functions/verify-license/index.ts` (`LICENSE_SIGNING_PUBLIC_KEY`) validate against **only one** public key.
- **Risk:** If `LICENSE_SIGNING_PRIVATE_KEY` and `VITE_LICENSE_PUBLIC_KEY` are replaced directly, every already-activated customer who receives the new PWA bundle will fail `verifyOfflineReceipt()`, have their receipt treated as corrupted and cleared, and be locked out at the Activation Screen until they have internet access and re-enter their key.

### Proposed Zero-Downtime Migration Architecture

1. **Receipt Schema Evolution (Backward Compatible)**:
   - Extend `ActivationReceiptPayload` with an optional `kid?: string` (`'k2'`, `'k3'`, etc.). Existing receipts without `kid` remain valid (`v: 1`) and map to legacy key `'k1'`.
2. **Multi-Key Verification Set (Frontend & Backend)**:
   - Support a JSON map or dual env vars:
     - Frontend: `VITE_LICENSE_PUBLIC_KEY` (active key `k2`) + optional `VITE_LICENSE_LEGACY_PUBLIC_KEY` (retiring key `k1`).
     - Edge Function `verify-license`: `LICENSE_SIGNING_PUBLIC_KEY` (`k2`) + optional `LICENSE_SIGNING_LEGACY_PUBLIC_KEY` (`k1`) + `LICENSE_SIGNING_PRIVATE_KEY` (`k2`).
   - Verification tries the primary key first; if verification fails (or `kid` indicates legacy), falls back to the legacy public key.
3. **Silent Background Receipt Upgrade (Auto-Migration)**:
   - When `verify-license` validates an active, non-revoked device whose receipt was signed by `k1` (`!payload.kid || payload.kid !== activeKid`), `verify-license` signs a fresh receipt with `k2` and returns `{ valid: true, status: 'active', refreshedReceipt: '...' }`.
   - `LicenseService.verifyOnlineBackground()` verifies `refreshedReceipt` against the primary public key and transparently replaces `localStorage['drive-profit-license-receipt-v1']` — **zero user interaction required**.
4. **Phased Rollout & Rollback Plan**:
   - **Step 1 (Code Deploy — No Rotation Yet):** Deploy multi-key verification + silent re-issuance code to Supabase Edge Functions and Vercel while still signing with `k1`.
   - **Step 2 (Generate `k2` & Switch Signer):** Generate `k2` locally via `generate-signing-keys.mjs`. Set `LICENSE_SIGNING_LEGACY_PUBLIC_KEY` & `VITE_LICENSE_LEGACY_PUBLIC_KEY` to `k1` public key; set `LICENSE_SIGNING_PRIVATE_KEY`, `LICENSE_SIGNING_PUBLIC_KEY`, and `VITE_LICENSE_PUBLIC_KEY` to `k2`. Redeploy Vercel so PWA clients get both public keys.
   - **Step 3 (Observe Adoption):** Track `license_activations.last_verified_at` (and optionally add a `receipt_kid` column to `license_activations`) to verify active customers have silently upgraded to `k2`.
   - **Step 4 (Retire `k1`):** Remove `*_LEGACY_PUBLIC_KEY` once all active devices have migrated (or immediately if `k1` is confirmed compromised — accepting that legacy offline devices must re-activate once online).
   - **Rollback:** During Steps 2–3, rolling back requires only restoring `k1` as the active signer while keeping `k2` in the legacy slot; no database migration rollback is needed.

### Risks & Trade-Offs of Key Rotation
- **Compromise vs. Continuity Trade-Off:** While `k1` remains in `VITE_LICENSE_LEGACY_PUBLIC_KEY`, an attacker who actually obtained the `k1` private key could still forge offline-only receipts (though they would still fail online `verify-license` if not backed by a real DB row). If confirmed compromise occurs, skip the long grace window and retire `k1` immediately (existing users can re-activate idempotently on their same `deviceId` without losing Dexie data).
- **PWA Update Lag:** Devices running an older cached Service Worker won't recognize `k2` until the PWA updates; therefore, **Step 1 (deploying multi-key frontend) should precede Step 2 (switching active signer)** if existing devices are already in the field.

---

## 5. Recommended Next Steps (Awaiting Your Approval)

1. Review `git diff` for all Phase 4 changes (`receiptCrypto.ts`, `crypto.ts`, `admin-licenses/index.ts`, `.gitignore`, `.env.example`, `vite.config.ts`, `e2e/*`).
2. Decide whether to:
   - Add CSP headers to `vercel.json`.
   - Implement Stage 1 of the zero-downtime key-rotation proposal (and decide whether `k1` needs rotation).
   - Implement Guest Mode or explicitly defer it from v1.
3. Commit and deploy updated frontend & Edge Functions once approved.
4. Run a controlled live smoke test with the dedicated QA license (and confirm when/whether to reset it afterward via `/admin`).

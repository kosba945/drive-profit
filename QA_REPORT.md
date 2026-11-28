# Drive Profit — Comprehensive QA & Security Audit Report

**Audit Date:** 2026-11-28  
**Production URL Audited:** `https://drive-profit-eight.vercel.app`  
**Deployed Commit:** `d3f9568` (`main`) — live bundle `/assets/index-hil9nUL5.js`  
**Active Signing Keypair:** `k2` (ECDSA P-256; decoded PEM SHA-256 prefix `b8f2ef3ac474`, SPKI SHA-256 prefix `17118323514a`)  
**Scope:** Full codebase security audit, isolated automated testing (Vitest + Playwright Chromium), pre-launch `k1 → k2` signing key rotation verification, read-only live production checks, and controlled live `k2` production smoke testing.

---

## 1. Executive Summary & Readiness Score

### Readiness Score: **9.2 / 10** *(Upgraded from 8.0 / 10 following Phase 4/B deployment, `k2` rotation, and live production smoke test verification)*

| Dimension | Score | Evidence |
| --- | :---: | --- |
| **Security Posture (RLS, CORS, Auth, Secrets, Key Rotation)** | 9.5 / 10 | Live RLS `401` on all 5 tables; live CORS allows production origin and omits `ACAO` on untrusted origins; live `/admin` API rejects unauthenticated/bogus/anon tokens (`401`); signing key rotated cleanly to `k2` with 64-char SHA-256 parity between Supabase and Vercel; zero secrets in code, live bundle, or Git history; untracked `.textClipping` deleted and `.gitignore` hardened. |
| **Isolated Automated Coverage (Vitest + Playwright)** | 9.5 / 10 | **28 / 28** isolated automated tests passed (**18/18** Vitest + **10/10** Playwright Chromium E2E, including CSP-Report-Only compatibility tests across `dist/`, Recharts, CSV/JSON exports, and `/admin`). |
| **Live Production Verification (`k2` End-to-End & PWA)** | 9.5 / 10 | Live `k2` activation (`HTTP 200`), cryptographic confirmation receipt signed by `k2` and rejected by old `k1`, true offline reload via live Workbox Service Worker + Web Crypto verification, second-browser duplicate rejection (`HTTP 409`), live online re-verification (`HTTP 200 valid: true`), `0` CSP violations, `0` console/page errors, `0` mobile `390×844` overflow. |
| **Remaining Pre-Launch / V1 Items** | 8.3 / 10 | CSP is currently `Report-Only` (ready to evaluate for enforcement); live authenticated `/admin` UI mutations remain verified via isolated E2E + manual owner reset (not automated against production); **Guest Mode** is not implemented (deferred/blocked); multi-key zero-downtime rotation support is proposed for future rotations once customers onboard. |

---

## 2. Clear Separation of Results: Isolated / Mocked vs. Real Live Production

### A. Isolated Local / Mocked Automated Tests (Zero Production Requests)

All destructive, rate-limit, and admin-mutation tests ran exclusively against an isolated local environment (`https://qa-isolated.supabase.test` with ephemeral per-run ECDSA P-256 keys).

| Suite | Runner | Passed | Failed | Skipped | Duration |
| --- | --- | :---: | :---: | :---: | :---: |
| `src/__tests__/calculations.test.ts` | Vitest | 6 | 0 | 0 | 4ms |
| `src/__tests__/persistence.test.ts` | Vitest | 3 | 0 | 0 | 27ms |
| `src/__tests__/license.test.ts` | Vitest | 7 | 0 | 0 | 24ms |
| `src/__tests__/admin.test.ts` | Vitest | 2 | 0 | 0 | 19ms |
| `e2e/admin-flow.spec.ts` | Playwright (Chromium) | 2 | 0 | 0 | 18.2s |
| `e2e/core-pwa.spec.ts` | Playwright (Chromium) | 2 | 0 | 0 | 5.1s |
| `e2e/csp-compat.spec.ts` | Playwright (Chromium) | 2 | 0 | 0 | 2.4s |
| `e2e/license-flow.spec.ts` | Playwright (Chromium) | 4 | 0 | 0 | 5.9s |
| **Total Automated (Isolated)** | **Vitest + Playwright** | **28** | **0** | **0** | — |

- **TypeScript + Vite Production Build (`npm run build`)**: **Passed** (`0` TS errors; generated `dist/sw.js` and `dist/manifest.webmanifest`; 15 precached entries, 973.35 KiB).
- **Full Secret Scan (Workspace, `dist/`, Git History)**: **Passed** (`WORKSPACE_AND_DIST_SECRET_HITS: NONE`, `GIT_HISTORY_SECRET_HITS: NONE`).

---

### B. Real Live Production Read-Only Security & Infrastructure Checks (`https://drive-profit-eight.vercel.app`)

Executed directly against the deployed Vercel frontend (`d3f9568`) and live Supabase production project after `k2` cutover:

| Live Production Read-Only Check | Status | Actual Live Evidence |
| --- | :---: | --- |
| Vercel SPA Routes (`/`, `/admin`, `/manifest.webmanifest`, `/sw.js`) | **Passed** | All returned `HTTP 200`. |
| HTTP Security Headers | **Passed** | `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Content-Security-Policy-Report-Only` present on all routes. |
| Production JS Bundle Secret Scan (`/assets/index-hil9nUL5.js`) | **Passed** | `sb_secret_`: `false`; `PRIVATE KEY`: `false`; `service_role`: `false`; source map `.map`: `HTTP 403`. |
| `k2` Public-Key Parity (Vercel Bundle ↔ `k2` Metadata ↔ Supabase Secret) | **Passed** | Exact 64-char SHA-256 match across decoded PEM (`b8f2ef3ac474...` — matches Supabase `LICENSE_SIGNING_PUBLIC_KEY`), escaped single-line PEM (`6699329d0022...`), and SPKI base64 body (`17118323514a...`). |
| Supabase Edge Functions Active Status | **Passed** | `activate-license` (v20), `verify-license` (v15), `admin-licenses` (v16) all `ACTIVE` with `verify_jwt: false`. `ALLOWED_ORIGIN` and `RATE_LIMIT_SALT` digests verified unchanged. |
| Direct Unauthenticated Supabase REST Access (RLS) | **Passed** | All 5 tables (`licenses`, `license_activations`, `admin_users`, `license_rate_limits`, `license_audit_logs`) returned **`HTTP 401`** (`42501 permission denied`). |
| Edge Function CORS Preflight (`OPTIONS`) | **Passed** | All 3 Edge Functions returned `Access-Control-Allow-Origin: https://drive-profit-eight.vercel.app` for the trusted origin and omitted `ACAO` (`null`) for an untrusted origin. |
| Unauthenticated `POST /functions/v1/admin-licenses` | **Passed** | Missing auth header, bogus Bearer JWT, and public anon key as Bearer all returned **`HTTP 401 {"ok":false,"code":"UNAUTHORIZED"}`**. |
| PWA Manifest, Service Worker & Mobile RTL (`390×844`) | **Passed** | Manifest valid (`ar`, `rtl`, `standalone`, 3 icons); `/sw.js` enforces `NetworkOnly` for Supabase and `max-age=0, must-revalidate`; live SW registers (`swRegistered: true`); `0` horizontal overflow on `390×844`; `0` console/page/CSP errors. |

---

### C. Real Live Production Controlled `k2` Smoke Test (Dedicated QA License Only)

Executed in real Chromium browsers against `https://drive-profit-eight.vercel.app` using **only** the dedicated QA license (after owner manual reset via `/admin`):

| Step | Live Production Test | Status | Verified Production Evidence |
| :---: | --- | :---: | --- |
| **1–2** | Browser 1 Activation & `k2` Receipt Issuance | **Passed (Production)** | `POST /functions/v1/activate-license` → **`HTTP 200`** (`ok: true`, `plan: "lifetime"`). Dashboard unlocked (`لوحة التحكم المالية`), Service Worker controlling (`swControlled: true`), receipt persisted locally, **cryptographically verified against `k2` public key (`true`) and rejected by old `k1` public key (`true`)**. |
| **3–4** | True Offline Disconnect & Reload (Browser 1) | **Passed (Production)** | With network completely offline (`setOffline(true)`), full reload succeeded from live Workbox Service Worker + local Web Crypto `k2` verification (`dashboardVisibleOffline: true`, `offlineBannerVisible: true`, Activation Screen absent). |
| **5** | Duplicate Activation Rejection (Isolated Browser 2) | **Passed (Production)** | Fresh isolated Browser 2 received **`HTTP 409`** (`code: "ALREADY_USED_ON_OTHER_DEVICE"`), displayed the Arabic conflict alert, and stored no receipt. |
| **6** | Online Re-Verification (Browser 1 Reconnected) | **Passed (Production)** | Clicking **تحقق من الترخيص الآن** in Settings hit `POST /functions/v1/verify-license` → **`HTTP 200`** (`valid: true`, `status: "active"`, `plan: "lifetime"`) with Arabic success toast visible. |
| **—** | Live Runtime & CSP-Report-Only Telemetry | **Passed (Production)** | **`CSP_VIOLATIONS: NONE`**, **`CONSOLE_ERRORS: NONE`**, **`PAGE_ERRORS: NONE`** across Activation, Dashboard (with live Recharts), Offline Reload, and Settings. |

---

### D. Failed, Blocked & Not-Executed Summary

- **Failed Tests:** `0`
- **Blocked Tests:**
  - **Guest Mode** (`TC-036`): Not implemented in the codebase (`d3f9568`) or live production (`hasGuestButton: false`).
- **Intentionally Not Executed Against Production (Covered in Isolated E2E Instead):**
  - Automated live admin sign-in, license generation, revocation, and restoration on production (owner manually verified `/admin` device reset; full admin lifecycle is covered by `e2e/admin-flow.spec.ts` and `src/__tests__/admin.test.ts`).
  - Live production rate-limit `429` exhaustion (would temporarily block the tester IP for 30 minutes; covered in `e2e/license-flow.spec.ts` and `src/__tests__/license.test.ts`).

---

## 3. Security Findings & Resolution Status

### Critical
1. **[RESOLVED]** Untracked local macOS `.textClipping` file containing `k1` private key deleted; `*.textClipping` added to `.gitignore`; active signing key cleanly rotated from `k1` to `k2` across Supabase Secrets and Vercel with full 64-char SHA-256 verification and live smoke test proof.

### High
2. **[RESOLVED & DEPLOYED]** Frontend PEM parser ([src/license/receiptCrypto.ts](file:///Users/khaled/RiderProjects/DRIVE_PROFIT/src/license/receiptCrypto.ts)) hardened to strip wrapping quotes and escaped CRLF/newlines; verified in unit tests, Playwright E2E, and live production deployment `d3f9568`.
3. **[BLOCKED / PRODUCT DECISION]** Guest Mode is not implemented. Confirm whether v1 ships without Guest Mode or if it should be designed and scoped for a future release.

### Medium
4. **[RESOLVED & DEPLOYED]** Removed diagnostic `PEM diagnostic` and `user.id` console logs from Edge Functions (`_shared/crypto.ts`, `admin-licenses/index.ts`) and redeployed all 3 functions (`v20`/`v15`/`v16`).
5. **[IN PROGRESS — REPORT-ONLY LIVE]** `Content-Security-Policy-Report-Only` deployed in `vercel.json` and observed with `0` violations in both isolated E2E and live smoke testing. Ready for final pre-enforcement checks (see Section 4).
6. **[BY DESIGN — DOCUMENTED]** Offline revocation propagation window: offline-first receipts continue working offline until the device next connects online (24h background check, reconnect event, or manual Settings check).
7. **[DEFERRED FOR FUTURE ROTATIONS]** Single public-key coupling (`v: 1` payload has no `kid`). Safe because `k2` rotation completed pre-launch with 0 paying customers; implement Stage 1 multi-key support (Section 5) before any future post-launch rotation.

### Low
8. **[RESOLVED]** `.env.example` sanitized to placeholders only; `supabase/.temp/` added to `.gitignore`.
9. **[OPEN — PERFORMANCE]** Main JS bundle is ~914 KB minified (~257 KB gzipped); route-level `React.lazy()` code splitting (Recharts, `/admin`) is recommended as a post-launch optimization.

---

## 4. CSP-Report-Only Review & Enforcement Recommendation

### Observed `Content-Security-Policy-Report-Only` Results
- **Isolated Production-Dist & Full-App E2E (`e2e/csp-compat.spec.ts`)**: **`0` violations** across built `dist/` (`/` & `/admin`), Activation, Dashboard (Recharts), Reports (CSV `blob:` export), Settings (JSON `blob:` backup), Supabase requests, and authenticated `/admin`.
- **Live Production (`https://drive-profit-eight.vercel.app`)**: **`0` violations** across passive `/` & `/admin`, live `k2` Activation, live Dashboard (Recharts), live Offline Reload (Workbox SW), and live Settings (`verify-license`).

### Recommendation Before Switching to Enforcing `Content-Security-Policy`
1. **Manual 2-Minute Live Observation (Before Flipping)**:
   - Open `https://drive-profit-eight.vercel.app/admin` in Chrome DevTools (Console tab), sign in as owner, load the license list, and confirm `0` CSP-Report-Only messages appear.
   - Test a CSV export and JSON backup download in **iPhone Safari** and **Android Chrome** with the live `Report-Only` header to confirm mobile browsers report zero issues with `blob:` downloads or Workbox font caching.
2. **Tighten `connect-src` When Promoting to Enforcing**:
   - Currently `connect-src` uses `https://*.supabase.co`. When promoting to enforcing `Content-Security-Policy`, consider narrowing `https://*.supabase.co` to your exact production Supabase origin (`https://<project-ref>.supabase.co`) so even another Supabase project cannot be used as an exfiltration target.
3. **Promotion Step (Requires Your Approval)**:
   - In `vercel.json`, rename the header key from `Content-Security-Policy-Report-Only` to `Content-Security-Policy` (keep all directives identical, plus optional narrowed Supabase host), re-run `npm run test:e2e`, and deploy.

---

## 5. Technical Proposal: Zero-Downtime Signing Key Rotation (For Future Post-Launch Rotations)

*Not implemented yet — preserved here for any future post-launch rotation (`k2 → k3`) after paying customers are active.*

1. **Backward-Compatible `kid` Field**: Add optional `kid?: string` to `ActivationReceiptPayload`; existing `k2` receipts omit `kid` and map to the legacy key slot.
2. **Multi-Key Verification**: Support `VITE_LICENSE_PUBLIC_KEY` + `VITE_LICENSE_LEGACY_PUBLIC_KEY` (frontend) and `LICENSE_SIGNING_PUBLIC_KEY` + `LICENSE_SIGNING_LEGACY_PUBLIC_KEY` (`verify-license`).
3. **Silent Background Upgrade**: When `verify-license` verifies an active device holding a legacy receipt, it re-signs and returns `refreshedReceipt` with the new active key, which the client stores transparently in `localStorage`.
4. **Sequencing**: Deploy Stage 1 multi-key frontend & Edge Functions *before* switching the active signing private key so cached PWAs never reject newly issued receipts.

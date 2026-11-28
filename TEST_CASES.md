# Drive Profit — QA Test Cases Catalog

**Last Updated:** 2026-11-28 (Post-`k2` Cutover & Controlled Live Production Smoke Test)  
**Status Legend:**
- **Passed (Isolated)** — Executed via Vitest or Playwright Chromium against the isolated local/mock environment (zero production traffic).
- **Passed (Production Read-Only)** — Executed via strictly read-only HTTP or passive browser checks against `https://drive-profit-eight.vercel.app`.
- **Passed (Production Live `k2`)** — Executed via controlled live smoke test against `https://drive-profit-eight.vercel.app` using only the dedicated QA license (no customer records touched).
- **Blocked** — Feature is not implemented.
- **Not Executed** — Intentionally skipped on production to avoid mutating production data or triggering IP rate-limit lockouts.

---

## 1. License Activation & Device Binding

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-001 | Unlicensed user visiting `/` or `/trips` is gated to Arabic RTL Activation Screen | Isolated Playwright & Live Prod | **Passed (Isolated + Production Read-Only)** | `e2e/license-flow.spec.ts` + live passive Chromium check |
| TC-002 | Key normalization & format validation (`DP-XXXX-XXXX-XXXX`, lowercase/no-hyphen cleanup) | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-003 | Wrong license key format rejected with Arabic validation error | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-004 | Valid-format unknown license key (`404 INVALID_KEY`) shows Arabic error and stays locked | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-005 | Offline first-time activation attempt shows offline banner and disables submit button | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-006 | First-time online activation succeeds, stores signed ECDSA receipt, unlocks Dashboard & Settings card | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-007 | Duplicate activation of same license key from a second device is rejected (`409 ALREADY_USED_ON_OTHER_DEVICE`) | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/license-flow.spec.ts` |
| TC-008 | Repeated invalid guesses trigger rate limiting (`429 RATE_LIMITED`) with Arabic wait message | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-009 | Live production activation on Browser 1 with dedicated QA license returns `HTTP 200`, unlocks Dashboard, and issues a receipt verified by `k2` and rejected by `k1` | Live Production Controlled | **Passed (Production Live `k2`)** | Controlled live smoke test (`httpStatus: 200`, `receiptSignedByK2: true`, `receiptRejectedByOldK1: true`) |
| TC-010 | Live production duplicate activation on isolated Browser 2 returns `HTTP 409 ALREADY_USED_ON_OTHER_DEVICE`, shows Arabic conflict alert, and stores no receipt | Live Production Controlled | **Passed (Production Live `k2`)** | Controlled live smoke test (`httpStatus: 409`, `arabicConflictErrorVisible: true`, `receiptStoredOnBrowser2: false`) |

---

## 2. Offline Verification, Crypto Integrity & Storage Safety

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-011 | Valid ECDSA P-256 receipt passes Web Crypto offline verification on matching device | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-012 | Quoted & escaped-newline PEM public key (`"-----BEGIN...\\n..."` and `'...\\r\\n...'`) verifies cleanly | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `playwright.config.ts` |
| TC-013 | Tampered receipt payload or signature is rejected offline | Isolated Vitest & `k2` Self-Test | **Passed (Isolated)** | `src/__tests__/license.test.ts`, Checkpoint 3 `k2` crypto self-tests |
| TC-014 | Receipt signed by a different ECDSA keypair (`k1` vs `k2`) is rejected offline | Isolated Vitest & Live Prod | **Passed (Isolated + Production Live `k2`)** | `src/__tests__/license.test.ts`, live smoke test (`receiptRejectedByOldK1: true`) |
| TC-015 | Corrupted stored receipt is safely cleared on startup and returns user to Activation Screen | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-016 | Wrong device identifier (copied receipt from another device) fails verification and locks app | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-017 | Live production true offline reload (`setOffline(true)`) after `k2` activation opens Dashboard via Workbox SW + Web Crypto with offline banner visible | Live Production Controlled | **Passed (Production Live `k2`)** | Controlled live smoke test (`offlineReloadSucceeded: true`, `dashboardVisibleOffline: true`, `offlineBannerVisible: true`) |
| TC-018 | Transient server/network error (`503`) during background online verification does NOT lock out user | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-019 | Online re-verification revokes local receipt immediately when server reports `revoked` | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-020 | Online re-verification clears local receipt when server reports `device_reset` | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-021 | Browser `localStorage` cleared locks app cleanly, regenerates device identifier, and preserves Dexie trip data | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/core-pwa.spec.ts` |
| TC-022 | Live production online re-verification (`POST /functions/v1/verify-license`) after reconnecting Browser 1 returns `HTTP 200` (`valid: true`, `status: "active"`) and displays Arabic success toast | Live Production Controlled | **Passed (Production Live `k2`)** | Controlled live smoke test (`httpStatus: 200`, `valid: true`, `successToastVisible: true`) |

---

## 3. Admin Authentication, Authorization & License Lifecycle

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-023 | Admin API call without Bearer JWT rejected with `401 UNAUTHORIZED` | Isolated Vitest & Live Prod | **Passed (Isolated + Production Read-Only)** | `src/__tests__/admin.test.ts`, live `POST /functions/v1/admin-licenses` probe |
| TC-024 | Invalid owner credentials rejected with Arabic error on `/admin` | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-025 | Regular authenticated customer (non-owner) rejected with `403 FORBIDDEN` and dashboard never renders | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-026 | Owner signs in, generates lifetime key (SHA-256 stored, plaintext shown once and removed on modal close) | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-027 | Owner edits customer name, contact (phone/email), and notes; updated values appear in list | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-028 | Owner resets device activation via confirmation dialog; Device 2 can then activate successfully | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` *(also manually verified by owner on production for QA license)* |
| TC-029 | Owner revokes and restores license via confirmation dialogs; activation blocked while revoked and allowed after restore | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-030 | Owner signs out; session cleared and login form shown | Isolated Playwright | **Passed (Isolated)** | `e2e/admin-flow.spec.ts` |
| TC-031 | Automated live production `/admin` sign-in & destructive lifecycle suite | Live Production Controlled | **Not Executed** | Intentionally omitted to avoid automated admin auth/mutations in production |

---

## 4. Core Drive Profit Financial Engine, Data Safety & CSP Compatibility

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-032 | Financial Test Cases 1–4 (350/35→+105, +35 empty→-105, 500/40+20→+90, cost 6→7 snapshot preservation) | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/calculations.test.ts`, `e2e/core-pwa.spec.ts` |
| TC-033 | Full-to-full fuel consumption ignores standalone partial fills and accumulates mid-interval partials | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/calculations.test.ts` |
| TC-034 | Mode A vs. Mode B accounting prevents double deduction of fuel or maintenance logs | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/calculations.test.ts` |
| TC-035 | Paid trip CRUD + linked empty movements cascade cleanly without duplicate expenses | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/persistence.test.ts`, `e2e/core-pwa.spec.ts` |
| TC-036 | JSON backup export/restore validates schema, rejects corrupted files, and excludes license receipt & device identifier | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/persistence.test.ts`, `src/__tests__/license.test.ts`, `e2e/core-pwa.spec.ts` |
| TC-037 | `Content-Security-Policy-Report-Only` from `vercel.json` produces 0 violations on built `dist/` and across Recharts, CSV/JSON `blob:` downloads, Supabase APIs, and `/admin` | Isolated Playwright | **Passed (Isolated)** | `e2e/csp-compat.spec.ts` |

---

## 5. Guest Mode

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-038 | Guest Mode entry, usage boundaries, and license upgrade flow | Isolated & Production | **Blocked** | Guest Mode is not implemented in codebase (`d3f9568`) or live production. |

---

## 6. Live Production Read-Only Security, `k2` Parity, CORS, RLS & PWA Checks

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-039 | Live Vercel routes (`/`, `/admin`, `/manifest.webmanifest`, `/sw.js`) return `HTTP 200` | Live Production Read-Only | **Passed (Production Read-Only)** | Post-`k2` Node probe (2026-11-28) |
| TC-040 | Live Vercel security headers (`HSTS`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Content-Security-Policy-Report-Only`) present on all routes | Live Production Read-Only | **Passed (Production Read-Only)** | Post-`k2` Node probe (2026-11-28) |
| TC-041 | Live production JS bundle (`/assets/index-hil9nUL5.js`) contains zero private/secret keys and `.map` returns `403` | Live Production Read-Only | **Passed (Production Read-Only)** | Post-`k2` bundle scanner |
| TC-042 | Live embedded `VITE_LICENSE_PUBLIC_KEY` matches `k2` across all 3 SHA-256 fingerprints (Decoded PEM `b8f2ef3ac474`, Escaped PEM `6699329d0022`, SPKI `17118323514a`) and matches Supabase `LICENSE_SIGNING_PUBLIC_KEY` digest byte-for-byte | Live Production Read-Only | **Passed (Production Read-Only)** | Post-`k2` fingerprint verifier + `supabase secrets list` |
| TC-043 | Live Supabase direct REST `GET` on all 5 protected tables denied with `HTTP 401` (`42501`) | Live Production Read-Only | **Passed (Production Read-Only)** | Post-`k2` REST probe |
| TC-044 | Live Edge Function CORS `OPTIONS` allows `https://drive-profit-eight.vercel.app` and omits `ACAO` (`null`) for untrusted origins across all 3 active Edge Functions (`v20`/`v15`/`v16`) | Live Production Read-Only | **Passed (Production Read-Only)** | Post-`k2` `OPTIONS` probe + `supabase functions list` |
| TC-045 | Live PWA manifest (`ar`, `rtl`, `standalone`, 3 icons), `/sw.js` (`NetworkOnly` Supabase rule), live SW registration, mobile `390×844` zero overflow, and 0 console/page/CSP errors | Live Production Read-Only & Live `k2` | **Passed (Production Read-Only + Live `k2`)** | Passive + controlled Chromium checks (`CSP_VIOLATIONS: NONE`, `CONSOLE_ERRORS: NONE`, `PAGE_ERRORS: NONE`) |

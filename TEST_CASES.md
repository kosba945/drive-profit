# Drive Profit — QA Test Cases Catalog

**Last Updated:** 2026-11-28  
**Status Legend:**
- **Passed (Isolated)** — Executed and verified via Vitest or Playwright Chromium against the isolated local/mock environment.
- **Passed (Production Read-Only)** — Executed and verified via strictly read-only HTTP or passive browser checks against `https://drive-profit-eight.vercel.app`.
- **Blocked** — Cannot execute because the feature is not implemented.
- **Not Executed** — Intentionally skipped to avoid mutating production data or binding/modifying the dedicated QA license without explicit approval.

---

## 1. License Activation & Device Binding

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-001 | Unlicensed user visiting `/` or `/trips` is redirected/gated to Arabic RTL Activation Screen | Isolated Playwright | **Passed (Isolated)** | `e2e/license-flow.spec.ts` |
| TC-002 | Key normalization & format validation (`DP-XXXX-XXXX-XXXX`, lowercase/no-hyphen cleanup) | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-003 | Wrong license key format rejected with Arabic validation error | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-004 | Valid-format unknown license key (`404 INVALID_KEY`) shows Arabic error and stays locked | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-005 | Offline first-time activation attempt shows offline banner and disables submit button | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-006 | First-time online activation succeeds, stores signed ECDSA receipt, unlocks Dashboard & Settings card | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-007 | Duplicate activation of same license key from a second device is rejected (`409 ALREADY_USED_ON_OTHER_DEVICE`) | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/license-flow.spec.ts` |
| TC-008 | Repeated invalid guesses trigger rate limiting (`429 RATE_LIMITED`) with Arabic wait message | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-009 | Live production first-time activation using dedicated QA license | Live Production Controlled | **Not Executed** | Held per Phase 4/5 rules (no live QA license activation without approval) |
| TC-010 | Live production duplicate-device `409` check using dedicated QA license | Live Production Controlled | **Not Executed** | Held per Phase 4/5 rules |

---

## 2. Offline Verification, Crypto Integrity & Storage Safety

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-011 | Valid ECDSA P-256 receipt passes Web Crypto offline verification on matching `deviceId` | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-012 | Quoted & escaped-newline PEM public key (`"-----BEGIN...\\n..."` and `'...\\r\\n...'`) verifies cleanly | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `playwright.config.ts` |
| TC-013 | Tampered receipt payload or signature is rejected offline | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-014 | Receipt signed by a different ECDSA keypair is rejected offline | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-015 | Corrupted stored receipt is safely cleared on startup and returns user to Activation Screen | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-016 | Wrong `deviceId` (copied receipt from another device) fails verification and locks app | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-017 | Startup while Supabase API is unreachable/offline succeeds using cached signed receipt | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-018 | Transient server/network error (`503`) during background online verification does NOT lock out user | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-019 | Online re-verification revokes local receipt immediately when server reports `revoked` | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/license-flow.spec.ts` |
| TC-020 | Online re-verification clears local receipt when server reports `device_reset` | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/license.test.ts` |
| TC-021 | Browser `localStorage` cleared locks app cleanly, regenerates `deviceId`, and preserves Dexie trip data | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/license.test.ts`, `e2e/core-pwa.spec.ts` |

---

## 3. Admin Authentication, Authorization & License Lifecycle

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-022 | Admin API call without Bearer JWT rejected with `401 UNAUTHORIZED` | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/admin.test.ts` |
| TC-023 | Invalid owner credentials rejected with Arabic error on `/admin` | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-024 | Regular authenticated customer (non-owner) rejected with `403 FORBIDDEN` and dashboard never renders | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-025 | Owner signs in, generates lifetime key (SHA-256 stored, plaintext shown once and removed on modal close) | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-026 | Owner edits customer name, contact (phone/email), and notes; updated values appear in list | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-027 | Owner resets device activation via confirmation dialog; Device 2 can then activate successfully | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-028 | Owner revokes and restores license via confirmation dialogs; activation blocked while revoked and allowed after restore | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/admin.test.ts`, `e2e/admin-flow.spec.ts` |
| TC-029 | Owner signs out; session cleared and login form shown | Isolated Playwright | **Passed (Isolated)** | `e2e/admin-flow.spec.ts` |
| TC-030 | Live production `/admin` owner login & license management lifecycle | Live Production Controlled | **Not Executed** | Held per Phase 4/5 rules (no admin sign-in or mutations in production) |

---

## 4. Core Drive Profit Financial Engine & Data Safety

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-031 | Financial Test Cases 1–4 (350/35→+105, +35 empty→-105, 500/40+20→+90, cost 6→7 snapshot preservation) | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/calculations.test.ts`, `e2e/core-pwa.spec.ts` |
| TC-032 | Full-to-full fuel consumption ignores standalone partial fills and accumulates mid-interval partials | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/calculations.test.ts` |
| TC-033 | Mode A vs. Mode B accounting prevents double deduction of fuel or maintenance logs | Isolated Vitest | **Passed (Isolated)** | `src/__tests__/calculations.test.ts` |
| TC-034 | Paid trip CRUD + linked empty movements cascade cleanly without duplicate expenses | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/persistence.test.ts`, `e2e/core-pwa.spec.ts` |
| TC-035 | JSON backup export/restore validates schema, rejects corrupted files, and excludes license receipt & `deviceId` | Isolated Vitest & Playwright | **Passed (Isolated)** | `src/__tests__/persistence.test.ts`, `src/__tests__/license.test.ts`, `e2e/core-pwa.spec.ts` |

---

## 5. Guest Mode

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-036 | Guest Mode entry, usage boundaries, and license upgrade flow | Isolated & Production | **Blocked** | Guest Mode is not implemented in codebase (`74590c1`) or live production (`hasGuestButton: false`). |

---

## 6. Live Production Read-Only Security, CORS, RLS & PWA Checks

| ID | Test Case | Environment | Status | Evidence / Reference |
| --- | --- | --- | :---: | --- |
| TC-037 | Live Vercel routes (`/`, `/admin`, `/manifest.webmanifest`, `/sw.js`, icons) return `HTTP 200` | Live Production Read-Only | **Passed (Production Read-Only)** | Node `fetch` probe (2026-11-28) |
| TC-038 | Live Vercel security headers (`HSTS`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`) present | Live Production Read-Only | **Passed (Production Read-Only)** | Node `fetch` probe (CSP recommended as follow-up) |
| TC-039 | Live production JS bundle (`/assets/index-CJC4B8rB.js`) contains zero private/secret keys and `.map` returns `403` | Live Production Read-Only | **Passed (Production Read-Only)** | Node bundle scanner (2026-11-28) |
| TC-040 | Live Supabase direct REST `GET` on all 5 license/admin tables denied with `HTTP 401` (`42501`) | Live Production Read-Only | **Passed (Production Read-Only)** | Node REST probe (2026-11-28) |
| TC-041 | Live Edge Function CORS `OPTIONS` allows `https://drive-profit-eight.vercel.app` and blocks untrusted origins (`ACAO: null`) | Live Production Read-Only | **Passed (Production Read-Only)** | Node `OPTIONS` probe across all 3 Edge Functions |
| TC-042 | Live `POST /functions/v1/admin-licenses` rejects missing auth, bogus Bearer JWT, and anon-key Bearer with `HTTP 401 UNAUTHORIZED` | Live Production Read-Only | **Passed (Production Read-Only)** | Node `POST` probe (2026-11-28) |
| TC-043 | Live PWA manifest (`ar`, `rtl`, `standalone`, 3 icons) & `/sw.js` (`NetworkOnly` Supabase rule) valid; SW registers in Chromium | Live Production Read-Only | **Passed (Production Read-Only)** | Node probe + passive Playwright Chromium load (`swRegistered: true`) |
| TC-044 | Live passive browser load of `/` and `/admin` on desktop (`1280×800`) and mobile (`390×844`) renders Arabic RTL with 0 errors and 0 horizontal overflow | Live Production Read-Only | **Passed (Production Read-Only)** | Passive Playwright Chromium check (`PROD_BROWSER_ERRORS: NONE`) |

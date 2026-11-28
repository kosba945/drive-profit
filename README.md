# Drive Profit

[![React](https://img.shields.io/badge/React-18.3-61dafb?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9_Strict-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6.4-646cff?logo=vite&logoColor=white)](https://vite.dev/)
[![PWA](https://img.shields.io/badge/PWA-Offline--First-10b981)](https://web.dev/progressive-web-apps/)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres_%2B_Edge_Functions-3ecf8e?logo=supabase&logoColor=white)](https://supabase.com/)
[![Tests](https://img.shields.io/badge/Tests-18_Vitest_%2B_10_Playwright-10b981)](#testing)

**Drive Profit** is a production Arabic RTL Progressive Web Application (PWA) built for ride-hailing drivers (such as inDrive drivers in Egypt) to calculate real trip profitability before accepting offers, track deadhead (empty return) movements, measure full-to-full fuel consumption, manage maintenance schedules, and generate weekly/monthly financial reports.

- **Live Demo:** [https://drive-profit-eight.vercel.app](https://drive-profit-eight.vercel.app) *(protected by single-device lifetime license activation; see the isolated QA screenshots below for a full visual walkthrough)*
- **Primary UI Language & Locale:** Arabic (`dir="rtl"`), Egyptian Pound (`EGP`), Kilometers (`KM`), Egypt date formatting
- **Explore:** [Features](#implemented-features) · [Screenshots](#screenshots) · [Architecture](#architecture-overview) · [Tech Stack](#tech-stack) · [Security](#security-architecture) · [Installation](#local-installation--environment-setup) · [Testing](#testing) · [Limitations](#known-limitations--roadmap)
- **Deep-Dive Docs:** [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) · [Supabase Setup](supabase/README.md) · [QA Report](QA_REPORT.md) · [Test Cases](TEST_CASES.md)

---

### نظرة عامة بالعربية (Arabic Overview)

**Drive Profit** هو تطبيق ويب تقدمي (PWA) باللغة العربية وباتجاه RTL صُمّم خصيصاً لسائقي تطبيقات النقل الذكي (مثل inDrive) لحساب الربح الحقيقي للمشوار قبل القبول، وتتبع الحركات الفاضية (العودة بدون راكب)، وحساب استهلاك البنزين بدقة بطريقة التفويل الكامل (Full-to-Full)، وإدارة الصيانة والتقارير الأسبوعية والشهرية. يتم حفظ بيانات الرحلات محلياً على جهاز السائق (IndexedDB) لتعمل جميع الميزات المالية بدون إنترنت بعد التفعيل الأول لترخيص مدى الحياة.

---

## Problem Statement

Ride-hailing drivers frequently accept high-fare trips that quietly lose money once three hidden factors are included:
1. **Unpaid deadhead (empty return) distance** after dropping off a passenger in low-demand areas.
2. **Double-counted operating expenses** when mixing per-kilometer cost estimates with fuel and maintenance receipts.
3. **Corrupted historical reports** when changing fuel prices, commission rates, or operating cost assumptions retroactively alters past trips.

Drive Profit solves this with an **offline-first financial core** backed by immutable per-trip calculation snapshots in IndexedDB, paired with a **cryptographically signed lifetime licensing backend** on Supabase that requires connectivity only for initial activation, online verification, and owner administration.

---

## Implemented Features

### Offline-Capable Financial & Vehicle Modules *(7 Navigation Sections / 8 Page Components — Work Offline After First Load & Activation)*
- **Financial Dashboard (`/`):** Today, weekly, and monthly net profit; gross revenue, platform commission, and operating expenses; paid vs. empty vs. total kilometers; configurable weekly profit target progress bar; best/worst day performance; interactive daily/weekly/monthly profit charts, distance split chart, and fuel consumption trend chart; recent trips and upcoming maintenance alerts.
- **Trip Profitability Calculator (`/calculator`):** Instant profitability preview while typing (fare, paid distance, expected empty return distance, optional extra empty distance, commission %, operating cost/KM); configurable recommendation badges (`Profitable`, `Low profit`, `Break-even`, `Loss-making`); temporary side-by-side offer comparison; explicit "Save as Paid Trip" button (never auto-saves).
- **Paid Trips & Linked Empty Movements (`/trips`, `/trips/:id`):** Fast trip entry with live preview, search by location/notes, date & profitability filters, editing, cascading delete with confirmation, and one-to-many linked empty movements (`إضافة حركة فاضية`) that deduct operating cost from the parent trip without duplicating revenue, trip count, or commission.
- **Dual Accounting Engine with Immutable Snapshots:**
  - **Mode A — Per-Kilometer Cost (Default):** All-inclusive rate (e.g., `6 EGP/KM`); fuel and maintenance records are tracked for visibility without double deduction.
  - **Mode B — Detailed Actual Cost:** Allocates fuel cost from actual full-to-full consumption (or configured baseline) × fuel price per KM plus separately recorded maintenance expenses, without deducting refueling invoices twice.
  - Every saved trip stores immutable snapshots (`commissionRateSnapshot`, `operatingCostSnapshot`, `accountingModeSnapshot`, `fuelPriceSnapshot`, `fuelConsumptionSnapshot`).
- **Fuel Tracking (`/fuel`):** Full-tank vs. partial fills, auto-calculated totals, strict **full-to-full** consumption engine (accumulates intermediate partial refills between consecutive full tanks and returns no misleading consumption number for standalone partials), actual fuel cost/KM, monthly spending, consumption trends, and fuel price history.
- **Maintenance Management (`/maintenance`):** 10 maintenance categories, overdue/upcoming reminders by date and odometer reading, mark-as-completed workflow, category filters, and maintenance cost/KM tracking.
- **Weekly & Monthly Reports (`/reports`):** Period navigation (Egypt Saturday–Friday work week), daily & weekly charts, separate empty-movements breakdown, and UTF-8 BOM CSV export (Excel Arabic-compatible).
- **Vehicle Profile & Local Backups (`/settings`):** Editable vehicle profile (seeded with Mercedes-Benz C280 W204 2008), configurable profit thresholds, theme toggle (Dark/Light), validated JSON backup export/import with overwrite confirmation, backup reminders, License Status card, and iPhone/Android PWA installation guide.

### Online-Connected Licensing & Administration Modules *(Require Internet Connectivity)*
- **One-Time Lifetime License Activation:** Single active device per `DP-XXXX-XXXX-XXXX` key via Supabase Edge Functions (`activate-license`), issuing an **ECDSA P-256** signed offline receipt verified locally via the Web Crypto API.
- **Online Re-Verification:** Background verification every 24 hours when online, on browser `online` reconnection, or manually from Settings (`verify-license`), without locking out users on transient network errors.
- **Owner-Only Admin Dashboard (`/admin`):** Protected by Supabase Auth JWT + server-side `public.admin_users` ownership verification (`admin-licenses`); supports generating unique keys (plaintext shown once, SHA-256 hash stored), searching/filtering, editing customer contact & notes, resetting device activations for phone transfers, and revoking/restoring licenses with confirmation dialogs.

---

## Screenshots

*All screenshots below are genuine captures of the running application taken in the isolated QA environment using fictional Cairo sample data and ephemeral test keys (no real license keys, customer records, emails, or production credentials).*

### Desktop Financial Dashboard (Dark RTL)

![Drive Profit Desktop Dashboard (Dark RTL)](docs/screenshots/dashboard-dark.png)

### Core Financial & Vehicle Modules

| Trip Profitability Calculator & Offer Comparison | Paid Trips List & Filters |
| :---: | :---: |
| ![Trip Profitability Calculator](docs/screenshots/calculator.png) | ![Paid Trips List](docs/screenshots/trips-list.png) |

| Trip Details & Linked Empty Movements | Full-to-Full Fuel Tracking & Analytics |
| :---: | :---: |
| ![Trip Details and Linked Empty Movements](docs/screenshots/trip-detail.png) | ![Fuel Tracking and Consumption Analytics](docs/screenshots/fuel-tracking.png) |

| Maintenance Reminders & History | Monthly & Weekly Financial Reports (CSV Export) |
| :---: | :---: |
| ![Maintenance Management](docs/screenshots/maintenance.png) | ![Financial Reports](docs/screenshots/reports.png) |

### Licensing, Owner Admin & Mobile RTL Experience

| Lifetime License Activation Gate | Owner-Only Admin Dashboard (`/admin`) |
| :---: | :---: |
| ![Lifetime License Activation Screen](docs/screenshots/license-activation.png) | ![Owner Admin Dashboard](docs/screenshots/admin-dashboard.png) |

| Mobile RTL Layout (`390×844`, Zero Horizontal Overflow) |
| :---: |
| ![Mobile RTL Layout](docs/screenshots/mobile-rtl.png) |

---

## Architecture Overview

See [ARCHITECTURE.md](ARCHITECTURE.md) for detailed module boundaries, data flows, and sequence diagrams.

```mermaid
flowchart LR
  subgraph Client["Client PWA (Browser / iOS / Android)"]
    UI["React 18 + TypeScript + Tailwind RTL"]
    Calc["Financial Calculation Engine"]
    Dexie[("IndexedDB via Dexie.js\n(Trips, Fuel, Maintenance, Settings)")]
    LicStore[("localStorage\n(Device ID + Signed ECDSA Receipt)")]
    WebCrypto["Web Crypto API\n(Offline ECDSA P-256 Verify)"]
    SW["Workbox Service Worker\n(Precache Shell + NetworkOnly Supabase)"]
  end

  subgraph Edge["Vercel Hosting"]
    CDN["Static SPA + Security Headers\n(HSTS, XFO, XCTO, CSP-Report-Only)"]
  end

  subgraph Backend["Supabase Backend"]
    Auth["Supabase Auth\n(Owner JWT)"]
    EF["Deno Edge Functions\n(activate, verify, admin-licenses)"]
    PG[("PostgreSQL + RLS\n(SHA-256 Keys, 1-Device Partial Unique Index, Rate Limits)")]
  end

  UI --> Calc
  UI --> Dexie
  UI --> WebCrypto
  WebCrypto --> LicStore
  SW -.->|"Offline Shell Cache"| UI
  CDN --> UI
  UI -->|"Online Activation / Re-Verify"| EF
  UI -->|"Owner Login (/admin)"| Auth
  EF -->|"service_role (Server-Only)"| PG
  EF -->|"Verify Owner JWT"| Auth
```

---

## Tech Stack

| Layer | Technologies *(Installed Lockfile Versions)* |
| --- | --- |
| **Frontend** | React `18.3.1`, TypeScript `5.9.3` (`strict`), Vite `6.4.6`, Tailwind CSS `3.4.19`, React Router `6.30.6`, Recharts `2.15.4`, Lucide React `0.469.0` |
| **Offline & Storage** | Dexie.js `4.4.7` (`IndexedDB`), `dexie-react-hooks` `1.1.7`, `vite-plugin-pwa` `0.21.2`, Workbox `7.4.1`, Web Crypto API (`ECDSA P-256`) |
| **Backend** | Supabase PostgreSQL (RLS, PL/pgSQL RPCs, Partial Unique Indexes), Supabase Auth, Supabase Edge Functions (Deno) |
| **Testing & QA** | Vitest `3.2.7`, `fake-indexeddb` `6.2.8`, Playwright `1.65.1` (Chromium E2E) |
| **Deployment** | Vercel (SPA routing & HTTP security headers via `vercel.json`) + Supabase Hosted Production |

*Note: Versions listed above reflect the exact installed versions pinned in `package-lock.json` (`package.json` declares compatible caret ranges such as `typescript: ^5.7.2`, `vite: ^6.0.5`, `dexie: ^4.0.10`, and `vitest: ^3.0.5`).*

---

## Security Architecture

See [SECURITY.md](SECURITY.md) for the full threat model, cryptographic design, secret boundaries, and offline trade-offs.

- **Key Hashing:** License keys are stored exclusively as **SHA-256** hashes (`key_hash`), never plaintext.
- **Offline Cryptographic Verification:** Receipts are signed server-side with **ECDSA P-256 (`SHA-256`)** and verified client-side against the public key and bound `deviceId`.
- **Database Isolation:** RLS is enabled on all 5 license/admin tables with all privileges revoked from `anon`, `authenticated`, and `public`.
- **Atomic Single-Device Enforcement:** Enforced at the PostgreSQL level via a partial unique index (`where is_active = true`).
- **Abuse Protection:** Atomic dual IP + device rate limiting (`check_license_rate_limit` RPC), strict CORS origin allowlisting, and `NetworkOnly` Workbox rules for Supabase requests.

---

## Local Installation & Environment Setup

### Prerequisites
- Node.js 18+ and npm
- Optional (for backend deployment): [Supabase CLI](https://supabase.com/docs/guides/cli)

### 1. Install Dependencies
```bash
git clone https://github.com/kosba945/drive-profit.git
cd drive-profit
npm install
```

### 2. Configure Public Frontend Environment Variables
Copy the placeholder template to `.env.local` (ignored by Git):
```bash
cp .env.example .env.local
```

Fill in **public values only**:
```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_ANON_KEY
VITE_LICENSE_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\nYOUR_ECDSA_P256_PUBLIC_KEY\n-----END PUBLIC KEY-----"
```

> **Never** place `SUPABASE_SERVICE_ROLE_KEY`, `sb_secret_*`, or `LICENSE_SIGNING_PRIVATE_KEY` in `.env.local`, Vercel `VITE_*` variables, or Git. Server secrets belong exclusively in Supabase Edge Function Secrets (see [supabase/README.md](supabase/README.md)).

### 3. Run Locally
```bash
npm run dev       # Start Vite dev server
npm run build     # TypeScript strict check + Vite production PWA build
npm run preview   # Preview built dist/ locally
```

---

## Testing

### Unit & Integration Tests (Vitest)
```bash
npm test
```
Executes **18 automated tests across 4 files** (`src/__tests__/`):
- `calculations.test.ts` (6): Trip profitability formulas, empty movement deductions, snapshot preservation, full-to-full fuel analytics, Mode A vs. Mode B non-double-deduction.
- `persistence.test.ts` (3): Dexie initialization, trip edit/cascading delete, JSON backup validation/restore & corruption rejection.
- `license.test.ts` (7): Key normalization, ECDSA P-256 verification (including quoted/escaped PEM), tamper/device-mismatch rejection, offline startup, `429` rate limit, storage-cleared Dexie safety, and JSON backup isolation.
- `admin.test.ts` (2): Unauthorized `401`/`403` rejection, SHA-256 key generation, customer updates, duplicate-device blocking, device reset transfer, revocation, and restoration.

### End-to-End Browser Tests (Playwright Chromium — Isolated Environment)
```bash
npx playwright install chromium   # One-time browser download
npm run build                     # Required on a clean clone (e2e/csp-compat.spec.ts inspects dist/)
npm run test:e2e
```
Executes **10 Chromium E2E tests across 4 specs** (`e2e/`) against a local Vite server with ephemeral ECDSA P-256 keys and a mocked Supabase backend (zero production traffic):
- `e2e/license-flow.spec.ts` (4): Unlicensed gate, invalid/offline blocks, activation + offline reload + `409` duplicate device, corrupted receipt / wrong device / storage clear, online revocation + rate limit.
- `e2e/admin-flow.spec.ts` (2): Unauthorized `403` block, owner sign-in, one-time key reveal, edit, device transfer via reset, revoke/restore, sign-out.
- `e2e/core-pwa.spec.ts` (2): Calculator, trip + empty movement flow, JSON backup license-isolation, mobile `390×844` RTL layout & zero overflow.
- `e2e/csp-compat.spec.ts` (2): Verifies `vercel.json`'s `Content-Security-Policy-Report-Only` against built `dist/` and authenticated Recharts/CSV/JSON/Admin flows with 0 violations.

---

## Deployment Overview

1. **Supabase Backend** (see [supabase/README.md](supabase/README.md)):
   - Apply the 3 SQL migrations in `supabase/migrations/` in chronological order.
   - Generate an ECDSA P-256 keypair locally (`node supabase/scripts/generate-signing-keys.mjs`) and store `LICENSE_SIGNING_PRIVATE_KEY`, `LICENSE_SIGNING_PUBLIC_KEY`, `RATE_LIMIT_SALT`, and `ALLOWED_ORIGIN` in Supabase Edge Function Secrets.
   - Deploy `activate-license`, `verify-license`, and `admin-licenses` with `--no-verify-jwt` (JWT + `admin_users` ownership is verified inside `admin-licenses`).
   - Create an owner user in Supabase Auth and insert their UUID into `public.admin_users`.
2. **Vercel Frontend**:
   - Connect the repository to Vercel (`Build Command: npm run build`, `Output Directory: dist`).
   - Configure public `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_LICENSE_PUBLIC_KEY` in Vercel Environment Variables.
   - *Note for forks:* Update the Supabase origin in `connect-src` inside [vercel.json](vercel.json) to match your own Supabase project URL.

---

## Known Limitations & Roadmap

### Current Limitations
- **Offline Revocation Window:** Because activated devices verify receipts locally offline, license revocations or device resets take effect on a previously bound device the next time it reconnects online.
- **Browser-Generated `deviceId` & Storage Eviction:** `deviceId` (`dev_<uuid>`) is a browser-generated local identifier stored in `localStorage` rather than a hardware-backed identity. Clearing Safari/Chrome website data removes both the local receipt and `deviceId`, requiring an owner device reset in `/admin` before reactivating on that browser.
- **Bundle Size:** The main JS chunk is approximately **914–928 KB minified** (approximately **257 KB gzipped**; observed at `914.20 KB` on Vercel production builds and `927.53 KB` on local builds due to build-environment output variation) because Recharts and `/admin` are not yet code-split.
- **CSP Mode:** Currently deployed as `Content-Security-Policy-Report-Only` (0 violations observed in E2E and live smoke tests) pending final mobile Safari/Chrome & `/admin` observation before enforcing.
- **Single Active Public Key:** Receipt payload `v: 1` currently verifies against a single public key (zero-downtime multi-key rotation is designed but not yet implemented).

### Planned / Not Yet Implemented
- [ ] Promote `Content-Security-Policy-Report-Only` to enforcing `Content-Security-Policy`
- [ ] Route-level `React.lazy()` code splitting (Recharts & `/admin`)
- [ ] Stage 1 zero-downtime multi-key rotation (`kid` + legacy public key + silent receipt refresh)
- [ ] Guest / Trial Mode with strict license boundary isolation
- [ ] Multi-vehicle switching UI and optional PDF report export
- [ ] GitHub Actions CI workflow running Vitest, build, and Playwright on pull requests

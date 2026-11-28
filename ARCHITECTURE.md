# Drive Profit — System Architecture

This document describes the actual implemented architecture of **Drive Profit**, derived directly from the repository source code (`src/`, `supabase/`, `vite.config.ts`, and `vercel.json`).

---

## 1. High-Level System Architecture

Drive Profit uses a **hybrid local-first architecture**:
- **Financial & operational data** (trips, empty movements, fuel logs, maintenance logs, vehicle profile, settings) lives **locally in the browser's IndexedDB** so drivers can record and calculate profitability reliably without cellular connectivity.
- **Licensing & administration** (one-time lifetime activation, single-device enforcement, online verification, and owner management) runs on **Supabase** (PostgreSQL + Auth + Deno Edge Functions) and requires internet connectivity when invoked.

```mermaid
flowchart TD
  subgraph Browser["Client PWA (React 18 + Vite + Workbox)"]
    Router["React Router v6 (src/App.tsx)"]
    AdminUI["/admin -> AdminPage.tsx\n(Outside LicenseGate)"]
    Gate["/* -> LicenseProvider + LicenseGate"]
    Shell["AppShell (Desktop Sidebar / Mobile Bottom Nav)"]
    Pages["7 Customer Navigation Sections / 8 Page Components\n(Dashboard, Calculator, Trips, TripDetail, Fuel, Maintenance, Reports, Settings)"]
    Engine["Pure Calculation Engine\n(src/utils/calculations.ts)"]
    Dexie[("IndexedDB: DriveProfitDB\n(Dexie.js - 6 Tables)")]
    LocalStore[("localStorage\n(deviceId, signedReceipt, theme)")]
    Crypto["Web Crypto API\n(src/license/receiptCrypto.ts)"]
    SW["Workbox Service Worker\n(Precache + CacheFirst Fonts + NetworkOnly Supabase)"]
  end

  subgraph Supabase["Supabase Production"]
    SBAuth["Supabase Auth\n(/auth/v1/token, /logout)"]
    EFAct["Edge Function:\nactivate-license"]
    EFVer["Edge Function:\nverify-license"]
    EFAdm["Edge Function:\nadmin-licenses"]
    DB[("PostgreSQL + Strict RLS\n(licenses, license_activations,\nlicense_rate_limits, license_audit_logs, admin_users)")]
  end

  Router --> AdminUI
  Router --> Gate --> Shell --> Pages
  Pages --> Engine
  Pages --> Dexie
  Gate --> Crypto --> LocalStore
  AdminUI -->|"Owner Sign-In"| SBAuth
  AdminUI -->|"Bearer JWT"| EFAdm
  Gate -->|"Online Activation"| EFAct
  Gate -->|"Background / Manual Verify"| EFVer
  EFAct --> DB
  EFVer --> DB
  EFAdm --> SBAuth
  EFAdm --> DB
  SW -.->|"Serves App Shell Offline"| Browser
```

---

## 2. Frontend Module Structure

| Directory / File | Responsibility |
| --- | --- |
| `src/App.tsx` | Top-level routing: mounts `/admin` independently of `<LicenseGate>` so the owner can manage licenses without activating a customer key on their own device; gates all customer routes (`/*`) behind `<LicenseProvider>` + `<LicenseGate>`. |
| `src/db/database.ts` | Dexie.js schema (`DriveProfitDB` v1), default Mercedes-Benz C280 W204 seeding, transactional trip+empty-movement writes, and cascading trip deletes. |
| `src/db/backup.ts` | Full JSON backup export, structural validation, corruption handling, and transactional database restore. |
| `src/utils/calculations.ts` | Pure, deterministic financial calculation engine: Trip Calculator, Mode A (`per_km`) & Mode B (`detailed`) accounting, empty movement deductions, full-to-full fuel consumption, maintenance reminders, and period summaries. |
| `src/utils/formatters.ts` & `csvExport.ts` | Arabic RTL EGP currency formatting, Egypt date/week formatting (Saturday–Friday), and UTF-8 BOM CSV generation. |
| `src/hooks/useAppData.ts` | Reactive `useLiveQuery` hooks combining Dexie tables with derived fuel analytics, odometer tracking, and maintenance reminders. |
| `src/license/` | Isolated licensing layer: `types.ts`, `storage.ts` (`localStorage`), `receiptCrypto.ts` (Web Crypto ECDSA P-256 verification + PEM normalization), `licenseService.ts` (`activate-license` / `verify-license`), `adminService.ts` (Supabase Auth + `admin-licenses`). |
| `src/context/` | `LicenseContext.tsx` (startup offline check + 24h/`online` background re-verification), `ThemeContext.tsx` (Dark/Light mode), `ToastContext.tsx`. |
| `src/pages/` | 8 customer page components across 7 navigation sections (`DashboardPage`, `CalculatorPage`, `TripsPage`, `TripDetailPage`, `FuelPage`, `MaintenancePage`, `ReportsPage`, `SettingsPage`) + `AdminPage` (9 files total). |

---

## 3. Data Persistence & Storage Isolation

Drive Profit intentionally separates **user business data** from **licensing state**:

| Storage Mechanism | Contents | Included in User JSON Backup? | Impact of JSON Backup Restore |
| --- | --- | :---: | --- |
| **IndexedDB (`DriveProfitDB` via Dexie.js)** | `vehicles`, `trips`, `emptyMovements`, `fuelRecords`, `maintenanceRecords`, `settings` | **Yes** | Replaced transactionally after validation & confirmation |
| **`localStorage` (`drive-profit-license-receipt-v1`)** | `{ receipt, activatedAt, lastVerifiedAt }` | **No** | Untouched (cannot clone licenses via backup files, and restoring data cannot deactivate the app) |
| **`localStorage` (`drive-profit-device-id-v1`)** | Stable browser UUID (`dev_<uuid>`) | **No** | Untouched |
| **`localStorage` (`drive-profit-theme`)** | `'dark'` or `'light'` | **No** | Untouched |
| **In-Memory React State (`AdminPage.tsx`)** | Owner Supabase Auth `accessToken` | **No** | Cleared on page reload, logout, or `401`/`403` |

---

## 4. Offline-First Data Flow & Workbox Caching

Configured in [vite.config.ts](vite.config.ts) via `vite-plugin-pwa`:
1. **App Shell Precaching:** Workbox precaches all compiled static assets (`**/*.{js,css,html,ico,png,svg,woff2}`) with `navigateFallback: '/index.html'`, `clientsClaim: true`, and `skipWaiting: true`.
2. **Font Caching:** Google Fonts CSS (`fonts.googleapis.com`) and font binaries (`fonts.gstatic.com`) use `CacheFirst` (1-year TTL) so Arabic typography (`Cairo`) renders offline after first load.
3. **Strict `NetworkOnly` for Supabase:** `/^https:\/\/.*\.supabase\.co\/.*/i` is explicitly routed as `NetworkOnly` (paired with `Cache-Control: no-store` from Edge Functions and `cache: 'no-store'` in `fetch()`), ensuring license activation, verification, and admin responses are **never** served from cache.
4. **Offline vs. Online Feature Boundary:**
   - **Works offline (after first load & activation):** All 7 customer navigation sections (8 customer page components), live calculation previews, Dexie reads/writes, charts, CSV export, JSON backup/restore, and local Web Crypto receipt verification on startup.
   - **Requires internet:** Initial PWA load, first-time license activation, re-activation after clearing browser storage or device reset, background/manual online verification, and all `/admin` operations.

---

## 5. Financial Calculation Modes & Immutable Snapshots

Implemented in [src/utils/calculations.ts](src/utils/calculations.ts):

### Immutable Trip Snapshots
When a paid trip is created, the current configuration is frozen onto the `Trip` row:
- `commissionRateSnapshot`
- `operatingCostSnapshot`
- `accountingModeSnapshot`
- `fuelPriceSnapshot`
- `fuelConsumptionSnapshot`

Changing settings later (e.g., increasing operating cost from `6` to `7 EGP/KM`) applies only to new trips and never mutates historical trip profits. Linked `EmptyMovement` records use their parent trip's snapshot rate and are deduplicated by movement ID to guarantee zero double-counting.

### Dual Accounting Modes (Zero Double-Deduction)
- **Mode A (`per_km`, Default):**
  - `Commission = Fare × (commissionRateSnapshot / 100)`
  - `OperatingCost = (PaidDistance + LinkedEmptyDistance) × operatingCostSnapshot`
  - `NetProfit = Fare - Commission - OperatingCost`
  - Fuel and maintenance records remain tracked in summaries for visibility and are **never deducted a second time**.
- **Mode B (`detailed`):**
  - Fuel cost per KM is computed from full-to-full actual fuel cost/KM (or `(fuelConsumption / 100) × fuelPrice` fallback).
  - Period operating expenses equal `(TotalDistance × fuelCostPerKm) + MaintenanceSpendingInPeriod`.
  - Refueling invoices are used to compute real consumption & cost/KM, never deducted twice.

### Full-to-Full Fuel Analytics
`calculateFuelAnalytics()` sorts fuel logs by odometer ascending. Intermediate partial fills (`fullTank === false`) between two `fullTank === true` entries are accumulated into the next full-tank interval (`(accumulatedPartialLiters + currFull.liters) / (currFull.odometer - prevFull.odometer) × 100`). Standalone partial refills without an enclosing pair of full-tank entries return `null` for `averageConsumptionPer100Km` rather than producing distorted estimates.

---

## 6. Licensing Activation, Offline Verification & Admin Flows

### Flow A — First-Time Activation & Offline Startup

```mermaid
sequenceDiagram
  autonumber
  actor Driver
  participant App as PWA Client (LicenseService)
  participant Crypto as Web Crypto API
  participant EF as Edge Function (activate-license)
  participant DB as PostgreSQL (RLS + Partial Unique Index)

  Driver->>App: Enter DP-XXXX-XXXX-XXXX (Online)
  App->>EF: POST { licenseKey, deviceId, deviceLabel }
  EF->>DB: check_license_rate_limit(IP & deviceId)
  EF->>DB: Lookup licenses by SHA-256(normalizedKey)
  EF->>DB: Insert active row into license_activations (atomic 1-device index)
  Note over EF: Sign { v:1, licenseId, keyPrefix, deviceId, plan, issuedAt } with ECDSA P-256 private key
  EF-->>App: 200 { ok: true, receipt }
  App->>Crypto: verifyOfflineReceipt(receipt, deviceId, VITE_LICENSE_PUBLIC_KEY)
  Crypto-->>App: Valid payload (deviceId matches)
  App->>App: Save receipt in localStorage & unlock Dashboard

  Note over Driver,App: Subsequent Offline Startup (No Internet)
  Driver->>App: Launch PWA Offline
  App->>Crypto: verifyOfflineReceipt(storedReceipt, storedDeviceId, VITE_LICENSE_PUBLIC_KEY)
  Crypto-->>App: Valid signature & matching deviceId
  App-->>Driver: Immediate access to Dashboard (offline)
```

### Flow B — Background Online Re-Verification & Owner Admin Flow

```mermaid
sequenceDiagram
  autonumber
  participant App as PWA Client (Online / 24h / Manual)
  participant VerifyEF as Edge Function (verify-license)
  participant DB as PostgreSQL
  actor Owner
  participant AdminUI as /admin (AdminPage)
  participant Auth as Supabase Auth
  participant AdminEF as Edge Function (admin-licenses)

  App->>VerifyEF: POST { receipt, deviceId }
  VerifyEF->>VerifyEF: Verify ECDSA signature & deviceId
  VerifyEF->>DB: Check licenses.status & active license_activations row
  alt Active
    VerifyEF-->>App: 200 { valid: true, status: "active" }
  else Revoked or Device Reset
    VerifyEF-->>App: 200 { valid: false, status: "revoked" | "device_reset" }
    App->>App: Clear localStorage receipt -> show ActivationScreen
  else 5xx / Network Error
    Note over App: Keep local receipt active (never lock out on transient failure)
  end

  Owner->>AdminUI: Enter owner email & password
  AdminUI->>Auth: POST /auth/v1/token?grant_type=password
  Auth-->>AdminUI: Access Token (JWT, held in memory)
  AdminUI->>AdminEF: POST { action: "list" | "generate" | "update" | "revoke" | "restore" | "reset_device" } + Bearer JWT
  AdminEF->>Auth: auth.getUser(jwt)
  AdminEF->>DB: Verify user.id in public.admin_users (role = 'owner')
  AdminEF->>DB: Execute requested operation + write license_audit_logs
  AdminEF-->>AdminUI: 200 JSON response (plaintext key returned ONCE on generate)
```

---

## 7. Supabase Database Schema

Defined across 3 migrations in `supabase/migrations/`:
1. `public.licenses`: `id (uuid)`, `key_hash (unique text)`, `key_prefix (text)`, `plan ('lifetime')`, `status ('active' | 'revoked')`, `max_devices (1)`, `customer_name`, `customer_contact`, `notes`, timestamps.
2. `public.license_activations`: `id (uuid)`, `license_id (FK cascade)`, `device_id (8–128 chars)`, `device_label`, `activated_at`, `last_verified_at`, `is_active`, `reset_at`, plus partial unique index `idx_license_activations_one_active_per_license` on `(license_id) where is_active = true`.
3. `public.license_rate_limits`: `identifier`, `action ('activate' | 'verify')`, `attempt_count`, `window_start`, `blocked_until` accessed via atomic `check_license_rate_limit()` PL/pgSQL RPC.
4. `public.license_audit_logs`: audit trail recording `generated`, `activated`, `activation_denied`, `revoked`, `restored`, `device_reset`, and `updated` (the database schema `CHECK` constraint also permits `'verified'`, though `verify-license` currently updates `license_activations.last_verified_at` without inserting a `'verified'` audit event).
5. `public.admin_users`: `user_id (FK auth.users)`, `role ('owner')`.

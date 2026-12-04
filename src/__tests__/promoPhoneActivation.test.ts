import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { AdminAuthError, AdminLicenseService } from '../license/adminService';
import { checkForMandatoryClientUpdate, LicenseService } from '../license/licenseService';
import {
  formatEgyptianPhoneDisplay,
  isValidEgyptianE164,
  matchesEgyptianPhoneQuery,
  normalizeCustomerName,
  normalizeEgyptianPhone,
} from '../license/phone';
import { verifyOfflineReceipt } from '../license/receiptCrypto';
import {
  CLOCK_HWM_STORAGE_KEY,
  DEVICE_ID_STORAGE_KEY,
  type ClockMirrorStore,
  type KeyValueStore,
} from '../license/storage';
import type {
  ActivationReceiptPayload,
  LicenseConfig,
  PromotionalReceiptPayload,
  ServerTimeAttestationPayload,
  StoredClockState,
} from '../license/types';
import { DriveProfitDatabase, DEFAULT_VEHICLE_ID, initializeDatabase } from '../db/database';
import { exportDatabaseToJson } from '../db/backup';
import { buildCsvString, sanitizeCsvFormulaCell } from '../utils/csvExport';

class MemoryStore implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

class MemoryClockMirror implements ClockMirrorStore {
  private state: StoredClockState | null = null;
  async read() {
    return this.state;
  }
  async write(next: StoredClockState) {
    this.state = next;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signCompactToken(payload: object, privateKey: CryptoKey): Promise<string> {
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(payloadB64)
  );
  return `${payloadB64}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;
}

function spkiToPem(spkiBuffer: ArrayBuffer): string {
  const bytes = new Uint8Array(spkiBuffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Promotional Customer CRM Collection, Privacy & Admin Visibility', () => {
  let privateKey!: CryptoKey;
  let publicKeyPem = '';
  let config: LicenseConfig;

  const CAMPAIGN_ID = 'bc8249cd-d7ee-472a-beb9-06dcd3df7fc1';
  const CAMPAIGN_NAME = 'الحملة الترويجية (400 مستخدم — حتى 2 مارس 2027)';
  const CAMPAIGN_EXPIRES_AT = '2027-03-02T21:59:59.000Z';
  const TEST_PROMO = 'OFFER2027';

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    privateKey = pair.privateKey;
    publicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', pair.publicKey));
    config = {
      supabaseUrl: 'https://promo-phone-test.supabase.test',
      supabaseAnonKey: 'anon-test-key',
      publicKeyPem,
    };
  });

  it('normalizes valid Egyptian mobile formats to E.164 (+20) and rejects invalid numbers', () => {
    expect(normalizeEgyptianPhone('01020686336')).toBe('+201020686336');
    expect(normalizeEgyptianPhone('10 2068 6336')).toBe('+201020686336');
    expect(normalizeEgyptianPhone('+20 11 2345 6789')).toBe('+201123456789');
    expect(normalizeEgyptianPhone('00201234567890')).toBe('+201234567890');
    expect(normalizeEgyptianPhone('201555551234')).toBe('+201555551234');
    // Arabic-Indic numerals
    expect(normalizeEgyptianPhone('٠١٠٢٠٦٨٦٣٣٦')).toBe('+201020686336');

    expect(isValidEgyptianE164('+201020686336')).toBe(true);
    expect(formatEgyptianPhoneDisplay('+201020686336')).toBe('+20 10 2068 6336');

    // Invalid prefixes, lengths, non-Egyptian numbers
    expect(normalizeEgyptianPhone('')).toBeNull();
    expect(normalizeEgyptianPhone('01312345678')).toBeNull();
    expect(normalizeEgyptianPhone('0101234567')).toBeNull();
    expect(normalizeEgyptianPhone('010123456789')).toBeNull();
    expect(normalizeEgyptianPhone('+966501234567')).toBeNull();
    expect(normalizeEgyptianPhone('0223456789')).toBeNull();
    expect(normalizeEgyptianPhone('abcdefghij')).toBeNull();
  });

  it('normalizes valid Arabic/Latin/Unicode names and rejects emoji, digits, punctuation, newline, tab, and invalid whitespace', () => {
    expect(normalizeCustomerName('  أحمد   محمد  علي ')).toBe('أحمد محمد علي');
    expect(normalizeCustomerName('  أحمد\u00A0  سعيد  ')).toBe('أحمد سعيد');
    expect(normalizeCustomerName('Khaled Hassan')).toBe('Khaled Hassan');
    expect(normalizeCustomerName("O'Connor - Ali")).toBe("O'Connor - Ali");
    expect(normalizeCustomerName('أحمد\u0640علي')).toBe('أحمد\u0640علي');
    expect(normalizeCustomerName('田中 太郎')).toBe('田中 太郎');
    expect(normalizeCustomerName('أ'.repeat(120))).toBe('أ'.repeat(120));

    // Reject empty, whitespace-only, single-letter, overlong
    expect(normalizeCustomerName('')).toBeNull();
    expect(normalizeCustomerName('   ')).toBeNull();
    expect(normalizeCustomerName('أ')).toBeNull();
    expect(normalizeCustomerName('A')).toBeNull();
    expect(normalizeCustomerName('أ'.repeat(121))).toBeNull();

    // Reject digits, Arabic-Indic digits, punctuation-only, 1-letter + digit, emoji
    expect(normalizeCustomerName('123456')).toBeNull();
    expect(normalizeCustomerName('٠١٢٣٤٥')).toBeNull();
    expect(normalizeCustomerName('---...')).toBeNull();
    expect(normalizeCustomerName('أ1')).toBeNull();
    expect(normalizeCustomerName('😀👍')).toBeNull();
    expect(normalizeCustomerName('أ😀')).toBeNull();

    // Reject control characters U+0000–U+001F, U+007F and line/paragraph separators U+2028, U+2029 (leading, internal, trailing)
    const rejectedCodepoints = [
      ...Array.from({ length: 32 }, (_, i) => i),
      0x007f,
      0x2028,
      0x2029,
    ];
    for (const cp of rejectedCodepoints) {
      const ch = String.fromCharCode(cp);
      expect(normalizeCustomerName(`${ch}أحمد علي`)).toBeNull();
      expect(normalizeCustomerName(`أحمد${ch}علي`)).toBeNull();
      expect(normalizeCustomerName(`أحمد علي${ch}`)).toBeNull();
    }

    // Exhaustively verify every character in [ \u00A0\u1680\u2000-\u200B\u202F\u205F\u3000\uFEFF]
    // (leading, repeated internal, and trailing) collapses to single ASCII space & trims cleanly
    const horizontalWsCodepoints = [
      0x0020, 0x00a0, 0x1680,
      0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x200b,
      0x202f, 0x205f, 0x3000, 0xfeff,
    ];
    for (const cp of horizontalWsCodepoints) {
      const ws = String.fromCharCode(cp);
      expect(normalizeCustomerName(`${ws}أحمد${ws}${ws}علي${ws}`)).toBe('أحمد علي');
      expect(normalizeCustomerName(`${ws}${ws}`)).toBeNull();
    }
  });

  it('supports Lifetime without PII, requires full name + phone on promo without consent checkbox, preserves privacy & Admin CRM export', async () => {
    const lifetimeHash = await sha256Hex('DP-LIFE-9988-7766');
    const promoHash = await sha256Hex(TEST_PROMO);

    const customersById = new Map<
      string,
      { id: string; full_name: string; phone: string; created_at: string }
    >();
    const claims: Array<{
      licenseId: string;
      deviceId: string;
      deviceLabel: string;
      customerId: string | null;
      status: 'active' | 'revoked';
    }> = [
      // Pre-existing legacy promo claim WITHOUT a customer or phone number
      {
        licenseId: '00000000-0000-4000-8000-000000000001',
        deviceId: 'dev_legacy_no_phone_01',
        deviceLabel: 'Android (Chrome)',
        customerId: null,
        status: 'active',
      },
    ];

    let seq = 0;
    const seenServerLogs: string[] = [];
    const OWNER_TOKEN = 'owner_jwt_token';
    const USER_TOKEN = 'customer_jwt_token';

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const auth = headers.Authorization || '';

      if (url.endsWith('/functions/v1/activate-license')) {
        const key = String(body.licenseKey ?? '');
        const deviceId = String(body.deviceId ?? '');
        if ((await sha256Hex(key)) === lifetimeHash) {
          const receipt = await signCompactToken(
            {
              v: 1,
              licenseId: '00000000-0000-4000-8000-000000000999',
              keyPrefix: 'DP-LIFE',
              deviceId,
              plan: 'lifetime',
              issuedAt: '2026-12-04T10:00:00.000Z',
            } satisfies ActivationReceiptPayload,
            privateKey
          );
          return new Response(JSON.stringify({ ok: true, receipt }), { status: 200 });
        }

        if ((await sha256Hex(key)) !== promoHash) {
          return new Response(JSON.stringify({ ok: false, code: 'INVALID_KEY' }), { status: 404 });
        }

        const fullName = normalizeCustomerName(body.customerName);
        if (!fullName) {
          return new Response(JSON.stringify({ ok: false, code: 'INVALID_NAME' }), { status: 400 });
        }

        const phone = normalizeEgyptianPhone(body.customerPhone);
        if (!phone) {
          return new Response(JSON.stringify({ ok: false, code: 'INVALID_PHONE' }), { status: 400 });
        }

        let customer = Array.from(customersById.values()).find((c) => c.phone === phone);
        if (!customer) {
          customer = {
            id: `10000000-0000-4000-8000-${String(customersById.size + 1).padStart(12, '0')}`,
            full_name: fullName,
            phone,
            created_at: '2026-12-04T10:05:00.000Z',
          };
          customersById.set(customer.id, customer);
        }

        const id = '00000000-0000-4000-8000-000000000002';
        claims.push({
          licenseId: id,
          deviceId,
          deviceLabel: String(body.deviceLabel || 'Chrome'),
          customerId: customer.id,
          status: 'active',
        });
        seenServerLogs.push(JSON.stringify({ event_type: 'claim_succeeded', campaignId: CAMPAIGN_ID }));

        seq += 1;
        const nowIso = '2026-12-04T10:05:00.000Z';
        const receipt = await signCompactToken(
          {
            v: 1,
            licenseId: id,
            keyPrefix: 'PROMO',
            deviceId,
            plan: 'promotional',
            campaignId: CAMPAIGN_ID,
            expiresAt: CAMPAIGN_EXPIRES_AT,
            issuedAt: nowIso,
          } satisfies PromotionalReceiptPayload,
          privateKey
        );
        const serverTimeToken = await signCompactToken(
          {
            v: 1,
            type: 'time_sync',
            deviceId,
            serverTime: nowIso,
            issuedAt: nowIso,
            nonce: `att_nonce_${seq}_12345678`,
            seq,
          } satisfies ServerTimeAttestationPayload,
          privateKey
        );
        // Public response intentionally excludes customer name & phone numbers
        return new Response(
          JSON.stringify({
            ok: true,
            receipt,
            serverTime: nowIso,
            serverTimeToken,
            license: {
              licenseId: id,
              keyPrefix: 'PROMO',
              plan: 'promotional',
              campaignId: CAMPAIGN_ID,
              expiresAt: CAMPAIGN_EXPIRES_AT,
              activatedAt: nowIso,
            },
          }),
          { status: 200 }
        );
      }

      if (url.endsWith('/functions/v1/verify-license')) {
        const deviceId = String(body.deviceId ?? '');
        const found = claims.find((c) => c.deviceId === deviceId);
        if (!found) {
          return new Response(JSON.stringify({ valid: false, status: 'invalid' }), { status: 404 });
        }
        seq += 1;
        const nowIso = '2026-12-05T10:05:00.000Z';
        const serverTimeToken = await signCompactToken(
          {
            v: 1,
            type: 'time_sync',
            deviceId,
            serverTime: nowIso,
            issuedAt: nowIso,
            nonce: `ver_nonce_${seq}_12345678`,
            seq,
          } satisfies ServerTimeAttestationPayload,
          privateKey
        );
        return new Response(
          JSON.stringify({
            valid: true,
            status: 'active',
            plan: 'promotional',
            verifiedAt: nowIso,
            expiresAt: CAMPAIGN_EXPIRES_AT,
            serverTime: nowIso,
            serverTimeToken,
          }),
          { status: 200 }
        );
      }

      if (url.endsWith('/functions/v1/admin-licenses')) {
        if (auth !== `Bearer ${OWNER_TOKEN}`) {
          return new Response(JSON.stringify({ ok: false, code: 'FORBIDDEN' }), { status: 403 });
        }
        if (body.action === 'list_campaign_activations') {
          return new Response(
            JSON.stringify({
              ok: true,
              activations: claims.map((c) => {
                const customer = c.customerId ? (customersById.get(c.customerId) ?? null) : null;
                return {
                  id: c.licenseId,
                  key_prefix: 'PROMO',
                  plan: 'promotional',
                  status: c.status,
                  max_devices: 1,
                  campaign_id: CAMPAIGN_ID,
                  campaign_name: CAMPAIGN_NAME,
                  expires_at: CAMPAIGN_EXPIRES_AT,
                  customer_id: c.customerId,
                  customer,
                  customer_name: customer?.full_name ?? null,
                  customer_contact: null,
                  customer_phone: customer?.phone ?? null,
                  notes: null,
                  created_at: '2026-12-04T10:05:00.000Z',
                  revoked_at: null,
                  license_activations: [
                    {
                      id: `act_${c.licenseId}`,
                      device_id: c.deviceId,
                      device_label: c.deviceLabel,
                      activated_at: '2026-12-04T10:05:00.000Z',
                      last_verified_at: '2026-12-05T10:05:00.000Z',
                      is_active: true,
                      reset_at: null,
                    },
                  ],
                };
              }),
            }),
            { status: 200 }
          );
        }
      }

      return new Response(JSON.stringify({ ok: false, code: 'NOT_FOUND' }), { status: 404 });
    };

    // 1. Lifetime activation works WITHOUT customer name or phone number
    const lifeSvc = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: mockFetch,
      isOnline: () => true,
      nowFn: () => Date.parse('2026-12-04T10:00:00.000Z'),
    });
    const lifeRes = await lifeSvc.activateOnline('DP-LIFE-9988-7766');
    expect(lifeRes.ok).toBe(true);
    expect(lifeRes.payload?.plan).toBe('lifetime');

    // 2. Promotional activation requires valid full name and valid Egyptian phone (no consent flag)
    const promoStore = new MemoryStore();
    const promoMirror = new MemoryClockMirror();
    const promoSvc = new LicenseService({
      config,
      store: promoStore,
      clockMirror: promoMirror,
      fetchImpl: mockFetch,
      isOnline: () => true,
      nowFn: () => Date.parse('2026-12-04T10:05:00.000Z'),
    });

    // Old open-tab client update detection: /version.json mismatch & server HTTP 426 CLIENT_UPDATE_REQUIRED
    const origWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {};
      const matchRes = await checkForMandatoryClientUpdate(
        (async () => new Response(JSON.stringify({ buildId: 'build-v4' }), { status: 200 })) as typeof fetch,
        'build-v4'
      );
      expect(matchRes.updateRequired).toBe(false);

      const mismatchRes = await checkForMandatoryClientUpdate(
        (async () => new Response(JSON.stringify({ buildId: 'build-v5' }), { status: 200 })) as typeof fetch,
        'build-v4'
      );
      expect(mismatchRes).toEqual({ updateRequired: true, reason: 'build_mismatch' });
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = origWindow;
      }
    }

    const oldTabSvc = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ ok: false, code: 'CLIENT_UPDATE_REQUIRED', updateRequired: true }),
          { status: 426 }
        )) as typeof fetch,
      isOnline: () => true,
    });
    const oldTabRes = await oldTabSvc.activateOnline(TEST_PROMO, {
      customerName: 'أحمد محمود حسن',
      customerPhone: '01099887766',
    });
    expect(oldTabRes.ok).toBe(false);
    expect(oldTabRes.code).toBe('CLIENT_UPDATE_REQUIRED');

    const maintSvc = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: false, code: 'PROMO_MAINTENANCE' }), { status: 503 })) as typeof fetch,
      isOnline: () => true,
    });
    const maintRes = await maintSvc.activateOnline(TEST_PROMO, {
      customerName: 'أحمد محمود حسن',
      customerPhone: '01099887766',
    });
    expect(maintRes.ok).toBe(false);
    expect(maintRes.code).toBe('PROMO_MAINTENANCE');
    expect(maintRes.message).toContain('صيانة');

    const maintAdminSvc = new AdminLicenseService({
      config: { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey },
      fetchImpl: mockFetch,
    });
    await expect(maintAdminSvc.setPromoMaintenance(USER_TOKEN, true)).rejects.toBeInstanceOf(AdminAuthError);

    const missingName = await promoSvc.activateOnline(TEST_PROMO, {
      customerName: ' ',
      customerPhone: '01099887766',
    });
    expect(missingName.ok).toBe(false);
    expect(missingName.code).toBe('INVALID_NAME');

    const invalidName = await promoSvc.activateOnline(TEST_PROMO, {
      customerName: '12345',
      customerPhone: '01099887766',
    });
    expect(invalidName.ok).toBe(false);
    expect(invalidName.code).toBe('INVALID_NAME');

    const missingPhone = await promoSvc.activateOnline(TEST_PROMO, {
      customerName: 'أحمد محمود حسن',
      customerPhone: '',
    });
    expect(missingPhone.ok).toBe(false);
    expect(missingPhone.code).toBe('INVALID_PHONE');

    const invalidPhone = await promoSvc.activateOnline(TEST_PROMO, {
      customerName: 'أحمد محمود حسن',
      customerPhone: '01399998888',
    });
    expect(invalidPhone.ok).toBe(false);
    expect(invalidPhone.code).toBe('INVALID_PHONE');

    // 3. Valid promo activation with name + local Egyptian phone succeeds & keeps receipt/logs free of PII
    const validPromo = await promoSvc.activateOnline(TEST_PROMO, {
      customerName: '  أحمد   محمود حسن ',
      customerPhone: '10 9988 7766',
    });
    expect(validPromo.ok).toBe(true);
    expect(validPromo.payload?.plan).toBe('promotional');
    expect(JSON.stringify(validPromo)).not.toContain('1099887766');
    expect(JSON.stringify(validPromo)).not.toContain('أحمد');
    expect(seenServerLogs.join('\n')).not.toContain('1099887766');
    expect(seenServerLogs.join('\n')).not.toContain('أحمد');

    // Offline verification works cleanly after promotional activation
    const offlineCheck = await promoSvc.verifyLocalOffline();
    expect(offlineCheck.valid).toBe(true);
    expect(promoStore.getItem(CLOCK_HWM_STORAGE_KEY)).toBeTruthy();

    // User JSON backup never contains phone numbers
    const testDb = new DriveProfitDatabase(`DriveProfitPhoneBackupTest_${Date.now()}`);
    await initializeDatabase(testDb);
    await testDb.trips.add({
      id: 'trip_backup_privacy_1',
      vehicleId: DEFAULT_VEHICLE_ID,
      date: '2026-12-04T12:00:00.000Z',
      platform: 'Uber',
      pickup: 'مدينة نصر',
      destination: 'المعادي',
      fare: 180,
      paidDistance: 14,
      commissionRateSnapshot: 15,
      operatingCostSnapshot: 5,
      accountingModeSnapshot: 'per_km',
      fuelPriceSnapshot: 17,
      fuelConsumptionSnapshot: 11,
      createdAt: '2026-12-04T12:00:00.000Z',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });
    const backup = await exportDatabaseToJson(testDb);
    expect(JSON.stringify(backup)).not.toContain('1099887766');
    expect(JSON.stringify(backup)).not.toContain('+201099887766');
    await testDb.delete();

    // 4. Existing promotional license WITHOUT phone continues working (online & offline)
    const legacyStore = new MemoryStore();
    legacyStore.setItem(DEVICE_ID_STORAGE_KEY, 'dev_legacy_no_phone_01');
    const legacyReceipt = await signCompactToken(
      {
        v: 1,
        licenseId: '00000000-0000-4000-8000-000000000001',
        keyPrefix: 'PROMO',
        deviceId: 'dev_legacy_no_phone_01',
        plan: 'promotional',
        campaignId: CAMPAIGN_ID,
        expiresAt: CAMPAIGN_EXPIRES_AT,
        issuedAt: '2026-12-03T22:10:00.000Z',
      } satisfies PromotionalReceiptPayload,
      privateKey
    );
    legacyStore.setItem(
      'drive-profit-license-receipt-v1',
      JSON.stringify({
        receipt: legacyReceipt,
        activatedAt: '2026-12-03T22:10:00.000Z',
        lastVerifiedAt: '2026-12-03T22:10:00.000Z',
      })
    );
    const legacySvc = new LicenseService({
      config,
      store: legacyStore,
      clockMirror: new MemoryClockMirror(),
      fetchImpl: mockFetch,
      isOnline: () => true,
      nowFn: () => Date.parse('2026-12-05T10:05:00.000Z'),
    });
    expect((await legacySvc.verifyLocalOffline()).valid).toBe(true);
    const legacyVerify = await legacySvc.verifyOnlineBackground();
    expect(legacyVerify.valid).toBe(true);
    expect(legacyVerify.status).toBe('active');
    expect(await verifyOfflineReceipt(legacyReceipt, 'dev_legacy_no_phone_01', publicKeyPem)).toBeTruthy();

    // 5. Owner-only Admin phone visibility & search by phone
    const adminSvc = new AdminLicenseService({
      config: { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey },
      fetchImpl: mockFetch,
    });
    await expect(adminSvc.listCampaignActivations(USER_TOKEN, CAMPAIGN_ID)).rejects.toBeInstanceOf(
      AdminAuthError
    );

    const activations = await adminSvc.listCampaignActivations(OWNER_TOKEN, CAMPAIGN_ID);
    expect(activations).toHaveLength(2);
    expect(activations[0].customer_id).toBeNull();
    expect(activations[0].customer).toBeNull();
    expect(activations[0].customer_name).toBeNull();
    expect(activations[0].customer_phone).toBeNull();
    expect(activations[1].customer?.full_name).toBe('أحمد محمود حسن');
    expect(activations[1].customer_name).toBe('أحمد محمود حسن');
    expect(activations[1].customer_phone).toBe('+201099887766');
    expect(activations[1].campaign_name).toBe(CAMPAIGN_NAME);

    // Flexible phone & customer name search in Admin
    expect(matchesEgyptianPhoneQuery(activations[1].customer_phone, '01099887766')).toBe(true);
    expect(matchesEgyptianPhoneQuery(activations[1].customer_phone, '10 9988 7766')).toBe(true);
    expect(matchesEgyptianPhoneQuery(activations[1].customer_phone, '+201099887766')).toBe(true);
    expect(matchesEgyptianPhoneQuery(activations[1].customer_phone, '7766')).toBe(true);
    expect(matchesEgyptianPhoneQuery(activations[1].customer_phone, '٠١٠٩٩٨٨٧٧٦٦')).toBe(true);
    expect(matchesEgyptianPhoneQuery(activations[0].customer_phone, '01099887766')).toBe(false);
    expect(activations[1].customer_name?.includes('أحمد محمود')).toBe(true);

    // Owner-only formula-safe UTF-8 CSV export (Excel injection neutralized)
    const csv = buildCsvString(
      ['Customer Name', 'Customer Phone', 'Campaign', 'License Status'],
      [
        [
          sanitizeCsvFormulaCell(activations[1].customer_name),
          sanitizeCsvFormulaCell(activations[1].customer_phone),
          sanitizeCsvFormulaCell(activations[1].campaign_name),
          sanitizeCsvFormulaCell(activations[1].status),
        ],
        [
          sanitizeCsvFormulaCell('=CMD("calc")'),
          sanitizeCsvFormulaCell('+201099887766'),
          sanitizeCsvFormulaCell(CAMPAIGN_NAME),
          sanitizeCsvFormulaCell('active'),
        ],
        [
          sanitizeCsvFormulaCell('  =LEGACY_INJECTION()'),
          sanitizeCsvFormulaCell('  -1234'),
          sanitizeCsvFormulaCell('\t@evil'),
          sanitizeCsvFormulaCell('   +201000000000'),
        ],
      ]
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('أحمد محمود حسن');
    expect(csv).toContain("'+201099887766");
    expect(csv).toContain("'=CMD");
    expect(csv).toContain("'  =LEGACY_INJECTION()");
    expect(csv).toContain("'  -1234");
    expect(csv).toContain("'\t@evil");
    expect(csv).toContain("'   +201000000000");
  });

  it('SQL RPC CRM v1: supports transitional 4-arg + 5-arg RPCs, preserves real names, upgrades placeholder, and updates timestamps cleanly', async () => {
    const codeHash = await sha256Hex(TEST_PROMO);
    let campaignActivationsCount = 1; // 1 pre-existing legacy NULL-customer/NULL-phone claim
    const campaignMaxActivations = 400;
    const E164_REGEX = /^\+201[0125][0-9]{8}$/;
    let clockSeq = 100;

    const customersTable = new Map<
      string,
      { id: string; fullName: string; phone: string; createdAt: number; updatedAt: number }
    >();
    const dbClaims = new Map<
      string,
      {
        licenseId: string;
        status: 'active' | 'revoked';
        customerId: string | null;
        customerPhone: string | null;
      }
    >([
      [
        'dev_legacy_null_01',
        {
          licenseId: '00000000-0000-4000-8000-000000000001',
          status: 'active',
          customerId: null,
          customerPhone: null,
        },
      ],
    ]);

    // Mirrors 20261204000002_customers_table.sql _claim_promotional_license_core + 4-arg/5-arg wrappers
    const callClaimCore = (
      pCodeHash: string,
      pDeviceId: string,
      _pDeviceLabel: string | null,
      pCustomerPhone: string | null,
      pCustomerName: string | null,
      pLegacyFourArg: boolean
    ): { outcome: string; licenseId: string | null; customerId: string | null } => {
      clockSeq += 1;
      const cleanName = pLegacyFourArg
        ? normalizeCustomerName(pCustomerName) ?? 'عميل ترويجي'
        : normalizeCustomerName(pCustomerName);

      if (!pLegacyFourArg && pCustomerName !== null && !cleanName) {
        return { outcome: 'INVALID_NAME', licenseId: null, customerId: null };
      }
      if (pCustomerPhone !== null && !E164_REGEX.test(pCustomerPhone)) {
        return { outcome: 'INVALID_PHONE', licenseId: null, customerId: null };
      }
      if (pCodeHash !== codeHash) {
        return { outcome: 'INVALID_CODE', licenseId: null, customerId: null };
      }

      // Step 3: Existing claim (allows legacy NULL customer & NULL phone idempotently)
      const existing = dbClaims.get(pDeviceId);
      if (existing) {
        if (existing.status === 'revoked') {
          return {
            outcome: 'LICENSE_REVOKED',
            licenseId: existing.licenseId,
            customerId: existing.customerId,
          };
        }
        return {
          outcome: 'ALREADY_CLAIMED_SAME_DEVICE',
          licenseId: existing.licenseId,
          customerId: existing.customerId,
        };
      }

      // Step 4: Genuinely NEW claim requires valid phone and (in 5-arg) valid customer name
      if (!pLegacyFourArg && !cleanName) {
        return { outcome: 'INVALID_NAME', licenseId: null, customerId: null };
      }
      if (pCustomerPhone === null || !E164_REGEX.test(pCustomerPhone)) {
        return { outcome: 'INVALID_PHONE', licenseId: null, customerId: null };
      }

      if (campaignActivationsCount >= campaignMaxActivations) {
        return { outcome: 'CAMPAIGN_LIMIT_REACHED', licenseId: null, customerId: null };
      }

      // Step 5: Safe upsert preserving existing real customer names & only bumping updatedAt on actual change
      let customer = customersTable.get(pCustomerPhone);
      if (!customer) {
        customer = {
          id: `10000000-0000-4000-8000-${String(customersTable.size + 1).padStart(12, '0')}`,
          fullName: cleanName!,
          phone: pCustomerPhone,
          createdAt: clockSeq,
          updatedAt: clockSeq,
        };
      } else if (customer.fullName === 'عميل ترويجي' && cleanName && cleanName !== 'عميل ترويجي') {
        customer = { ...customer, fullName: cleanName, updatedAt: clockSeq };
      }
      customersTable.set(pCustomerPhone, customer);

      campaignActivationsCount += 1;
      const newLicId = `00000000-0000-4000-8000-${String(campaignActivationsCount).padStart(12, '0')}`;
      dbClaims.set(pDeviceId, {
        licenseId: newLicId,
        status: 'active',
        customerId: customer.id,
        customerPhone: null,
      });
      return { outcome: 'ACTIVATED', licenseId: newLicId, customerId: customer.id };
    };

    const callFourArgRpc = (
      pCodeHash: string,
      pDeviceId: string,
      pDeviceLabel: string | null,
      pCustomerPhone: string | null
    ) => callClaimCore(pCodeHash, pDeviceId, pDeviceLabel, pCustomerPhone, null, true);

    const callFiveArgRpc = (
      pCodeHash: string,
      pDeviceId: string,
      pDeviceLabel: string | null,
      pCustomerPhone: string | null,
      pCustomerName: string | null
    ) => callClaimCore(pCodeHash, pDeviceId, pDeviceLabel, pCustomerPhone, pCustomerName, false);

    // 1. 5-arg rejects NULL/invalid name and NULL/invalid phone before slot consumption
    expect(callFiveArgRpc(codeHash, 'dev_new_null_name', 'Chrome', '+201012345678', null).outcome).toBe('INVALID_NAME');
    expect(callFiveArgRpc(codeHash, 'dev_new_tab_name', 'Chrome', '+201012345678', 'أحمد\tعلي').outcome).toBe('INVALID_NAME');
    expect(callFiveArgRpc(codeHash, 'dev_new_null_01', 'Chrome', null, 'محمد علي').outcome).toBe('INVALID_PHONE');
    expect(callFiveArgRpc(codeHash, 'dev_new_bad_01', 'Chrome', '+201312345678', 'محمد علي').outcome).toBe('INVALID_PHONE');
    expect(campaignActivationsCount).toBe(1);
    expect(customersTable.size).toBe(0);

    // 2. Legacy NULL-customer/NULL-phone claim works idempotently on BOTH 4-arg and 5-arg RPCs
    expect(callFourArgRpc(codeHash, 'dev_legacy_null_01', 'Chrome', null).outcome).toBe('ALREADY_CLAIMED_SAME_DEVICE');
    expect(callFiveArgRpc(codeHash, 'dev_legacy_null_01', 'Chrome', null, null).outcome).toBe('ALREADY_CLAIMED_SAME_DEVICE');
    expect(campaignActivationsCount).toBe(1);

    // 3. Transitional 4-arg Edge Function v3 activation succeeds with placeholder 'عميل ترويجي'
    const resFourArg = callFourArgRpc(codeHash, 'dev_v3_4arg_01', 'Edge v3', '+201012345678');
    expect(resFourArg.outcome).toBe('ACTIVATED');
    expect(campaignActivationsCount).toBe(2);
    expect(customersTable.size).toBe(1);
    expect(customersTable.get('+201012345678')?.fullName).toBe('عميل ترويجي');
    const placeholderUpdatedAt = customersTable.get('+201012345678')!.updatedAt;

    // 4. Subsequent 5-arg activation upgrades placeholder 'عميل ترويجي' -> real name & advances updatedAt
    const resUpgrade = callFiveArgRpc(codeHash, 'dev_new_valid_01', 'Chrome', '+201012345678', '  طارق   عبد الرحمن  ');
    expect(resUpgrade.outcome).toBe('ACTIVATED');
    expect(resUpgrade.customerId).toBe(resFourArg.customerId);
    expect(campaignActivationsCount).toBe(3);
    expect(customersTable.size).toBe(1);
    expect(customersTable.get('+201012345678')?.fullName).toBe('طارق عبد الرحمن');
    const realNameUpdatedAt = customersTable.get('+201012345678')!.updatedAt;
    expect(realNameUpdatedAt).toBeGreaterThan(placeholderUpdatedAt);

    // 5. Repeat activation with same phone & a different name (or 4-arg) NEVER overwrites real name & leaves updatedAt unchanged
    const resDifferentName = callFiveArgRpc(codeHash, 'dev_new_valid_02', 'Android', '+201012345678', 'اسم مختلف تماما');
    expect(resDifferentName.outcome).toBe('ACTIVATED');
    expect(resDifferentName.customerId).toBe(resUpgrade.customerId);
    expect(callFourArgRpc(codeHash, 'dev_v3_4arg_02', 'Edge v3', '+201012345678').outcome).toBe('ACTIVATED');
    expect(customersTable.size).toBe(1);
    expect(customersTable.get('+201012345678')?.fullName).toBe('طارق عبد الرحمن');
    expect(customersTable.get('+201012345678')?.updatedAt).toBe(realNameUpdatedAt);

    // 6. Idempotent retry on new valid claim -> count and customer count remain stable
    const resValidRepeat = callFiveArgRpc(codeHash, 'dev_new_valid_01', 'Chrome', '+201012345678', 'طارق عبد الرحمن');
    expect(resValidRepeat.outcome).toBe('ALREADY_CLAIMED_SAME_DEVICE');
    expect(campaignActivationsCount).toBe(5);
    expect(customersTable.size).toBe(1);
  });
});
